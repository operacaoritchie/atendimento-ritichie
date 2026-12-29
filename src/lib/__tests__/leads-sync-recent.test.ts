import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Rodada curta: para de virar páginas quando chega em conversa parada há mais de uma hora.

const h = vi.hoisted(() => ({ update: vi.fn(), leads: [] as Record<string, unknown>[] }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    from: (table: string) => {
      if (table === 'pipeline_stages') return { select: () => ({ eq: () => ({ single: async () => ({ data: { id: 's1' }, error: null }) }) }) };
      const range = async () => ({ data: table === 'leads' ? h.leads : [], error: null });
      return {
        select: () => ({ range, not: () => ({ range }), in: async () => ({ data: [] }) }),
        upsert: async () => ({ error: null }),
        update: (patch: unknown) => ({ eq: async (_c: string, id: string) => { h.update(id, patch); return { error: null }; } }),
      };
    },
  }),
}));
vi.mock('@/lib/server/access', () => ({ getAccess: async () => ({ member: { approved: true, role: 'admin' } }) }));
vi.mock('@/lib/server/form-leads', () => ({ readBlocklist: async () => new Map(), importFormLeads: async () => ({ created: 0, linked: 0 }) }));
vi.mock('@/lib/server/settings', () => ({
  fetchMessageAccounts: async () => ({ accounts: [] }), readSettings: () => ({ selectedAccountIds: ['WA', 'IG'] }),
}));

const NOW = new Date('2026-12-29T14:00:00Z').getTime();
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const conv = (platform: 'whatsapp' | 'instagram', id: string, at: string) => ({
  id, platform, accountId: platform === 'whatsapp' ? 'WA' : 'IG', status: 'active', participantName: id, participantUsername: id, lastMessage: 'oi', updatedTime: at,
});
const lead = (id: string, platform: string, at: string) => ({
  id, account_id: platform === 'whatsapp' ? 'WA' : 'IG', conversation_id: id, platform, phone: null, last_message_at: at,
  messages_synced_at: '2099-01-01T00:00:00Z', picture_url: null, ctwa_captured_at: null,
});

let pages: Record<string, unknown[][]>;
let listed: string[];
const run = async (query = '') => {
  const { POST } = await import('@/app/api/leads/sync/route');
  return (await POST(new Request(`https://crm.test/api/leads/sync${query}`, { method: 'POST' }))).status;
};

beforeEach(() => {
  process.env.ZERNIO_API_KEY = 'k';
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  h.update.mockReset(); listed = [];
  h.leads = [lead('ig-antiga', 'instagram', ago(500)), lead('wa-antiga', 'whatsapp', ago(500))];
  pages = {
    whatsapp: [[conv('whatsapp', 'wa1', ago(5)), conv('whatsapp', 'wa2', ago(90))], [conv('whatsapp', 'wa-antiga', ago(400))]],
    instagram: [[conv('instagram', 'ig1', ago(1)), conv('instagram', 'ig2', ago(120))], [conv('instagram', 'ig-antiga', ago(300))], []],
  };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/messages')) return Response.json({ messages: [] });
    const platform = url.searchParams.get('platform')!;
    const page = Number(url.searchParams.get('cursor') ?? 0);
    listed.push(`${platform}:${page}:${url.searchParams.get('sortOrder')}`);
    const hasMore = page + 1 < pages[platform].length;
    return Response.json({ data: pages[platform][page], pagination: { hasMore, nextCursor: hasMore ? String(page + 1) : null } });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('rodada curta', () => {
  it('uma página de cada canal quando ela já passa da última hora', async () => {
    expect(await run('?scope=recent')).toBe(200);
    expect(listed).toEqual(['whatsapp:0:desc', 'instagram:0:desc']);
  });
  it('a completa continua lendo tudo e acha a conversa antiga', async () => {
    await run();
    expect(listed).toHaveLength(5);
    expect(h.update.mock.calls.map(([id]) => id).sort()).toEqual(['ig-antiga', 'wa-antiga']);
  });
  it('dia cheio: segue virando enquanto a página inteira é da última hora', async () => {
    pages.whatsapp = [[conv('whatsapp', 'a', ago(1)), conv('whatsapp', 'b', ago(20))], [conv('whatsapp', 'wa-antiga', ago(30)), conv('whatsapp', 'd', ago(70))], []];
    await run('?scope=recent');
    expect(listed.filter((l) => l.startsWith('whatsapp'))).toHaveLength(2);
    expect(h.update).toHaveBeenCalledWith('wa-antiga', expect.objectContaining({ last_message_at: ago(30) }));
  });
  it('página fora de ordem ou sem data: não confia e lê tudo', async () => {
    pages.instagram[0] = [conv('instagram', 'ig2', ago(120)), conv('instagram', 'ig1', ago(1))];
    pages.whatsapp[0] = [conv('whatsapp', 'wa1', ''), conv('whatsapp', 'wa2', ago(90))];
    await run('?scope=recent');
    expect(listed).toHaveLength(5);
  });
});
