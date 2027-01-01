import { hasApiKey, missingKeyResponse, zernioFetch } from '@/lib/server/zernio';
import { createClient } from '@/lib/supabase/server';
import { ledgerRowsFromMessages, type LedgerRow } from '@/lib/usage';
import type { Message } from '@/lib/types';

/** Leads lidos por chamada: a primeira sincronização preenche o mês aos poucos. */
const MAX_LEADS = 25;
const CONCURRENCY = 5;
/** Páginas de 100 mensagens por lead (cobre 500 mensagens do mês). */
const MAX_PAGES = 5;
const PAGE = 100;

interface MessagesPage {
  messages?: Message[];
  pagination?: { hasMore?: boolean; nextCursor?: string | null };
}

async function readMonthMessages(
  accountId: string,
  conversationId: string,
  since: Date,
): Promise<Message[] | null> {
  const base = `/v1/inbox/conversations/${encodeURIComponent(conversationId)}/messages`;
  const all: Message[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams({ accountId, sortOrder: 'desc', limit: String(PAGE) });
    if (cursor) params.set('cursor', cursor);
    const res = await zernioFetch(`${base}?${params}`);
    if (!res.ok) return null;
    const body = (await res.json()) as MessagesPage;
    const batch = body.messages ?? [];
    all.push(...batch);
    const oldest = batch.at(-1)?.createdAt;
    if (oldest && new Date(oldest) < since) break;
    cursor = body.pagination?.nextCursor ?? null;
    if (!body.pagination?.hasMore || !cursor) break;
  }
  return all;
}

/**
 * Lê da Zernio as mensagens do mês (enviadas e recebidas) dos leads com atividade nova e grava
 * o que ainda não está no livro-caixa. Só leitura na Zernio. Sem texto: só metadados.
 */
// Sincronização com muitas chamadas à Zernio: dá fôlego sem deixar a rota pendurada até o limite da plataforma.
export const maxDuration = 120;

export async function POST() {
  if (!hasApiKey()) return missingKeyResponse();
  const supabase = await createClient();

  const startedAt = new Date();
  const since = new Date(Date.UTC(startedAt.getUTCFullYear(), startedAt.getUTCMonth(), 1));

  const stale: { id: string; account_id: string; conversation_id: string }[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('leads')
      .select('id, account_id, conversation_id, last_message_at, ledger_synced_at')
      .gte('last_message_at', since.toISOString())
      // O segundo negócio da pessoa mostra a mensagem do primeiro: a conversa é lida uma vez só.
      .not('conversation_id', 'like', 'deal:%')
      .order('last_message_at', { ascending: false })
      .range(from, from + 999);
    if (error) return Response.json({ error: error.message, code: 'db_error' }, { status: 500 });
    for (const row of data ?? []) {
      const synced = row.ledger_synced_at ? new Date(row.ledger_synced_at).getTime() : 0;
      const last = row.last_message_at ? new Date(row.last_message_at).getTime() : 0;
      if (!synced || synced < last) stale.push(row);
    }
    if (!data || data.length < 1000) break;
  }

  const batch = stale.slice(0, MAX_LEADS);
  let recorded = 0;
  let done = 0;
  for (let i = 0; i < batch.length; i += CONCURRENCY) {
    await Promise.all(
      batch.slice(i, i + CONCURRENCY).map(async (lead) => {
        try {
          const messages = await readMonthMessages(lead.account_id, lead.conversation_id, since);
          if (!messages) return;
          const rows: LedgerRow[] = ledgerRowsFromMessages(messages, lead.conversation_id, since);
          if (rows.length > 0) {
            const { error } = await supabase
              .from('message_ledger')
              .upsert(rows, { onConflict: 'message_id', ignoreDuplicates: true });
            if (error) return;
            recorded += rows.length;
            // Modelo que já estava no registro sem nome (o CRM grava na hora do envio): só completa.
            const templates = rows.flatMap((r) => (r.template ? [{ message_id: r.message_id, template: r.template }] : []));
            if (templates.length) await supabase.rpc('ledger_mark_templates', { p_rows: templates });
          }
          // Usa o horário do início da leitura: o que chegar durante ela será relido depois.
          await supabase.from('leads').update({ ledger_synced_at: startedAt.toISOString() }).eq('id', lead.id);
          done++;
        } catch {
          // Tenta de novo na próxima sincronização.
        }
      }),
    );
  }

  return Response.json({ leads: done, seen: recorded, pending: Math.max(0, stale.length - done) });
}
