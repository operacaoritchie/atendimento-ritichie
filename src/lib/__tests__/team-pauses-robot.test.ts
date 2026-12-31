import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ rpc: vi.fn(), zernioFetch: vi.fn(), recordSent: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: m.rpc }) }));
vi.mock('@/lib/server/ledger', () => ({ recordSent: m.recordSent }));
vi.mock('@/lib/server/access', async (original) => ({ ...(await original<object>()), guardConversation: async () => null, guardSend: async () => null }));
vi.mock('@/lib/server/push-team', () => ({ pushToTeam: vi.fn() }));

import { POST as send } from '@/app/api/conversations/[conversationId]/messages/route';
import { POST as create } from '@/app/api/conversations/route';

const ctx = { params: Promise.resolve({ conversationId: 'c1' }) };
const url = 'https://crm.test/api/conversations/c1/messages';
const paused = () => m.rpc.mock.calls.filter(([name]) => name === 'flow_human_replied').map(([, a]) => a);
const here = { p_account: 'WA', p_conversation: 'c1' };
let upstream: ReturnType<typeof vi.fn>;

const media = (extra: Record<string, string> = {}) => {
  const form = new FormData();
  form.append('accountId', 'WA');
  form.append('attachment', new File(['conteudo'], 'foto.jpg', { type: 'image/jpeg' }));
  for (const [k, v] of Object.entries(extra)) form.append(k, v);
  return form;
};
const json = (body: object) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  process.env.ZERNIO_API_KEY = 'zrk_fake';
  m.rpc.mockResolvedValue({ data: null, error: null });
  /** O que chegou na Zernio, lido até o fim como ela faria. */
  upstream = vi.fn(async (_u: string, init: RequestInit) => {
    await new Response(init.body as BodyInit).arrayBuffer();
    return Response.json({ success: true, data: { messageId: 'M', conversationId: 'c1' } });
  });
  vi.stubGlobal('fetch', upstream);
});

describe('a equipe escreveu: o robô para', () => {
  it('texto', async () => {
    expect((await send(new Request(url, json({ accountId: 'WA', message: 'oi' })), ctx)).status).toBe(200);
    expect(paused()).toEqual([here]);
  });
  it.each([['foto ou arquivo', {}], ['áudio gravado', { voiceNote: 'true' }]])('%s, com a conta no endereço ou só no formulário', async (_l, extra) => {
    for (const u of [`${url}?accountId=WA`, url]) {
      expect((await send(new Request(u, { method: 'POST', body: media(extra) }), ctx)).status).toBe(200);
    }
    expect(paused()).toEqual([here, here]);
    expect(m.recordSent.mock.calls.map(([, r]) => [r.accountId, r.kind])).toEqual([['WA', 'media'], ['WA', 'media']]);
  });
  it('o arquivo chega inteiro na Zernio, sem a conta lida atrapalhar', async () => {
    let got: FormData | undefined;
    upstream.mockImplementation(async (_u: string, init: RequestInit) => {
      got = await new Response(init.body as BodyInit, { headers: { 'content-type': new Headers(init.headers).get('content-type')! } }).formData();
      return Response.json({ success: true, data: { messageId: 'M' } });
    });
    await send(new Request(url, { method: 'POST', body: media() }), ctx);
    expect(got!.get('accountId')).toBe('WA');
    expect(await (got!.get('attachment') as File).text()).toBe('conteudo');
  });
  it('"Nova mensagem" para uma pessoa que já tem conversa', async () => {
    const res = await create(new Request('https://crm.test/api/conversations', json({ accountId: 'WA', participantId: '5511900000000', message: 'oi' })));
    expect((await res.json()).data.conversationId).toBe('c1');
    expect(paused()).toEqual([here]);
  });
  it('não saiu: o robô continua', async () => {
    upstream.mockImplementation(async () => Response.json({ error: 'x' }, { status: 400 }));
    await send(new Request(url, { method: 'POST', body: media() }), ctx);
    await create(new Request('https://crm.test/api/conversations', json({ accountId: 'WA' })));
    expect(paused()).toEqual([]);
  });
  it('falha na pausa não derruba o envio', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    m.rpc.mockResolvedValue({ data: null, error: { message: 'x' } });
    expect((await send(new Request(url, { method: 'POST', body: media() }), ctx)).status).toBe(200);
    expect((await create(new Request('https://crm.test/api/conversations', json({ accountId: 'WA' })))).status).toBe(200);
  });
});
