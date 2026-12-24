/**
 * Meta: conversão de leads (Conversions API para CRM), enviada pela Zernio.
 *
 * Regras puras (sem rede e sem banco), para ficarem testadas:
 * - ligar o lead do CRM ao Lead ID da Meta pelo telefone;
 * - quais eventos entram na fila (um por lead e por etapa) e quando vencem;
 * - o corpo enviado à Zernio e a leitura da resposta.
 *
 * O evento "Lead" bruto a Zernio já cria sozinha para cada lead de formulário: aqui só vão
 * QualifiedLead e Purchase (e, pelo WhatsApp, InitiateCheckout).
 *
 * Há dois caminhos, escolhidos por lead:
 * - `lead_form`: o lead tem Lead ID do formulário da Meta (POST /v1/events, Conversion Leads);
 * - `whatsapp`: a conversa veio de clique em anúncio de WhatsApp e tem ctwa_clid, guardado pela
 *   Zernio (POST /v1/whatsapp/conversions, Conversions API para Business Messaging).
 * A Meta não aceita "Schedule" nesse segundo caminho: agendamento vai como QualifiedLead.
 */

export type MetaEventName = 'LeadSubmitted' | 'QualifiedLead' | 'InitiateCheckout' | 'Purchase';
export const META_EVENTS: MetaEventName[] = ['LeadSubmitted', 'QualifiedLead', 'InitiateCheckout', 'Purchase'];

export type MetaChannel = 'lead_form' | 'whatsapp';
/** O que cada caminho aceita. LeadSubmitted e InitiateCheckout só existem para conversa de WhatsApp. */
export const CHANNEL_EVENTS: Record<MetaChannel, MetaEventName[]> = {
  lead_form: ['QualifiedLead', 'Purchase'],
  whatsapp: ['LeadSubmitted', 'QualifiedLead', 'InitiateCheckout', 'Purchase'],
};

/** Etapa com o evento de cada caminho (formulário e WhatsApp). */
export interface StageEventRow {
  id: string;
  meta_event?: string | null;
  meta_event_whatsapp?: string | null;
}

/**
 * Evento de cada etapa para um caminho. Cada caminho lê a própria coluna e descarta o que a Meta
 * não aceita nele (por exemplo, início de checkout no formulário).
 */
export function stageEventsFor(stages: StageEventRow[], channel: MetaChannel): Map<string, MetaEventName> {
  const out = new Map<string, MetaEventName>();
  for (const s of stages) {
    const ev = (channel === 'whatsapp' ? s.meta_event_whatsapp : s.meta_event) as MetaEventName | null | undefined;
    if (ev && CHANNEL_EVENTS[channel].includes(ev)) out.set(s.id, ev);
  }
  return out;
}

/** Nomes curtos dos eventos, para selos e listas. */
export const EVENT_SHORT_LABEL: Record<MetaEventName, string> = {
  LeadSubmitted: 'Lead',
  QualifiedLead: 'Qualificado',
  InitiateCheckout: 'Checkout',
  Purchase: 'Compra',
};

/**
 * Resumo do que a etapa envia à Meta, para o cabeçalho da coluna do pipeline
 * (por exemplo "Form: Qualificado · WhatsApp: Checkout"). Vazio quando não envia nada.
 */
export function stageMetaSummary(stage: StageEventRow): string {
  const parts: string[] = [];
  const form = stageEventsFor([stage], 'lead_form').get(stage.id);
  const wa = stageEventsFor([stage], 'whatsapp').get(stage.id);
  if (form) parts.push(`Form: ${EVENT_SHORT_LABEL[form]}`);
  if (wa) parts.push(`WhatsApp: ${EVENT_SHORT_LABEL[wa]}`);
  return parts.join(' · ');
}

/** A Meta só aceita eventos de até 7 dias atrás; paramos 1 h antes para não esbarrar no limite. */
export const WINDOW_MS = 7 * 24 * 3_600_000;
export const WINDOW_SAFETY_MS = 3_600_000;
/** Falhas "passageiras" (rede, fila) são tentadas de novo até este número de vezes. */
export const MAX_ATTEMPTS = 8;
/** A Meta pede Lead ID em pelo menos 60% dos leads. */
export const MIN_COVERAGE_PCT = 60;
/** Tolerância entre o envio do formulário e a chegada da conversa no CRM. */
const MATCH_GRACE_MS = 3_600_000;

