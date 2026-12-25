import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
const runDue = vi.fn();
const zernioFetch = vi.fn();
vi.mock('@/lib/server/server-leads', () => ({ sessionlessDb: () => ({ rpc }) }));
vi.mock('@/lib/server/flows', () => ({ runDue: (...a: unknown[]) => runDue(...a) }));
vi.mock('@/lib/server/zernio', () => ({ zernioFetch: (...a: unknown[]) => zernioFetch(...a) }));
const { POST } = await import('@/app/api/webhooks/flows-tick/route');

const SECRET = 'a'.repeat(64);
const call = (authorization?: string, body: unknown = {}) =>
  POST(new Request('http://x/api/webhooks/flows-tick', { method: 'POST', headers: authorization ? { authorization } : {}, body: JSON.stringify(body) }));

beforeEach(() => {
  vi.stubEnv('PUSH_WEBHOOK_TOKEN', 'tk');
  rpc.mockReset().mockImplementation(async (_n: string, a: { p_secret: string }) => ({ data: a.p_secret === SECRET, error: null }));
  runDue.mockReset().mockResolvedValue(3);
  zernioFetch.mockReset().mockImplementation(async () => new Response('{}'));
});

describe('relógio dos fluxos', () => {
  it('sem cabeçalho ou com formato estranho: 401 sem nem perguntar ao banco', async () => {
    for (const a of [undefined, 'Bearer curto', `Basic ${SECRET}`, `Bearer ${SECRET} x`]) expect((await call(a)).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
    expect(runDue).not.toHaveBeenCalled();
  });
  it('segredo errado: 401 e nada roda', async () => {
    expect((await call(`Bearer ${'b'.repeat(64)}`)).status).toBe(401);
    expect(runDue).not.toHaveBeenCalled();
  });
  it('segredo certo: roda', async () => {
    const res = await call(`Bearer ${SECRET}`);
    expect(await res.json()).toEqual({ ok: true, ran: 3 });
  });
  it('banco fora do ar: 500 e nada roda', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'x' } });
    expect((await call(`Bearer ${SECRET}`)).status).toBe(500);
    expect(runDue).not.toHaveBeenCalled();
  });
  it('medir: só com o segredo certo, e não roda os fluxos', async () => {
    expect((await call('Bearer x', { medir: true })).status).toBe(401);
    expect(zernioFetch).not.toHaveBeenCalled();
    const body = await (await call(`Bearer ${SECRET}`, { medir: true })).json();
    expect(body.db_ms).toHaveLength(5);
    expect(body.zernio_ms).toHaveLength(5);
    expect(runDue).not.toHaveBeenCalled();
  });
});
