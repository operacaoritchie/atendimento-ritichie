import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Lead com duas conversas (Direct + WhatsApp) na sincronização: a última mensagem é a mais nova das duas e
// nunca anda para trás, e quem deixou o telefone no Instagram não ganha outro card quando escreve no WhatsApp.

const h = vi.hoisted(() => ({
  update: vi.fn(), upsert: vi.fn(), rpc: vi.fn(),
  leads: [] as Record<string, unknown>[], links: [] as Record<string, unknown>[], linksError: null as null | { message: string },
}));

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    from: (table: string) => {
      if (table === 'pipeline_stages') return { select: () => ({ eq: () => ({ single: async () => ({ data: { id: 's1' }, error: null }) }) }) };
      const range = async () =>
        table === 'lead_conversations' ? { data: h.linksError ? null : h.links, error: h.linksError } : { data: h.leads, error: null };
      return {
        select: () => ({ range, not: () => ({ range }), in: async () => ({ data: [] }) }),
        upsert: h.upsert,
        update: (patch: unknown) => ({ eq: async (_c: string, id: string) => { h.update(id, patch); return { error: null }; } }),
      };
    },
  }),
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ rpc: h.rpc }) }));
vi.mock('@/lib/server/access', () => ({ getAccess: async () => ({ member: { approved: true, role: 'admin' } }) }));
vi.mock('@/lib/server/form-leads', () => ({ readBlocklist: async () => new Map(), importFormLeads: async () => ({ created: 0, linked: 0 }) }));
vi.mock('@/lib/server/settings', () => ({
  fetchMessageAccounts: async () => ({ accounts: [] }),
  readSettings: () => ({ selectedAccountIds: ['WA', 'IG'] }),
}));

const SYNCED = '2099-01-01T00:00:00Z';
const lead = (over: Record<string, unknown>) => ({
  id: 'l1', account_id: 'IG', conversation_id: '177', platform: 'instagram', phone: '+5531977770002',
  last_message_at: '2026-12-20T10:00:00.000Z', messages_synced_at: SYNCED, picture_url: null, ctwa_captured_at: null, ...over,
});
const wa = (over: Record<string, unknown> = {}) => ({
  id: 'w1', accountId: 'WA', platform: 'whatsapp', status: 'active', participantName: 'Zap', participantUsername: '553177770002',
  lastMessage: 'oi do zap', updatedTime: '2026-12-21T10:00:00.000Z', metadata: { ctwa_clid: 'clique', ctwa_captured_at: '2026-12-21T09:00:00.000Z' }, ...over,
});
const ig = (over: Record<string, unknown> = {}) => ({
  id: '177', accountId: 'IG', platform: 'instagram', status: 'active', participantName: 'Ana', participantUsername: 'ana',
  lastMessage: 'oi do direct', updatedTime: '2026-12-19T10:00:00.000Z', ...over,
});
const LINK = { account_id: 'WA', conversation_id: 'w1', platform: 'whatsapp', lead_id: 'l1' };

let conversations: Record<string, unknown[]>;
let messages: Record<string, unknown[]>;
const run = async () => {
  const { POST } = await import('@/app/api/leads/sync/route');
  const res = await POST(new Request('https://crm.test/api/leads/sync', { method: 'POST' }));
  return { status: res.status, body: await res.json() };
};

