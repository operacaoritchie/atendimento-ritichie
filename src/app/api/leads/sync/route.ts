import { isBlocked } from '@/lib/blocklist';
import { isFormCard, pickFormCard, type FormCardRef } from '@/lib/form-leads';
import { instagramLeadFresh, instagramRefresh } from '@/lib/instagram-lead';
import { parseLeadForm } from '@/lib/lead-form';
import type { LeadConversationLink } from '@/lib/lead-conversations';
import { ctwaCapturedAt, phoneKey } from '@/lib/meta-capi';
import { computeMessageStats } from '@/lib/message-stats';
import { hasConversation } from '@/lib/person';
import { canSeeChannel, seesAllLeads } from '@/lib/crm-access';
import { getAccess } from '@/lib/server/access';
import { importFormLeads, readBlocklist, type FormImportResult } from '@/lib/server/form-leads';
import { saveLeads, sessionlessDb } from '@/lib/server/server-leads';
import { fetchMessageAccounts, readSettings } from '@/lib/server/settings';
import { hasApiKey, missingKeyResponse, passthrough, zernioFetch } from '@/lib/server/zernio';
import { createClient } from '@/lib/supabase/server';
import type { Conversation, Message } from '@/lib/types';
import { SYSTEM_PARTICIPANTS, type ServerLead } from '@/lib/webhook-lead';

const MAX_PAGES = 5;
const MAX_INSTAGRAM_PAGES = 3;
/** Rodada curta: para de virar páginas ao passar disto. Precisa ser bem maior que o intervalo entre as completas. */
const RECENT_MS = 60 * 60_000;
const MAX_FORM_FETCHES = 25;
const CONCURRENCY = 5;
/** Leads whose messages are read per sync, so the first runs fill in the history gradually. */
const MAX_STATS_PER_SYNC = 10;
const MESSAGES_PAGE = 100;

interface ConversationsPage {
  data?: Conversation[];
  pagination?: { hasMore?: boolean; nextCursor?: string | null };
}

/**
 * As conversas vêm da mais nova para a mais antiga: quando a página chega em conversa parada desde antes de
 * `since`, as próximas são todas mais antigas. Se alguma vier fora de ordem ou sem data, não dá mais para
 * afirmar isso naquele canal: lê tudo, como na rodada completa.
 */
function stopBefore(since: number): (page: Conversation[]) => boolean {
  let previous = Infinity;
  let ordered = true;
  return (page) => {
    for (const { updatedTime } of page) {
      const time = Date.parse(updatedTime);
      if (Number.isNaN(time) || time > previous) ordered = false;
      previous = time;
    }
    return ordered && previous < since;
  };
}

async function inChunks<T>(items: T[], size: number, fn: (item: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += size) {
    await Promise.all(items.slice(i, i + size).map(fn));
  }
}

async function findFormAnswers(conv: Conversation) {
  const fromLast = parseLeadForm(conv.lastMessage);
  if (fromLast) return fromLast;
  const params = new URLSearchParams({ accountId: conv.accountId, sortOrder: 'asc', limit: '30' });
  try {
    const res = await zernioFetch(
      `/v1/inbox/conversations/${encodeURIComponent(conv.id)}/messages?${params}`,
    );
    if (!res.ok) return null;
    const body = (await res.json()) as { messages?: Message[] };
    for (const m of body.messages ?? []) {
      if (m.direction !== 'incoming') continue;
      const parsed = parseLeadForm(m.message);
      if (parsed) return parsed;
    }
  } catch {
    // Best effort: the lead is still created, answers can be read in the chat.
  }
  return null;
}

