/**
 * Consumo de mensagens: o medidor da Zernio (10 mil mensagens enviadas por mês, depois cobrança
 * por mensagem) e o livro-caixa que o CRM mantém, somente com metadados.
 */
export interface UsageSettings {
  has_card: boolean;
  monthly_allowance: number;
  warn_pct: number;
  critical_pct: number;
  overage_usd_per_message: number;
}

export interface UsageDay {
  day: string;
  out: number;
  in: number;
}

export interface UsageMonth {
  /** Primeiro dia do mês (UTC), "2026-12-01". */
  month: string;
  sent: number;
  received: number;
  leads_messaged: number;
  adjust: number;
  adjust_note: string | null;
  by_day: UsageDay[];
  recording_since: string | null;
  synced_at: string | null;
  settings: UsageSettings;
}

export type UsageLevel = 'ok' | 'warn' | 'critical' | 'over';

const DAY = 86_400_000;

export function totalSent(u: Pick<UsageMonth, 'sent' | 'adjust'>): number {
  return Math.max(0, u.sent + u.adjust);
}

export function usagePct(total: number, allowance: number): number {
  return allowance > 0 ? (total / allowance) * 100 : 0;
}

export function usageLevel(total: number, s: UsageSettings): UsageLevel {
  if (total >= s.monthly_allowance) return 'over';
  const pct = usagePct(total, s.monthly_allowance);
  if (pct >= s.critical_pct) return 'critical';
  if (pct >= s.warn_pct) return 'warn';
  return 'ok';
}

/** Mensagens além do limite grátis e o custo estimado delas em dólar. */
export function overage(total: number, s: UsageSettings): { messages: number; usd: number } {
  const messages = Math.max(0, total - s.monthly_allowance);
  return { messages, usd: messages * s.overage_usd_per_message };
}

/**
 * Projeção para o fim do mês pela média diária desde que o CRM começou a registrar
 * (ou desde o dia 1, se já registrava antes). Com menos de 1 dia de dados, usa 1 dia.
 */
export function projectMonth(u: UsageMonth, now: Date = new Date()): number {
  const start = new Date(`${u.month}T00:00:00Z`);
  const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
  const total = totalSent(u);
  if (now >= end) return total;
  const since = u.recording_since ? new Date(u.recording_since) : start;
  const trackStart = since > start ? since : start;
  const elapsed = Math.max(1, (now.getTime() - trackStart.getTime()) / DAY);
  const remaining = Math.max(0, (end.getTime() - now.getTime()) / DAY);
  return Math.round(total + (u.sent / elapsed) * remaining);
}

export function perLeadAverage(u: UsageMonth): number | null {
  return u.leads_messaged > 0 ? u.sent / u.leads_messaged : null;
}

export function formatCount(n: number): string {
  return new Intl.NumberFormat('pt-BR').format(Math.round(n));
}

export function formatUsd(n: number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: n > 0 && n < 1 ? 4 : 2,
    maximumFractionDigits: 4,
  }).format(n);
}

// --- Livro-caixa ------------------------------------------------------------

export type LedgerKind = 'text' | 'media' | 'template' | 'interactive' | 'other';

export interface LedgerRow {
  message_id: string;
  account_id: string | null;
  conversation_id: string;
  direction: 'incoming' | 'outgoing';
  kind: LedgerKind;
  occurred_at: string;
  source: 'crm' | 'sync';
  sent_via: string | null;
  /** Nome do modelo do WhatsApp, quando a mensagem foi um disparo. */
  template?: string | null;
}

/** Tipo do envio feito pelo CRM, olhando o corpo que vai para a Zernio. */
export function kindOfSendBody(body: unknown): LedgerKind {
  if (!body || typeof body !== 'object') return 'text';
  const b = body as Record<string, unknown>;
  if (b.template) return 'template';
  if (b.interactive || b.buttons || b.quickReplies) return 'interactive';
  if (b.attachmentUrl) return 'media';
  if (b.location || b.contacts || b.contactCard) return 'other';
  return 'text';
}

const nameOf = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : null);

/** Nome do modelo que o CRM está enviando, no corpo que vai para a Zernio. */
export function templateOfSendBody(body: unknown): string | null {
  const t = (body as { template?: { elements?: { name?: unknown }[] } } | null)?.template;
  return nameOf(t?.elements?.[0]?.name);
}

interface SyncMessage {
  id?: string;
  accountId?: string;
  direction?: string;
  createdAt?: string;
  attachments?: unknown[];
  deliveryStatus?: string;
  sentVia?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Converte mensagens lidas da Zernio em linhas do livro-caixa. Ignora envios que falharam
 * (a Zernio não cobra), mensagens sem id e as anteriores a `since`.
 */
export function ledgerRowsFromMessages(
  messages: SyncMessage[],
  conversationId: string,
  since: Date,
): LedgerRow[] {
  const rows: LedgerRow[] = [];
  for (const m of messages) {
    if (!m.id || (m.direction !== 'incoming' && m.direction !== 'outgoing')) continue;
    if (m.deliveryStatus === 'failed') continue;
    const at = m.createdAt ? new Date(m.createdAt) : null;
    if (!at || Number.isNaN(at.getTime()) || at < since) continue;
    const template = m.direction === 'outgoing' ? nameOf(m.metadata?.templateName) : null;
    rows.push({
      message_id: m.id,
      account_id: m.accountId ?? null,
      conversation_id: conversationId,
      direction: m.direction,
      kind: template ? 'template' : m.attachments && m.attachments.length > 0 ? 'media' : 'text',
      occurred_at: at.toISOString(),
      source: 'sync',
      sent_via: m.direction === 'outgoing' ? (m.sentVia ?? null) : null,
      template,
    });
  }
  return rows;
}

/** Mensagem em português para quando a Zernio recusa o envio por limite ou pagamento. */
export function friendlyUsageError(status: number, code: string | undefined): string | null {
  if (code === 'message_allowance_exceeded') {
    return 'O limite mensal de mensagens da Zernio acabou. Cadastre um cartão na Zernio para continuar enviando ou aguarde o próximo mês.';
  }
  if (
    status === 402 &&
    (code === 'insufficient_balance' || code === 'usage_limit_reached' || code === 'PAYMENT_REQUIRED')
  ) {
    return 'A Zernio recusou o envio por saldo ou pagamento. Confira a cobrança da sua conta na Zernio.';
  }
  return null;
}