beforeEach(() => {
  process.env.ZERNIO_API_KEY = 'k';
  process.env.PUSH_WEBHOOK_TOKEN = 'tok';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fake.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_fake';
  h.leads = [lead({})]; h.links = []; h.linksError = null;
  h.update.mockReset(); h.upsert.mockReset().mockResolvedValue({ error: null });
  h.rpc.mockReset().mockImplementation(async (_n: string, a: { p_leads: { conversation_id: string }[]; p_touch_only: boolean }) => ({
    data: a.p_leads.map((l) => ({ conversation_id: l.conversation_id, result: a.p_touch_only ? 'missing' : 'merged' })), error: null,
  }));
  conversations = { whatsapp: [], instagram: [] }; messages = {};
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = new URL(String(input));
    const m = url.pathname.match(/conversations\/([^/]+)\/messages/);
    if (m) return Response.json({ messages: messages[decodeURIComponent(m[1])] ?? [] });
    return Response.json({ data: conversations[url.searchParams.get('platform') ?? ''] ?? [], pagination: { hasMore: false } });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const patches = () => h.update.mock.calls.map(([id, p]) => [id, p]);

describe('sincronização com a segunda conversa', () => {
  it('quem deixou o telefone no Instagram e escreve no WhatsApp: vai para o servidor juntar, sem card novo', async () => {
    conversations.whatsapp = [wa()];
    const { status } = await run();
    expect(status).toBe(200);
    expect(h.upsert).not.toHaveBeenCalled();
    expect(h.rpc.mock.calls.at(-1)?.[1]).toMatchObject({ p_touch_only: false, p_leads: [{ conversation_id: 'w1' }] });
  });
  it('conversa já juntada: mensagem mais nova atualiza só a última mensagem', async () => {
    h.links = [LINK]; conversations.whatsapp = [wa()];
    await run();
    expect(patches()).toEqual([['l1', { last_message: 'oi do zap', last_message_at: '2026-12-21T10:00:00.000Z' }]]);
    expect(h.upsert).not.toHaveBeenCalled(); expect(h.rpc).not.toHaveBeenCalled();
  });
  it('conversa já juntada com mensagem antiga: nada muda', async () => {
    h.links = [LINK]; conversations.whatsapp = [wa({ updatedTime: '2026-12-01T00:00:00.000Z' })];
    await run();
    expect(h.update).not.toHaveBeenCalled();
  });
  it('Direct mais antigo que o WhatsApp não puxa a última mensagem para trás', async () => {
    h.links = [LINK]; h.leads = [lead({ last_message_at: '2026-12-21T10:00:00.000Z' })];
    conversations.whatsapp = [wa()]; conversations.instagram = [ig()];
    await run();
    expect(patches().filter(([, p]) => (p as Record<string, unknown>).last_message_at)).toEqual([]);
  });
  it('lead do WhatsApp com Direct juntado: vale a mais nova das duas', async () => {
    h.leads = [lead({ id: 'l2', account_id: 'WA', conversation_id: 'w1', platform: 'whatsapp', last_message_at: '2026-12-21T10:00:00.000Z' })];
    h.links = [{ account_id: 'IG', conversation_id: '177', platform: 'instagram', lead_id: 'l2' }];
    conversations.whatsapp = [wa({ metadata: {} })]; conversations.instagram = [ig({ updatedTime: '2026-12-22T10:00:00.000Z' })];
    await run();
    expect(patches()).toEqual([['l2', { last_message: 'oi do direct', last_message_at: '2026-12-22T10:00:00.000Z' }]]);
  });
  it('quem falou por último sai das duas conversas', async () => {
    h.links = [LINK]; h.leads = [lead({ messages_synced_at: null })];
    messages = {
      177: [{ direction: 'incoming', createdAt: '2026-12-10T10:00:00Z' }, { direction: 'outgoing', createdAt: '2026-12-10T10:05:00Z' }],
      w1: [{ direction: 'incoming', createdAt: '2026-12-21T10:00:00Z' }],
    };
    await run();
    expect(patches()).toEqual([['l1', expect.objectContaining({
      first_inbound_at: '2026-12-10T10:00:00Z', first_reply_at: '2026-12-10T10:05:00Z', engaged_at: '2026-12-21T10:00:00Z', last_direction: 'incoming',
    })]]);
  });
  it('conversa com mais de 100 mensagens: quem falou por último vem da mensagem mais recente', async () => {
    h.leads = [lead({ messages_synced_at: null })];
    const many = Array.from({ length: 100 }, (_, i) => ({ direction: 'incoming', createdAt: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString() }));
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(String(input));
      if (!url.pathname.endsWith('/messages')) return Response.json({ data: [], pagination: {} });
      return Response.json({ messages: url.searchParams.get('sortOrder') === 'desc' ? [{ direction: 'outgoing', createdAt: '2026-12-22T00:00:00Z' }] : many });
    }));
    await run();
    expect(patches()).toEqual([['l1', expect.objectContaining({ last_direction: 'outgoing' })]]);
  });
  it('banco ainda sem a tabela nova: a sincronização continua como antes', async () => {
    h.linksError = { message: 'relation does not exist' }; h.leads = []; conversations.whatsapp = [wa({ participantUsername: '5531988880000' })];
    const { status } = await run();
    expect(status).toBe(200);
    expect(h.upsert).toHaveBeenCalledTimes(1);
  });
});