export interface MetaSettings {
  enabled: boolean;
  test_code: string | null;
  profile_id: string;
  account_id: string;
  destination_id: string;
  lead_event_source: string;
  currency: string;
  /** Formulários que viram card no pipeline (nulo = todos). Não entra no envio à Meta. */
  import_form_ids?: string[] | null;
  /** Caminho do WhatsApp (ctwa_clid). Nasce desligado, com código de teste próprio. */
  whatsapp_enabled?: boolean;
  whatsapp_test_code?: string | null;
  whatsapp_dataset_id?: string | null;
}

// ---------- Telefone e Lead ID ----------

/**
 * Chave para comparar telefones: DDD + últimos 8 dígitos. Ignora o código do país e o 9 extra,
 * que aparecem de um jeito num formulário (`92982863702`, `+5512997400908`) e de outro na conversa.
 */
export function phoneKey(raw: string | null | undefined): string | null {
  let digits = (raw ?? '').replace(/\D/g, '');
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) digits = digits.slice(2);
  if (digits.length !== 10 && digits.length !== 11) return null;
  return digits.slice(0, 2) + digits.slice(-8);
}

export function isMetaLeadId(id: unknown): id is string {
  return typeof id === 'string' && /^[0-9]{15,17}$/.test(id);
}

export interface FormLeadLite {
  /** Lead ID da Meta (`leadgenId` na Zernio). */
  leadgenId: string;
  createdTime: string;
  phone: string | null;
}

export interface MatchCandidate {
  id: string;
  phone: string | null;
  created_at: string;
}

export interface LeadMatch {
  leadId: string;
  metaLeadId: string;
  metaLeadCreatedAt: string;
}

/**
 * Liga cada lead do CRM ao formulário preenchido por ele. Vale o formulário mais recente enviado
 * antes de a conversa chegar; um Lead ID nunca é usado por dois leads.
 */
export function matchFormLeads(leads: MatchCandidate[], forms: FormLeadLite[]): LeadMatch[] {
  const byKey = new Map<string, { id: string; at: number; iso: string }[]>();
  for (const f of forms) {
    const key = phoneKey(f.phone);
    const at = Date.parse(f.createdTime);
    if (!key || !isMetaLeadId(f.leadgenId) || Number.isNaN(at)) continue;
    const list = byKey.get(key) ?? [];
    list.push({ id: f.leadgenId, at, iso: new Date(at).toISOString() });
    byKey.set(key, list);
  }
  for (const list of byKey.values()) list.sort((a, b) => b.at - a.at);

  const used = new Set<string>();
  const out: LeadMatch[] = [];
  const ordered = [...leads].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  for (const lead of ordered) {
    const key = phoneKey(lead.phone);
    if (!key) continue;
    const limit = Date.parse(lead.created_at) + MATCH_GRACE_MS;
    const pick = byKey.get(key)?.find((c) => c.at <= limit && !used.has(c.id));
    if (!pick) continue;
    used.add(pick.id);
    out.push({ leadId: lead.id, metaLeadId: pick.id, metaLeadCreatedAt: pick.iso });
  }
  return out;
}

// ---------- Janela de 7 dias e fila ----------

/** O evento ainda pode ser enviado? */
export function withinWindow(eventTime: string | Date, now: Date): boolean {
  const t = typeof eventTime === 'string' ? Date.parse(eventTime) : eventTime.getTime();
  return !Number.isNaN(t) && now.getTime() - t <= WINDOW_MS - WINDOW_SAFETY_MS;
}

/** Horário enviado à Meta: depois da criação do lead e nunca no futuro. */
export function effectiveEventTime(eventTime: string, leadCreatedAt: string | null, now: Date): Date {
  let t = Date.parse(eventTime);
  if (leadCreatedAt) t = Math.max(t, Date.parse(leadCreatedAt) + 1000);
  return new Date(Math.min(t, now.getTime()));
}