async function readMessages(accountId: string, conversationId: string): Promise<{ messages: Message[]; latest?: Message } | null> {
  const base = `/v1/inbox/conversations/${encodeURIComponent(conversationId)}/messages`;
  const params = new URLSearchParams({ accountId, sortOrder: 'asc', limit: String(MESSAGES_PAGE) });
  const res = await zernioFetch(`${base}?${params}`);
  if (!res.ok) return null;
  const messages = ((await res.json()) as { messages?: Message[] }).messages ?? [];
  let latest: Message | undefined;
  if (messages.length >= MESSAGES_PAGE) {
    const newest = new URLSearchParams({ accountId, sortOrder: 'desc', limit: '1' });
    const r2 = await zernioFetch(`${base}?${newest}`);
    if (r2.ok) latest = ((await r2.json()) as { messages?: Message[] }).messages?.[0];
  }
  return { messages, latest };
}

/** Tempo de resposta e quem falou por último, somando as conversas do lead (Direct e WhatsApp). */
async function readLeadStats(conversations: { account_id: string; conversation_id: string }[]) {
  const parts = await Promise.all(conversations.map((c) => readMessages(c.account_id, c.conversation_id)));
  const read = parts.filter((p) => p !== null);
  if (read.length < conversations.length || read.length === 0) return null;
  if (read.length === 1) return computeMessageStats(read[0].messages, read[0].latest?.direction);
  return computeMessageStats(read.flatMap((p) => (p.latest ? [...p.messages, p.latest] : p.messages)));
}

function sourceOf(conv: Conversation) {
  const ad = conv.adAttribution;
  const meta = conv.metadata ?? {};
  const source = {
    campaignName: ad?.campaignName,
    adSetName: ad?.adSetName,
    adName: ad?.name,
    adId: ad?.adId ?? (typeof meta.ctwa_source_id === 'string' ? meta.ctwa_source_id : undefined),
    sourceUrl: typeof meta.ctwa_source_url === 'string' ? meta.ctwa_source_url : undefined,
  };
  return Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined));
}

function toServerLead(conv: Conversation, answers?: Record<string, string> | null): ServerLead {
  return {
    account_id: conv.accountId,
    conversation_id: conv.id,
    phone: conv.participantUsername ?? null,
    name: conv.participantName ?? null,
    last_message: conv.lastMessage?.slice(0, 500) ?? null,
    last_message_at: conv.updatedTime,
    picture_url: conv.participantPicture ?? null,
    source: sourceOf(conv),
    form_answers: answers ?? {},
    ctwa_captured_at: ctwaCapturedAt(conv.metadata, conv.updatedTime),
  };
}

/**
 * Quem só vê os próprios leads não enxerga os dos outros nem os sem dono: para ele, todos parecem novos, e o
 * banco recusaria criá-los. O servidor grava por ele, com a automação de responsável valendo como sempre.
 * Primeiro pergunta quais faltam de verdade, para só ler na Zernio o formulário desses.
 */
async function createAsServer(conversations: Conversation[]): Promise<number> {
  const token = process.env.PUSH_WEBHOOK_TOKEN;
  const db = sessionlessDb();
  if (!token || !db || conversations.length === 0) return 0;
  try {
    const known = await saveLeads(db, token, conversations.map((c) => toServerLead(c)), { touchOnly: true });
    const missing = conversations.filter((c) => known.get(c.id) === 'missing');
    const leads: ServerLead[] = [];
    let formFetches = 0;
    await inChunks(missing, CONCURRENCY, async (conv) => {
      const answers =
        parseLeadForm(conv.lastMessage) ?? (formFetches++ < MAX_FORM_FETCHES ? await findFormAnswers(conv) : null);
      leads.push(toServerLead(conv, answers));
    });
    const saved = await saveLeads(db, token, leads);
    return [...saved.values()].filter((r) => r === 'created' || r === 'merged').length;
  } catch (err) {
    // Não derruba a rodada: os leads da pessoa continuam sendo atualizados e a próxima rodada tenta de novo.
    console.error('sync: leads não criados pelo servidor', err instanceof Error ? err.message : err);
    return 0;
  }
}

