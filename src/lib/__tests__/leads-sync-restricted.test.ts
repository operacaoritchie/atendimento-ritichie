import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Quem só vê os próprios leads: a sincronização não pode tentar criar lead pela sessão da pessoa (o banco recusa
// e a rodada inteira caía); quem cria é a função do servidor. Regressão do caso de 22/12/2026.

const h = vi.hoisted(() => ({
  member: { approved: true, role: 'member', only_own_leads: true, can_see_whatsapp: true } as Record<string, unknown>,
  upsert: vi.fn(),
  update: vi.fn(),
  rpc: vi.fn(),
  importFormLeads: vi.fn(),
}));

/** Leads que a sessão enxerga: só o da própria pessoa, com a última mensagem atrasada. */
const OWN = {
  id: 'l1', account_id: 'acc', conversation_id: 'minha', phone: '+5531900000001', platform: 'whatsapp',
  last_message_at: '2026-12-22T10:00:00.000Z', messages_synced_at: '2099-01-01T00:00:00Z', picture_url: null, ctwa_captured_at: null,
};

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    from: (table: string) => {
      if (table === 'pipeline_stages') {
        return { select: () => ({ eq: () => ({ single: async () => ({ data: { id: 's1' }, error: null }) }) }) };
      }
      const range = async () => ({ data: [OWN], error: null });
      return {
        select: () => ({ range, not: () => ({ range }) }),
        upsert: h.upsert,
        update: (patch: unknown) => ({
          eq: async (_col: string, id: string) => {
            h.update(id, patch);
            return { error: null };
          },
        }),
      };
    },
  }),
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ rpc: h.rpc }) }));
vi.mock('@/lib/server/access', () => ({ getAccess: async () => ({ member: h.member }) }));
vi.mock('@/lib/server/form-leads', () => ({ readBlocklist: async () => new Map(), importFormLeads: h.importFormLeads }));
vi.mock('@/lib/server/settings', () => ({
  fetchMessageAccounts: async () => ({ accounts: [] }),
  readSettings: () => ({ selectedAccountIds: ['acc'] }),
}));

const conv = (id: string, at: string) => ({
  id, accountId: 'acc', platform: 'whatsapp', status: 'active', participantName: id,
  participantUsername: '+5531900000009', lastMessage: 'oi', updatedTime: at,
});

const run = async () => {
  const { POST } = await import('@/app/api/leads/sync/route');
  const res = await POST(new Request('https://crm.test/api/leads/sync', { method: 'POST' }));
  return { status: res.status, body: (await res.json()) as { created: number } };
};

beforeEach(() => {
  process.env.ZERNIO_API_KEY = 'k';
  process.env.PUSH_WEBHOOK_TOKEN = 'tok';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fake.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_fake';
  for (const f of [h.upsert, h.update, h.rpc, h.importFormLeads]) f.mockReset();
  h.member.only_own_leads = true;
  h.upsert.mockResolvedValue({ error: null });
  h.importFormLeads.mockResolvedValue({ created: 0, linked: 0 });
  h.rpc.mockImplementation(async (_n: string, a: { p_leads: { conversation_id: string }[]; p_touch_only: boolean }) => ({
    data: a.p_leads.map((l) => ({
      conversation_id: l.conversation_id,
      result: l.conversation_id === 'de-outro' ? 'unchanged' : a.p_touch_only ? 'missing' : 'created',
    })),
    error: null,
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: unknown) =>
      String(url).includes('/messages')
        ? Response.json({ messages: [] })
        : Response.json({
            data: [
              conv('nova', '2026-12-22T12:00:00.000Z'),
              conv('de-outro', '2026-12-22T11:00:00.000Z'),
              conv('minha', '2026-12-22T11:30:00.000Z'),
            ],
          }),
    ),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('sincronização de quem só vê os próprios leads', () => {
  it('cria pelo servidor só o que falta, atualiza os dela e não usa a sessão para criar', async () => {
    const { status, body } = await run();
    expect(status).toBe(200);
    expect(body.created).toBe(1);
    expect(h.upsert).not.toHaveBeenCalled();
    const creates = h.rpc.mock.calls.filter(([, a]) => !a.p_touch_only);
    expect(creates).toHaveLength(1);
    expect(creates[0][1].p_leads.map((l: { conversation_id: string }) => l.conversation_id)).toEqual(['nova']);
    expect(h.update).toHaveBeenCalledWith('l1', expect.objectContaining({ last_message_at: '2026-12-22T11:30:00.000Z' }));
  });

  it('banco recusou a criação: os leads dela continuam sendo atualizados', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.rpc.mockResolvedValue({ data: null, error: { message: 'falhou' } });
    const { status } = await run();
    expect(status).toBe(200);
    expect(h.update).toHaveBeenCalledWith('l1', expect.objectContaining({ last_message_at: '2026-12-22T11:30:00.000Z' }));
  });

  it('não gasta a vez da leitura dos formulários da Meta', async () => {
    await run();
    expect(h.importFormLeads).not.toHaveBeenCalled();
  });

  it('quem vê todos os leads continua criando pela própria sessão', async () => {
    h.member.only_own_leads = false;
    const { status } = await run();
    expect(status).toBe(200);
    expect(h.rpc).not.toHaveBeenCalled();
    expect(h.upsert).toHaveBeenCalledTimes(1);
    expect(h.importFormLeads).toHaveBeenCalledTimes(1);
  });
});