export function buildEventId(leadId: string, event: MetaEventName, channel: MetaChannel = 'lead_form'): string {
  return channel === 'whatsapp' ? `zerncrm:wa:${leadId}:${event}` : `zerncrm:${leadId}:${event}`;
}

export interface QueueLead {
  id: string;
  platform?: string | null;
  stage_id: string;
  stage_changed_at: string;
  deal_value: number | null;
  meta_lead_id: string | null;
  /** Quando a Zernio registrou o clique do anúncio de WhatsApp (nulo = sem ctwa_clid). */
  ctwa_captured_at?: string | null;
}

/**
 * Quando a Zernio registrou o clique de anúncio de WhatsApp da conversa (nulo = sem ctwa_clid).
 * O código do clique não é copiado para o CRM: fica na Zernio, que o repete em cada envio.
 */
export function ctwaCapturedAt(metadata: Record<string, unknown> | null | undefined, fallback: string): string | null {
  const m = metadata ?? {};
  if (typeof m.ctwa_clid !== 'string' || m.ctwa_clid === '') return null;
  const at = typeof m.ctwa_captured_at === 'string' ? Date.parse(m.ctwa_captured_at) : Number.NaN;
  const t = Number.isNaN(at) ? Date.parse(fallback) : at;
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** O lead pode usar este caminho? Formulário pede Lead ID; WhatsApp pede clique registrado. */
export function eligibleFor(lead: QueueLead, channel: MetaChannel): boolean {
  // Lead que nasceu no Instagram não manda conversão, mesmo que depois ganhe formulário ou conversa de WhatsApp.
  if (lead.platform === 'instagram') return false;
  return channel === 'whatsapp' ? Boolean(lead.ctwa_captured_at) : isMetaLeadId(lead.meta_lead_id);
}

export interface StageMove {
  lead_id: string;
  to_stage_id: string;
  created_at: string;
}

export interface PlannedEvent {
  lead_id: string;
  event_name: MetaEventName;
  event_id: string;
  event_time: string;
  value: number | null;
  is_test: boolean;
  channel: MetaChannel;
}

const key = (leadId: string, event: MetaEventName) => `${leadId}|${event}`;

/**
 * Eventos que faltam entrar na fila. Olha o histórico de mudanças de etapa (pega o lead que só
 * passou por "Agendamento") e a etapa atual. Vale a primeira vez que o lead chegou à etapa.
 * Compra sem a qualificação antes ganha uma QualifiedLead um segundo antes, porque a Meta pede
 * as etapas anteriores primeiro (só quando alguma etapa está ligada a QualifiedLead).
 */
export function planEnqueue(
  leads: QueueLead[],
  stageEvents: Map<string, MetaEventName>,
  moves: StageMove[],
  existing: Set<string>,
  isTest: boolean,
  now: Date,
  channel: MetaChannel = 'lead_form',
): PlannedEvent[] {
  const allowed = CHANNEL_EVENTS[channel];
  const hasQualifiedStage = [...stageEvents.values()].includes('QualifiedLead');
  const firstAt = new Map<string, number>();
  const note = (leadId: string, event: MetaEventName, iso: string) => {
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return;
    const k = key(leadId, event);
    const prev = firstAt.get(k);
    if (prev === undefined || t < prev) firstAt.set(k, t);
  };
  for (const m of moves) {
    const ev = stageEvents.get(m.to_stage_id);
    if (ev) note(m.lead_id, ev, m.created_at);
  }

  const out: PlannedEvent[] = [];
  for (const lead of leads) {
    if (!eligibleFor(lead, channel)) continue;
    const current = stageEvents.get(lead.stage_id);
    if (current) note(lead.id, current, lead.stage_changed_at);

    const want: [MetaEventName, number][] = [];
    for (const event of allowed) {
      const t = firstAt.get(key(lead.id, event));
      if (t !== undefined) want.push([event, t]);
    }
    const purchase = want.find(([e]) => e === 'Purchase');
    if (purchase && hasQualifiedStage && !want.some(([e]) => e === 'QualifiedLead')) {
      want.push(['QualifiedLead', purchase[1] - 1000]);
    }

    for (const [event, t] of want) {
      if (existing.has(key(lead.id, event))) continue;
      const iso = new Date(t).toISOString();
      if (!withinWindow(iso, now)) continue;
      out.push({
        lead_id: lead.id,
        event_name: event,
        event_id: buildEventId(lead.id, event, channel),
        event_time: iso,
        value: event === 'Purchase' && lead.deal_value != null && lead.deal_value >= 0 ? lead.deal_value : null,
        is_test: isTest,
        channel,
      });
    }
  }
  return out;
}

// ---------- Corpo enviado à Zernio ----------

export interface SendableEvent {
  event_name: MetaEventName;
  event_id: string;
  event_time: string;
  value: number | null;
  meta_lead_id: string;
  lead_created_at: string | null;
}

export function buildSendBody(settings: MetaSettings, events: SendableEvent[], now: Date) {
  return {
    profileId: settings.profile_id,
    destinations: [{ accountId: settings.account_id, destinationId: settings.destination_id }],
    mode: 'sync' as const,
    ...(settings.test_code ? { testCode: settings.test_code } : {}),
    events: events.map((e) => ({
      eventName: e.event_name,
      eventTime: Math.floor(effectiveEventTime(e.event_time, e.lead_created_at, now).getTime() / 1000),
      eventId: e.event_id,
      actionSource: 'system_generated' as const,
      ...(e.event_name === 'Purchase' && e.value != null
        ? { value: e.value, currency: settings.currency }
        : {}),
      user: { leadId: e.meta_lead_id },
      // Sem estes dois campos a Meta não conta o evento como "Conversion Leads".
      platformData: { event_source: 'crm', lead_event_source: settings.lead_event_source },
    })),
  };
}

// ---------- WhatsApp (ctwa_clid): um envio por evento ----------

export interface WhatsAppSendable {
  event_name: MetaEventName;
  event_id: string;
  event_time: string;
  value: number | null;
  /** Conta de WhatsApp na Zernio e conversa do lead (a Zernio guarda o ctwa_clid nela). */
  account_id: string;
  conversation_id: string;
  ctwa_captured_at: string | null;
}

/** Corpo de POST /v1/whatsapp/conversions. A Zernio repete o ctwa_clid e o id da WABA. */
export function buildWhatsAppBody(settings: MetaSettings, e: WhatsAppSendable, now: Date) {
  return {
    accountId: e.account_id,
    eventName: e.event_name,
    eventId: e.event_id,
    eventTime: Math.floor(effectiveEventTime(e.event_time, e.ctwa_captured_at, now).getTime() / 1000),
    conversationId: e.conversation_id,
    ...(e.value != null && e.event_name === 'Purchase' ? { value: e.value, currency: settings.currency } : {}),
    ...(settings.whatsapp_test_code ? { testCode: settings.whatsapp_test_code } : {}),
  };
}

export type WhatsAppResult =
  | { kind: 'sent' }
  /** Sem clique para atribuir (conversa não veio de anúncio): não adianta tentar de novo. */
  | { kind: 'skipped'; message: string }
  | { kind: 'failed'; message: string }
  | { kind: 'retry'; message: string };

/** Lê a resposta de POST /v1/whatsapp/conversions. Um 200 só diz que chegou: confere eventsFailed. */
export function classifyWhatsAppResponse(status: number, body: unknown): WhatsAppResult {
  const b = obj(body);
  const text = str(b.error) ?? str(b.message);
  if (status >= 200 && status < 300) {
    const failures = arr(b.failures);
    if (num(b.eventsFailed) > 0 || failures.length > 0) {
      const f = failures[0] ?? {};
      return { kind: 'failed', message: str(f.message) ?? str(f.code) ?? 'A Meta recusou o evento' };
    }
    if (num(b.eventsReceived) >= 1) return { kind: 'sent' };
    return { kind: 'retry', message: 'A Zernio não confirmou o evento' };
  }
  if (status === 422 && /ctwa_clid|click/i.test(text ?? '')) {
    return { kind: 'skipped', message: 'Conversa sem clique de anúncio (ctwa_clid)' };
  }
  if (/resource group disabled/i.test(text ?? '')) {
    return {
      kind: 'failed',
      message: 'A chave da Zernio (ZERNIO_API_KEY) está sem o grupo "ads". Ligue em Chaves de API no painel da Zernio.',
    };
  }
  const message = text ?? `Zernio respondeu ${status}`;
  return isTransientStatus(status) ? { kind: 'retry', message } : { kind: 'failed', message };
}

// ---------- Resposta da Zernio ----------

export interface SendOutcome {
  sent: string[];
  /** Erro definitivo: só reenvia quando a pessoa pedir. */
  failed: { eventId: string; message: string }[];
  /** Erro passageiro: tenta de novo sozinho. */
  retry: { eventId: string; message: string }[];
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const arr = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const num = (v: unknown): number => (typeof v === 'number' ? v : 0);

/** Lê a resposta 200 da Zernio (um destino) e separa o que foi, o que falhou e o que repete. */
export function parseSendResponse(body: unknown, eventIds: string[]): SendOutcome {
  const out: SendOutcome = { sent: [], failed: [], retry: [] };
  const dests = arr(obj(body).destinations);
  const queued = arr(obj(body).queuedDestinations);
  if (dests.length === 0 && queued.length === 0) {
    out.failed = eventIds.map((eventId) => ({ eventId, message: 'A Zernio não devolveu o resultado do destino' }));
    return out;
  }
  const handled = new Set<string>();
  const mark = (list: SendOutcome['failed'], eventId: string, message: string) => {
    if (handled.has(eventId) || !eventIds.includes(eventId)) return;
    handled.add(eventId);
    list.push({ eventId, message });
  };

  let sentCount = 0;
  let destError: string | null = null;
  let destRetrying = false;
  for (const d of dests) {
    sentCount += num(d.eventsSent);
    for (const f of arr(d.failures)) {
      const id = str(f.eventId);
      if (!id) continue;
      const message = str(f.message) ?? str(f.code) ?? 'Falha no envio';
      mark(f.transient === true ? out.retry : out.failed, id, message);
    }
    for (const s of arr(d.skipped)) {
      const id = str(s.eventId);
      if (id) mark(out.failed, id, str(s.message) ?? str(s.code) ?? 'Evento ignorado');
    }
    const retrying = Array.isArray(d.retryingEventIds) ? d.retryingEventIds : [];
    for (const id of retrying) if (typeof id === 'string') mark(out.retry, id, 'A Zernio vai tentar de novo');
    if (str(d.error)) {
      destError = str(d.error);
      destRetrying = d.retrying === true;
    }
  }

  const rest = eventIds.filter((id) => !handled.has(id));
  if (rest.length === 0) return out;
  if (queued.length > 0 && dests.length === 0) {
    for (const eventId of rest) out.retry.push({ eventId, message: 'Na fila da Zernio' });
    return out;
  }
  if (destError) {
    for (const eventId of rest) (destRetrying ? out.retry : out.failed).push({ eventId, message: destError });
    return out;
  }
  if (sentCount >= rest.length) {
    out.sent.push(...rest);
    return out;
  }
  const message = sentCount === 0 ? 'A Zernio não confirmou nenhum evento' : 'Resposta incompleta da Zernio';
  for (const eventId of rest) out.retry.push({ eventId, message });
  return out;
}

/** Erro HTTP da Zernio: 5xx e 429 repetem sozinhos; o resto (dados recusados) espera a pessoa. */
export function isTransientStatus(status: number): boolean {
  return status === 429 || status === 408 || status >= 500;
}

// ---------- Saúde ----------

export type CoverageLevel = 'none' | 'low' | 'ok';

export function coverage(adLeads: number, matched: number): { pct: number | null; level: CoverageLevel } {
  if (adLeads <= 0) return { pct: null, level: 'none' };
  const pct = Math.min(100, Math.round((matched / adLeads) * 100));
  return { pct, level: pct >= MIN_COVERAGE_PCT ? 'ok' : 'low' };
}