async function readLinks(db: Awaited<ReturnType<typeof createClient>>): Promise<LeadConversationLink[]> {
  const out: LeadConversationLink[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from('lead_conversations')
      .select('account_id, conversation_id, platform, lead_id')
      .range(from, from + 999);
    if (error) return out;
    out.push(...((data ?? []) as LeadConversationLink[]).filter((l) => l.lead_id));
    if (!data || data.length < 1000) return out;
  }
}

/** Pulls WhatsApp conversations from Zernio and keeps one lead per conversation. */
// Sincronização com muitas chamadas à Zernio: dá fôlego sem deixar a rota pendurada até o limite da plataforma.
export const maxDuration = 120;

export async function POST(req: Request) {
  if (!hasApiKey()) return missingKeyResponse();
  const supabase = await createClient();
  // Quem não vê o WhatsApp não cria nem atualiza leads dele (o banco recusaria e a rodada inteira falharia).
  const access = await getAccess();
  if (access instanceof Response) return access;
  const seesWhatsApp = canSeeChannel(access.member, 'whatsapp');
  const seesAll = seesAllLeads(access.member);

  const accountsResult = await fetchMessageAccounts();
  if (accountsResult instanceof Response) return accountsResult;
  const { selectedAccountIds } = readSettings({
    accounts: accountsResult.accounts,
    cookieHeader: req.headers.get('cookie'),
  });
  const selected = new Set(selectedAccountIds);

  // `scope=recent`: só o que mexeu na última hora. A tela pede a completa ao abrir, a cada 10 minutos e no botão.
  const recentOnly = new URL(req.url).searchParams.get('scope') === 'recent';
  const since = recentOnly ? Date.now() - RECENT_MS : -Infinity;

  const conversations: Conversation[] = [];
  const whatsappDone = stopBefore(since);
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams({ platform: 'whatsapp', limit: '100', sortOrder: 'desc' });
    if (cursor) params.set('cursor', cursor);
    const res = await zernioFetch(`/v1/inbox/conversations?${params}`);
    if (!res.ok) return passthrough(res);
    const body = (await res.json()) as ConversationsPage;
    conversations.push(...(body.data ?? []));
    cursor = body.pagination?.nextCursor ?? null;
    if (!body.pagination?.hasMore || !cursor || whatsappDone(body.data ?? [])) break;
  }

  const blocked = await readBlocklist(supabase);
  const customers = conversations.filter(
    (c) =>
      selected.has(c.accountId) &&
      !isBlocked(blocked, c.participantUsername, c.updatedTime) &&
      c.status !== 'archived' &&
      !SYSTEM_PARTICIPANTS.has(c.participantName ?? ''),
  );

  const { data: stage, error: stageError } = await supabase
    .from('pipeline_stages')
    .select('id')
    .eq('slug', 'novo-lead')
    .single();
  if (stageError || !stage) {
    return Response.json(
      { error: 'Etapa "Novo lead" não encontrada no banco.', code: 'missing_stage' },
      { status: 500 },
    );
  }

  const existing = new Map<
    string,
    {
      id: string;
      platform: string | null;
      last_message_at: string | null;
      picture_url: string | null;
      ctwa_captured_at: string | null;
    }
  >();
  /** Cards que vieram só do formulário e ainda esperam a conversa da pessoa. */
  const formCards: FormCardRef[] = [];
  const byId = new Map<string, { id: string; last_message_at: string | null }>();
  /** Quem deixou o telefone no Instagram: se escrever no WhatsApp, a conversa entra no mesmo card. */
  const directPhones = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('leads')
      .select('id, account_id, conversation_id, phone, platform, last_message_at, picture_url, ctwa_captured_at')
      .range(from, from + 999);
    if (error) return Response.json({ error: error.message, code: 'db_error' }, { status: 500 });
    for (const row of data ?? []) {
      existing.set(`${row.account_id}:${row.conversation_id}`, row);
      byId.set(row.id, row);
      const key = row.platform === 'instagram' ? phoneKey(row.phone) : null;
      if (key) directPhones.add(key);
      if (isFormCard(row.conversation_id)) {
        formCards.push({ id: row.id, phone: row.phone, conversation_id: row.conversation_id });
      }
    }
    if (!data || data.length < 1000) break;
  }

  // Segunda conversa de um lead (Direct + WhatsApp). Sem a tabela no banco, segue como antes.
  const links = await readLinks(supabase);
  const linkByConversation = new Map(links.map((l) => [`${l.account_id}:${l.conversation_id}`, l]));
  const linkedLeads = new Set(links.map((l) => l.lead_id));
  /** Com duas conversas, a mais antiga não pode puxar a última mensagem para trás. */
  const isNewer = (leadId: string, at: string) =>
    new Date(at).getTime() > new Date(byId.get(leadId)?.last_message_at ?? 0).getTime();
  const touched = new Map<string, Conversation>();
  const touchLinked = (conv: Conversation) => {
    const link = linkByConversation.get(`${conv.accountId}:${conv.id}`);
    if (!link || !byId.has(link.lead_id) || !isNewer(link.lead_id, conv.updatedTime)) return;
    const other = touched.get(link.lead_id);
    if (!other || new Date(conv.updatedTime) > new Date(other.updatedTime)) touched.set(link.lead_id, conv);
  };
  customers.forEach(touchLinked);

  // Conversa nova de quem já tem card do formulário: o card ganha a conversa, não nasce outro.
  const unseen = customers.filter((c) => {
    const key = `${c.accountId}:${c.id}`;
    return !existing.has(key) && !linkByConversation.has(key);
  });
  // Juntar com o card do Instagram é trabalho do servidor (ninguém grava a segunda conversa pela própria sessão).
  const fromDirect = (c: Conversation) => directPhones.has(phoneKey(c.participantUsername) ?? '');
  const forServer = seesAll ? unseen.filter(fromDirect) : unseen;
  const createdByServer = seesWhatsApp ? await createAsServer(forServer) : 0;
  const allFresh = seesAll ? unseen.filter((c) => !fromDirect(c)) : [];
  const usedCards = new Set<string>();
  const merges: { cardId: string; conv: Conversation }[] = [];
  const fresh: Conversation[] = [];
  for (const conv of allFresh) {
    const cardId = pickFormCard(conv.participantUsername, formCards, usedCards);
    if (cardId) merges.push({ cardId, conv });
    else fresh.push(conv);
  }
  let merged = 0;
  if (merges.length > 0) {
    const { data: cards } = await supabase
      .from('leads')
      .select('id, source')
      .in('id', merges.map((m) => m.cardId));
    const sourceById = new Map((cards ?? []).map((c) => [c.id as string, (c.source ?? {}) as Record<string, unknown>]));
    await inChunks(merges, 10, async ({ cardId, conv }) => {
      const { error } = await supabase
        .from('leads')
        .update({
          account_id: conv.accountId,
          conversation_id: conv.id,
          ...(conv.participantName ? { name: conv.participantName } : {}),
          source: { ...sourceById.get(cardId), ...sourceOf(conv) },
          ctwa_captured_at: ctwaCapturedAt(conv.metadata, conv.updatedTime),
          last_message: conv.lastMessage?.slice(0, 500) ?? null,
          last_message_at: conv.updatedTime,
          ...(conv.participantPicture ? { picture_url: conv.participantPicture } : {}),
          messages_synced_at: null,
          ledger_synced_at: null,
        })
        .eq('id', cardId);
      if (!error) merged++;
    });
  }

  const rows: Record<string, unknown>[] = [];
  let formFetches = 0;
  await inChunks(fresh, CONCURRENCY, async (conv) => {
    const answers =
      parseLeadForm(conv.lastMessage) ??
      (formFetches++ < MAX_FORM_FETCHES ? await findFormAnswers(conv) : null);
    rows.push({
      account_id: conv.accountId,
      conversation_id: conv.id,
      platform: 'whatsapp',
      name: conv.participantName ?? null,
      phone: conv.participantUsername ?? null,
      username: conv.participantUsername ?? null,
      stage_id: stage.id,
      source: sourceOf(conv),
      ctwa_captured_at: ctwaCapturedAt(conv.metadata, conv.updatedTime),
      form_answers: answers ?? {},
      last_message: conv.lastMessage?.slice(0, 500) ?? null,
      last_message_at: conv.updatedTime,
      picture_url: conv.participantPicture ?? null,
    });
  });

  if (seesWhatsApp && rows.length > 0) {
    const { error } = await supabase
      .from('leads')
      .upsert(rows, { onConflict: 'account_id,conversation_id', ignoreDuplicates: true });
    if (error) return Response.json({ error: error.message, code: 'db_error' }, { status: 500 });
  }

  const changed = customers.filter((c) => {
    const row = existing.get(`${c.accountId}:${c.id}`);
    if (!row) return false;
    if (linkedLeads.has(row.id) && !isNewer(row.id, c.updatedTime)) return false;
    const photoChanged = !!c.participantPicture && c.participantPicture !== row.picture_url;
    return (
      photoChanged ||
      new Date(row.last_message_at ?? 0).getTime() !== new Date(c.updatedTime).getTime()
    );
  });
  await inChunks(changed, 10, async (conv) => {
    const row = existing.get(`${conv.accountId}:${conv.id}`)!;
    byId.set(row.id, { id: row.id, last_message_at: conv.updatedTime });
    await supabase
      .from('leads')
      .update({
        last_message: conv.lastMessage?.slice(0, 500) ?? null,
        last_message_at: conv.updatedTime,
        name: conv.participantName ?? null,
        ...(conv.participantPicture ? { picture_url: conv.participantPicture } : {}),
      })
      .eq('id', row.id);
  });

  // Instagram não cria lead sozinho (a pessoa envia a conversa para o pipeline), mas quem já é lead
  // acompanha a conversa: última mensagem, nome e foto. Falha aqui não derruba a sincronização.
  let instagramUpdated = 0;
  const hasInstagramLeads =
    [...existing.values()].some((row) => row.platform === 'instagram') || links.some((l) => l.platform === 'instagram');
  if (hasInstagramLeads) {
    try {
      const igConversations: Conversation[] = [];
      const instagramDone = stopBefore(since);
      let igCursor: string | null = null;
      for (let page = 0; page < MAX_INSTAGRAM_PAGES; page++) {
        const params = new URLSearchParams({ platform: 'instagram', limit: '100', sortOrder: 'desc' });
        if (igCursor) params.set('cursor', igCursor);
        const res = await zernioFetch(`/v1/inbox/conversations?${params}`);
        if (!res.ok) break;
        const body = (await res.json()) as ConversationsPage;
        igConversations.push(...(body.data ?? []));
        igCursor = body.pagination?.nextCursor ?? null;
        if (!body.pagination?.hasMore || !igCursor || instagramDone(body.data ?? [])) break;
      }
      igConversations.forEach((c) => {
        if (selected.has(c.accountId)) touchLinked(c);
      });
      const igChanged = igConversations.filter((c) => {
        if (c.platform !== 'instagram' || !selected.has(c.accountId)) return false;
        const row = existing.get(`${c.accountId}:${c.id}`);
        if (row && linkedLeads.has(row.id) && !isNewer(row.id, c.updatedTime)) return false;
        return row?.platform === 'instagram' && !instagramLeadFresh(row, c);
      });
      await inChunks(igChanged, 10, async (conv) => {
        const row = existing.get(`${conv.accountId}:${conv.id}`)!;
        byId.set(row.id, { id: row.id, last_message_at: conv.updatedTime });
        const { error } = await supabase.from('leads').update(instagramRefresh(conv)).eq('id', row.id);
        if (!error) instagramUpdated++;
      });
    } catch {
      // Best effort: as conversas do Instagram são lidas de novo na próxima sincronização.
    }
  }

  await inChunks([...touched], 10, async ([leadId, conv]) => {
    // A principal pode ter acabado de gravar uma mensagem ainda mais nova nesta mesma rodada.
    if (!isNewer(leadId, conv.updatedTime)) return;
    await supabase
      .from('leads')
      .update({ last_message: conv.lastMessage?.slice(0, 500) ?? null, last_message_at: conv.updatedTime })
      .eq('id', leadId);
  });

  // Clique de anúncio de WhatsApp (ctwa_clid) que a Zernio registrou depois de o lead já existir,
  // ou um clique mais novo (vale o último). Só a data é guardada: o código fica na Zernio.
  const clicked = customers.flatMap((c) => {
    const row = existing.get(`${c.accountId}:${c.id}`);
    const at = ctwaCapturedAt(c.metadata, c.updatedTime);
    if (!row || !at) return [];
    const same = row.ctwa_captured_at && new Date(row.ctwa_captured_at).getTime() === new Date(at).getTime();
    return same ? [] : [{ id: row.id, at }];
  });
  await inChunks(clicked, 10, async ({ id, at }) => {
    await supabase.from('leads').update({ ctwa_captured_at: at }).eq('id', id);
  });

  // Formulários da Meta que ainda não viraram conversa entram no pipeline como card "só formulário".
  let forms: FormImportResult = { created: 0, linked: 0 };
  const waAccountId = [...selected][0];
  // Só com quem vê todos os leads: quem não vê gastaria a vez da leitura e o banco recusaria os cards.
  if (seesWhatsApp && seesAll && waAccountId) {
    try {
      forms = await importFormLeads(supabase, { accountId: waAccountId, stageId: stage.id, now: new Date() });
    } catch {
      // Best effort: os formulários são lidos de novo na próxima sincronização.
    }
  }

  // Read messages for new or changed leads (response time, engagement, who spoke last).
  const stale: { id: string; account_id: string; conversation_id: string; last_message_at: string | null; messages_synced_at: string | null }[] = [];
  for (let from = 0; ; from += 1000) {
    const { data } = await supabase
      .from('leads')
      .select('id, account_id, conversation_id, last_message_at, messages_synced_at')
      // Card "só formulário" não tem conversa na Zernio para ler.
      .not('conversation_id', 'like', 'form:%')
      .range(from, from + 999);
    for (const row of data ?? []) {
      // Nem o segundo negócio da pessoa: a conversa é lida pelo primeiro.
      if (!hasConversation(row.conversation_id)) continue;
      const synced = row.messages_synced_at ? new Date(row.messages_synced_at).getTime() : 0;
      const last = row.last_message_at ? new Date(row.last_message_at).getTime() : 0;
      if (!synced || synced < last) stale.push(row);
    }
    if (!data || data.length < 1000) break;
  }
  stale.sort((a, b) => Number(!!a.messages_synced_at) - Number(!!b.messages_synced_at));
  let measured = 0;
  await inChunks(stale.slice(0, MAX_STATS_PER_SYNC), CONCURRENCY, async (row) => {
    try {
      const stats = await readLeadStats([row, ...links.filter((l) => l.lead_id === row.id)]);
      if (!stats) return;
      const { error } = await supabase
        .from('leads')
        .update({ ...stats, messages_synced_at: new Date().toISOString() })
        .eq('id', row.id);
      if (!error) measured++;
    } catch {
      // Best effort: tried again on the next sync.
    }
  });

  return Response.json({
    created: (seesWhatsApp ? rows.length : 0) + createdByServer,
    merged,
    forms,
    updated: changed.length + instagramUpdated,
    ctwa: clicked.length,
    total: customers.length,
    measured,
    pending: Math.max(0, stale.length - measured),
  });
}
