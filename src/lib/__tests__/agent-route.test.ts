import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const access = vi.hoisted(() => ({ getAccess: vi.fn() }));
vi.mock('@/lib/server/access', () => access);

const usage = { input_tokens: 1000, output_tokens: 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
const answer = (over: object = {}) => ({
  id: 'msg', type: 'message', role: 'assistant', model: 'm', stop_reason: 'end_turn', usage,
  content: [{ type: 'text', text: JSON.stringify({ acao: 'responder', mensagens: ['O preenchimento é R$ 500 por ml.'], botoes: [], area: '', dia: '', horario: '' }) }], ...over,
});
const body = { base: 'Preenchimento: R$ 500 por ml.', can: { answers: true }, known: { area: '', day: '', time: '' }, lines: [{ from: 'person', text: 'Quanto custa?' }] };
const rpc = vi.fn();
const spent = (value: number) => rpc.mockImplementation(async (name: string) => ({ data: name === 'agent_status' ? { spent: value, limit: 10 } : false, error: null }));
const admin = { member: { role: 'admin' }, db: { rpc } };
let upstream: ReturnType<typeof vi.fn>;
const post = async (b: unknown = body) => (await import('@/app/api/flows/agent/route')).POST(new Request('https://crm.test/api/flows/agent', { method: 'POST', body: JSON.stringify(b) }));
const json = async (r: Response) => (await r.json()) as { reply: unknown; error?: string; usd: number };

beforeEach(() => {
  rpc.mockReset();
  spent(0);
  vi.stubEnv('ANTHROPIC_API_KEY', 'chave-falsa');
  access.getAccess.mockResolvedValue(admin);
  upstream = vi.fn(async () => Response.json(answer()));
  vi.stubGlobal('fetch', upstream);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('rota do agente', () => {
  it('só administrador, e só com a chave', async () => {
    access.getAccess.mockResolvedValue({ member: { role: 'seller' } });
    expect((await post()).status).toBe(403);
    access.getAccess.mockResolvedValue(Response.json({ error: 'x' }, { status: 401 }));
    expect((await post()).status).toBe(401);
    access.getAccess.mockResolvedValue(admin);
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    expect((await post()).status).toBe(503);
    expect(upstream).not.toHaveBeenCalled();
  });
  it('recusa corpo inválido sem chamar a IA', async () => {
    for (const b of [null, {}, { ...body, base: '' }, { ...body, lines: [] }, { ...body, base: 'a'.repeat(12_001) }]) expect((await post(b)).status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });
  it('pede o modelo combinado, com o reserva e o formato, e calcula o custo', async () => {
    const r = await json(await post());
    expect(r).toMatchObject({ reply: { exit: null, texts: ['O preenchimento é R$ 500 por ml.'] }, usd: 0.014 });
    const [, init] = upstream.mock.calls[0] as [string, { body: string; headers: Headers }];
    expect(JSON.parse(init.body)).toMatchObject({ model: 'claude-opus-5-6', fallbacks: 'default', output_config: { format: { type: 'json_schema' } } });
    expect(new Headers(init.headers).get('anthropic-beta')).toContain('server-side-fallback-2026-07-01');
  });
  it('valor fora da base não sai, mas o custo é contado', async () => {
    upstream.mockResolvedValueOnce(Response.json(answer({ content: [{ type: 'text', text: JSON.stringify({ acao: 'responder', mensagens: ['Faço por R$ 300.'], botoes: [] }) }] })));
    expect(await json(await post())).toMatchObject({ reply: null, usd: 0.014, error: expect.stringContaining('não está na base') });
  });
  it.each(['refusal', 'max_tokens', 'schema_enforcement_failed'])('parada %s vira falha', async (stop_reason) => {
    upstream.mockResolvedValueOnce(Response.json(answer({ stop_reason, content: [] })));
    expect((await json(await post())).reply).toBeNull();
  });
  it.each([
    [401, 'invalid x-api-key', 'chave'], [429, 'rate limit', 'pedidos demais'], [400, 'Your credit balance is too low', 'créditos'], [500, 'x', 'não respondeu'],
  ])('erro %s da IA vira aviso claro, sem vazar a conversa', async (status, message, says) => {
    upstream.mockResolvedValueOnce(Response.json({ type: 'error', error: { type: 'x', message } }, { status }));
    const r = await json(await post());
    expect(r.error).toContain(says);
    expect(JSON.stringify((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls)).not.toContain('Quanto custa');
  });
  it('no limite do mês, ou sem conseguir conferir, não chama a IA', async () => {
    spent(10);
    expect((await post()).status).toBe(409);
    rpc.mockResolvedValue({ data: null, error: { message: 'x' } });
    expect((await post()).status).toBe(503);
    expect(upstream).not.toHaveBeenCalled();
  });
  it('registra a resposta e o custo, sem o que a pessoa escreveu', async () => {
    await post();
    const [, row] = rpc.mock.calls.find(([name]) => name === 'agent_log_test')!;
    expect(row).toEqual({ p_data: expect.objectContaining({ action: 'responder', reply: 'O preenchimento é R$ 500 por ml.', usd: 0.014 }) });
    expect(JSON.stringify(row)).not.toContain('Quanto custa');
  });
  it('a chave nunca vai para a tela: só diz se existe', async () => {
    const { GET } = await import('@/app/api/flows/agent/route');
    expect(await (await GET()).json()).toEqual({ key: true });
  });
});

describe('arquivos na chamada da IA', () => {
  const q = { base: body.base, can: body.can, known: body.known, lines: [{ from: 'person' as const, text: '[mandou uma foto]' }] };
  const ask = async (files: object[]) => (await import('@/lib/server/agent')).askAgent({ ...q, files: files as never });
  const sentTo = (i: number) => {
    const [url, init] = upstream.mock.calls[i] as [string, { body: string }];
    return { url: String(url), body: JSON.parse(init.body) as { messages: { content: { type: string }[] }[] } };
  };
  it('foto vai antes da conversa, em uma chamada só', async () => {
    expect((await ask([{ kind: 'image', type: 'image/png', data: 'QQ==' }])).reply).toBeTruthy();
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(sentTo(0).body.messages[0].content).toMatchObject([{ type: 'image', source: { type: 'base64', media_type: 'image/png' } }, { type: 'text' }]);
  });
  it('PDF é medido antes: comprido não vai para a IA nem custa', async () => {
    upstream.mockResolvedValueOnce(Response.json({ input_tokens: 90_000 }));
    expect(await ask([{ kind: 'pdf', data: 'QQ==' }])).toMatchObject({ reply: null, usd: 0, error: expect.stringContaining('comprido') });
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(sentTo(0).url).toContain('count_tokens');
    upstream.mockResolvedValueOnce(Response.json({ input_tokens: 5_000 }));
    expect((await ask([{ kind: 'pdf', data: 'QQ==' }])).reply).toBeTruthy();
  });
});
