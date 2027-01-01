import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ zernioFetch: vi.fn(), outside: vi.fn(), pushToTeam: vi.fn(), askAgent: vi.fn(), hasAgentKey: vi.fn(), oidc: vi.fn() }));
vi.mock('@vercel/oidc', () => ({ getVercelOidcToken: m.oidc }));
vi.mock('@/lib/server/zernio', () => ({ zernioFetch: m.zernioFetch, fetchWithTimeout: m.outside }));
vi.mock('@/lib/server/push-team', () => ({ pushToTeam: m.pushToTeam }));
vi.mock('@/lib/server/agent', () => ({ askAgent: m.askAgent, hasAgentKey: m.hasAgentKey }));

import type { FlowGraph, FlowInbound, FlowNode, FlowNodeData, NodeType } from '@/lib/flows/types';
import { handleInbound, runDue, startFlow } from '@/lib/server/flows';

const IA = '00000000-0000-4000-8000-000000000001';
const VIVO = '00000000-0000-4000-8000-000000000002';
const n = (id: string, type: NodeType, data: FlowNodeData = {}): FlowNode => ({ id, type, data, position: { x: 0, y: 0 } });
const e = (source: string, target: string, sourceHandle?: string) => ({ id: `${source}>${target}`, source, target, sourceHandle });
const agentFlow: FlowGraph = {
  id: IA, name: 'Agente', version: 1,
  nodes: [
    n('t', 'trigger', { manual: true, trigger: 'keyword', keywords: [{ value: 'PALAVRA COMBINADA', match: 'exact' }] }), n('q', 'question', { messages: [{ text: 'O que quer melhorar?' }] }),
    n('ia', 'agent', { base: 'Preço: R$ 500.', can: {}, amount: 2, unit: 'hours', stages: ['novo'] }), n('urg', 'message', { messages: [{ text: 'Ligue 192.' }] }), n('eq', 'message', { messages: [{ text: 'Chamei a equipe.' }] }), n('fim', 'handoff'),
    n('volta', 'question', { messages: [{ text: 'Ainda aí?' }] }),
  ],
  edges: [e('t', 'q'), e('q', 'ia'), e('ia', 'urg', 'opt:urgencia'), e('ia', 'eq', 'opt:equipe'), e('eq', 'fim'), e('urg', 'fim'), e('ia', 'volta', 'timeout'), e('volta', 'ia')],
};
const liveFlow: FlowGraph = { id: VIVO, name: 'No ar', version: 1, nodes: [n('t', 'trigger', { trigger: 'any' }), n('oi', 'message', { messages: [{ text: 'Oi do fluxo de sempre' }] })], edges: [e('t', 'oi')] };

const event = (text: string, over: Partial<FlowInbound> = {}): FlowInbound => ({ kind: 'message', eventId: 'ev', accountId: 'WA', platform: 'whatsapp', conversationId: 'c', text, payload: null, username: null, name: 'Ana', phone: '+5531900000000', at: new Date().toISOString(), ...over }) as unknown as FlowInbound;
const person = (over = {}) => ({ id: 'P', accountId: 'WA', conversationId: 'c', platform: 'whatsapp', username: null, name: 'Ana', phone: '+5531900000000', fields: {}, tagIds: [], lastInboundAt: new Date().toISOString(), optedOut: false, paused: false, ...over });
const session = (nodeId: string, vars: Record<string, string> = {}) => ({ id: 'S', nodeId, waiting: 'reply', vars, flow: agentFlow });

function db(o: { may?: string; flows?: FlowGraph[]; person?: object; session?: object | null; logFails?: boolean; stopped?: boolean } = {}) {
  const base = { person: person(o.person), flows: o.flows ?? [agentFlow, liveFlow], session: o.session ?? null };
  const rpc = vi.fn<(name: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>>(async (name) => {
    if (name === 'flow_begin') return { data: { status: 'ok', first: false, ...base }, error: null };
    if (name === 'flow_due') return { data: [base], error: null };
    if (name === 'agent_may_reply') return o.may === 'erro' ? { data: null, error: { message: 'x' } } : { data: o.may ?? 'ok', error: null };
    if (name === 'agent_log') return o.logFails ? { data: null, error: { message: 'x' } } : { data: !!o.stopped, error: null };
    return { data: null, error: null };
  });
  const called = (name: string) => rpc.mock.calls.filter(([x]) => x === name).map(([, a]) => a as Record<string, never>);
  return { db: { rpc } as never, called, result: () => called('flow_commit')[0].p_result as unknown as { handoff?: boolean; events: { kind: string; detail?: string }[]; session: { status: string; nodeId?: string; vars: Record<string, string> } } };
}
const calls = () => m.zernioFetch.mock.calls.filter(([, init]) => (init as { method?: string } | undefined)?.method === 'POST').map(([path, init]) => ((path as string).endsWith('/typing') ? '…' : (JSON.parse((init as { body: string }).body) as { message: string }).message));
const sent = () => calls().filter((x) => x !== '…');
const reply = (texts: string[], exit: string | null = null) => ({ reply: { exit, texts, buttons: [], notes: { area: '', day: '', time: '' } }, usd: 0.01 });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => { queueMicrotask(fn); return 0; }) as never);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  m.zernioFetch.mockImplementation(async () => Response.json({}));
  m.pushToTeam.mockResolvedValue(null);
  m.hasAgentKey.mockReturnValue(true);
  m.askAgent.mockResolvedValue(reply(['O preço é R$ 500.', 'Quer marcar?']));
});

describe('quem pode falar com o agente', () => {
  it.each(['off', 'limit', 'channel', 'erro'])('%s: a palavra não chama o agente, e o fluxo de sempre atende', async (may) => {
    const x = db({ may });
    expect(await handleInbound(x.db, 'tk', event('palavra combinada'))).toBe('started');
    expect(sent()).toEqual(['Oi do fluxo de sempre']);
    expect(m.askAgent).not.toHaveBeenCalled();
  });
  it('qualquer pessoa começa pela palavra; outra mensagem segue no fluxo de sempre', async () => {
    expect(await handleInbound(db().db, 'tk', event('Palavra combinada'))).toBe('started');
    expect(await handleInbound(db().db, 'tk', event('oi'))).toBe('started');
    expect(sent()).toEqual(['O que quer melhorar?', 'Oi do fluxo de sempre']);
  });
  it('sem fluxo de agente no ar, nada muda: nem consulta o banco', async () => {
    const x = db({ flows: [liveFlow] });
    await handleInbound(x.db, 'tk', event('palavra combinada'));
    expect(x.called('agent_may_reply')).toEqual([]);
    expect(calls()).toEqual(['Oi do fluxo de sempre']);
  });
  it('a equipe não consegue iniciar com o agente desligado', async () => {
    expect(await startFlow(db({ may: 'off' }).db, 'tk', event('oi'), IA)).toEqual({ status: 'not_live' });
    expect(await startFlow(db().db, 'tk', event('oi'), IA)).toEqual({ status: 'started' });
  });
  it('a palavra recomeça mesmo com a equipe já chamada; outra mensagem na pausa fica quieta', async () => {
    const x = db({ person: { paused: true }, session: session('ia') });
    expect(await handleInbound(x.db, 'tk', event('palavra combinada'))).toBe('started');
    expect(x.called('agent_test_restart')).toHaveLength(1);
    expect(await handleInbound(db({ person: { paused: true } }).db, 'tk', event('oi'))).toBe('paused');
    expect(await handleInbound(db({ person: { optedOut: true } }).db, 'tk', event('palavra combinada'))).toBe('opted_out');
  });
});

describe('a conversa', () => {
  it('responde em mensagens separadas, com digitando antes, registra o custo e lembra o que foi dito', async () => {
    const talk = JSON.stringify([{ from: 'robot', text: 'O que quer melhorar?' }]);
    const x = db({ session: session('q', { conversa: talk }) });
    expect(await handleInbound(x.db, 'tk', event('Quanto custa?'))).toBe('resumed');
    expect(calls()).toEqual(['…', 'O preço é R$ 500.', '…', 'Quer marcar?']);
    expect(m.askAgent.mock.calls[0][0].lines).toEqual([{ from: 'robot', text: 'O que quer melhorar?' }, { from: 'person', text: 'Quanto custa?' }]);
    const [log] = x.called('agent_log');
    expect(log).toMatchObject({ p_flow: IA, p_data: { action: 'responder', usd: 0.01, reply: 'O preço é R$ 500.\nQuer marcar?' } });
    expect(JSON.stringify(log)).not.toContain('Quanto custa');
    expect(x.result().session).toMatchObject({ status: 'waiting', nodeId: 'ia' });
    expect(JSON.parse(x.result().session.vars.conversa)).toHaveLength(4);
  });
  it('urgência não passa pela IA', async () => {
    await handleInbound(db({ session: session('ia') }).db, 'tk', event('estou com falta de ar'));
    expect(sent()).toEqual(['Ligue 192.']);
    expect(m.askAgent).not.toHaveBeenCalled();
    expect(m.pushToTeam).toHaveBeenCalled();
  });
  it.each([
    ['estou com falta de ar', null, 'Urgência'],
    ['quero falar com atendente', null, 'Pediu para falar com uma pessoa'],
    ['e o convênio?', 'equipe', 'A IA precisou da equipe'],
  ])('“%s”: o motivo de chamar a equipe fica guardado', async (text, exit, why) => {
    m.askAgent.mockResolvedValue(reply([], exit));
    const x = db({ session: session('ia') });
    await handleInbound(x.db, 'tk', event(text));
    expect(x.result().events.find((ev) => ev.kind === 'handoff')?.detail).toBe(why);
  });
  it('falha da IA também diz o motivo', async () => {
    const why = async (x: ReturnType<typeof db>) => (await handleInbound(x.db, 'tk', event('quanto custa?')), x.result().events.find((ev) => ev.kind === 'handoff')?.detail);
    m.askAgent.mockRejectedValue(new Error('sem crédito'));
    expect(await why(db({ session: session('ia') }))).toBe('A IA não conseguiu responder');
  });
  it('PARAR vale no meio da conversa', async () => {
    const x = db({ session: session('ia') });
    expect(await handleInbound(x.db, 'tk', event('PARAR'))).toBe('opted_out');
    expect(m.askAgent).not.toHaveBeenCalled();
  });
  it.each([
    ['desligaram no meio', { may: 'off' }], ['limite', { may: 'limit' }], ['registro falhou', { logFails: true }],
  ])('%s: nada da IA sai, e a equipe assume', async (_name, o) => {
    const x = db({ ...o, session: session('ia') });
    await handleInbound(x.db, 'tk', event('Quanto custa?'));
    expect(sent()).toEqual(['Chamei a equipe.']);
    expect(x.result().handoff).toBe(true);
  });
  it('sem chave ou com falha da IA, a equipe assume, e o custo da falha é registrado', async () => {
    m.hasAgentKey.mockReturnValueOnce(false);
    await handleInbound(db({ session: session('ia') }).db, 'tk', event('Quanto custa?'));
    m.askAgent.mockResolvedValueOnce({ reply: null, error: 'A IA não respondeu agora.', usd: 0.02 });
    const x = db({ session: session('ia') });
    await handleInbound(x.db, 'tk', event('Quanto custa?'));
    expect(sent()).toEqual(['Chamei a equipe.', 'Chamei a equipe.']);
    expect(x.called('agent_log')[0]).toMatchObject({ p_data: { action: 'falha', usd: 0.02 } });
  });
  it('a resposta que bate no limite ainda sai, e a equipe é avisada do desligamento', async () => {
    await handleInbound(db({ session: session('ia'), stopped: true }).db, 'tk', event('Quanto custa?'));
    expect(sent()).toHaveLength(2);
    expect(m.pushToTeam.mock.calls.map(([, , p]) => (p as { title: string }).title)).toEqual(['Agente de IA desligado']);
  });
  it('digitando que falha não segura a mensagem', async () => {
    m.zernioFetch.mockImplementation(async (path: string) => { if (path.endsWith('/typing')) throw new Error('x'); return Response.json({}); });
    await handleInbound(db({ session: session('ia') }).db, 'tk', event('Quanto custa?'));
    expect(sent()).toHaveLength(2);
  });
  it('canal cheio: insiste, sem pedir outra resposta à IA', async () => {
    const now = vi.spyOn(Date, 'now');
    let full = true;
    let t = Date.parse('2026-12-31T12:00:00Z');
    now.mockImplementation(() => (t += 6_000));
    m.zernioFetch.mockImplementation(async (path: string) => {
      if (path.endsWith('/messages') && full) { full = false; return new Response('{}', { status: 429, headers: { 'retry-after': '1' } }); }
      return Response.json({});
    });
    await handleInbound(db({ session: session('ia'), person: { lastInboundAt: new Date(t).toISOString() } }).db, 'tk', event('Quanto custa?'));
    now.mockRestore();
    expect(sent()).toEqual(['O preço é R$ 500.', 'O preço é R$ 500.', 'Quer marcar?']);
    expect(m.askAgent).toHaveBeenCalledTimes(1);
  });
});

describe('lembrete do relógio', () => {
  it('sai com o agente ligado, e não sai se desligaram ou se bateu no limite', async () => {
    await runDue(db({ session: session('ia') }).db, 'tk');
    expect(sent()).toEqual(['Ainda aí?']);
    for (const may of ['off', 'limit']) await runDue(db({ may, session: session('ia') }).db, 'tk');
    expect(sent()).toHaveLength(1);
  });
});

describe('foto e PDF', () => {
  const AT = '2026-12-31T12:00:10.000Z';
  const JPG = Buffer.from('\xff\xd8\xff\xe0foto', 'latin1');
  const PDF = Buffer.from('%PDF-1.7 laudo');
  const path = (id: string) => `/api/v1/whatsapp/media/${id}`;
  const photo = (id = 'a', over: Partial<FlowInbound> = {}) => event('', { media: true, at: AT, files: [{ type: 'image', url: path(id) }], ...over });
  const listed = (at: string, id: string, type = 'image') => ({ direction: 'incoming', message: '', createdAt: at, attachments: [{ type, url: path(id) }] });
  const serve = (files: Record<string, Buffer>, messages: object[] = []) =>
    m.zernioFetch.mockImplementation(async (p: string, init?: { method?: string }) => {
      if (init?.method === 'POST') return Response.json({});
      if (p.includes('/messages?')) return Response.json({ messages });
      const file = files[p.split('/').pop()!];
      return file ? new Response(new Uint8Array(file)) : new Response('x', { status: 404 });
    });
  const asked = () => m.askAgent.mock.calls[0][0] as { files: { kind: string; data: string }[]; lines: { text: string }[] };

  it('a foto vai para a IA, logo depois da abertura ou no meio, e não fica guardada', async () => {
    for (const at of ['q', 'ia']) {
      m.askAgent.mockClear();
      serve({ a: JPG });
      const x = db({ session: session(at) });
      expect(await handleInbound(x.db, 'tk', photo('a', { files: [{ type: 'image', url: `https://zernio.com${path('a')}` }] }))).toBe('resumed');
      expect(asked().files).toEqual([{ kind: 'image', type: 'image/jpeg', data: JPG.toString('base64') }]);
      expect(asked().lines.at(-1)!.text).toBe('[mandou uma foto]');
      const saved = JSON.stringify([x.result(), x.called('agent_log')]);
      expect(saved).not.toContain(JPG.toString('base64'));
      expect(saved).not.toContain('whatsapp/media');
    }
  });
  it('fotos mandadas juntas valem por uma resposta só', async () => {
    const other = Buffer.concat([JPG, Buffer.from('2')]);
    serve({ a: JPG, b: other, velha: JPG }, [listed('2026-12-31T12:00:12.000Z', 'b'), listed('2026-12-31T12:00:10.400Z', 'a'), listed('2026-12-31T11:00:00.000Z', 'velha')]);
    const x = db({ session: session('ia') });
    await handleInbound(x.db, 'tk', photo('a'));
    expect(asked().files).toHaveLength(2);
    const vars = x.result().session.vars;
    expect(await handleInbound(db({ session: session('ia', vars) }).db, 'tk', photo('b', { at: '2026-12-31T12:00:12.000Z' }))).toBe('still_waiting');
    expect(await handleInbound(db({ session: session('ia', vars) }).db, 'tk', photo('b', { at: '2026-12-31T12:01:00.000Z' }))).toBe('resumed');
    expect(m.askAgent).toHaveBeenCalledTimes(2);
  });
  it('foto com legenda: vai com o texto, e urgência na legenda não passa pela IA', async () => {
    serve({ a: PDF });
    await handleInbound(db({ session: session('ia') }).db, 'tk', photo('a', { media: undefined, text: 'olha isso', files: [{ type: 'document', url: path('a') }] }));
    expect(asked()).toMatchObject({ files: [{ kind: 'pdf' }] });
    expect(asked().lines.at(-1)!.text).toBe('[mandou um documento] olha isso');
    m.askAgent.mockClear();
    await handleInbound(db({ session: session('ia') }).db, 'tk', photo('a', { media: undefined, text: 'estou com falta de ar' }));
    expect(m.askAgent).not.toHaveBeenCalled();
    expect(sent().at(-1)).toBe('Ligue 192.');
  });
  it.each([
    ['outro tipo de arquivo', { a: Buffer.from('PK word') }, 'só lê foto, PDF e áudio'],
    ['arquivo grande demais', { a: Buffer.concat([JPG, Buffer.alloc(7 * 1024 * 1024)]) }, 'grande demais'],
    ['arquivo que não abre', {}, 'abrir o arquivo'],
  ])('%s: a equipe assume, e o motivo fica no registro', async (_name, files, why) => {
    serve(files as Record<string, Buffer>);
    const x = db({ session: session('ia') });
    await handleInbound(x.db, 'tk', photo());
    expect(m.askAgent).not.toHaveBeenCalled();
    expect(sent()).toEqual(['Chamei a equipe.']);
    expect(x.called('agent_log')[0]).toMatchObject({ p_data: { action: 'falha', usd: 0, error: expect.stringContaining(why) } });
  });
  it('a chave da Zernio não vai para outro endereço, e endereço estranho não é aberto', async () => {
    serve({});
    m.outside.mockResolvedValue(new Response(new Uint8Array(JPG)));
    for (const url of ['https://zernio.com.golpe.com/api/v1/whatsapp/media/a', 'http://10.0.0.1/a', 'https://127.0.0.1/a', 'https://zernio.com/api/v1/whatsapp/media/../../accounts']) {
      await handleInbound(db({ session: session('ia') }).db, 'tk', photo('a', { files: [{ type: 'image', url }] }));
    }
    expect(m.zernioFetch.mock.calls.filter(([p, init]) => !(init as { method?: string })?.method && !(p as string).includes('/messages?'))).toEqual([]);
    expect(m.outside.mock.calls.map(([url]) => url)).toEqual(['https://zernio.com.golpe.com/api/v1/whatsapp/media/a', 'https://zernio.com/api/v1/accounts']);
  });
  it('vídeo: pede para escrever; na segunda vez, a equipe', async () => {
    const video = () => event('', { media: true });
    const x = db({ session: session('q') });
    expect(await handleInbound(x.db, 'tk', video())).toBe('asked_text');
    expect(sent()).toEqual(['Não consigo abrir isso por aqui. Pode escrever?']);
    expect(await handleInbound(db({ session: session('q', { pediu_texto_em: '2026-12-31T10:00:00.000Z' }) }).db, 'tk', video())).toBe('handoff');
  });

  describe('áudio', () => {
    /** Começo e última página de um áudio do WhatsApp, com a duração pedida. */
    const ogg = (seconds: number, extra = '') => {
      const page = Buffer.alloc(27);
      page.write('OggS');
      page.writeBigInt64LE(BigInt(seconds * 48_000), 6);
      return Buffer.concat([Buffer.from('OggS-inicio'), Buffer.from(extra), page]);
    };
    const audio = (id = 'a', over: Partial<FlowInbound> = {}) => photo(id, { files: [{ type: 'audio', url: path(id) }], ...over });
    const gateway = vi.spyOn(globalThis, 'fetch');
    /** O que a transcrição devolve, na ordem dos áudios. */
    const hears = (...texts: string[]) => {
      gateway.mockReset();
      for (const text of texts) gateway.mockResolvedValueOnce(Response.json({ text, durationInSeconds: 60 }));
    };
    const refuses = (status: number) => { gateway.mockReset(); gateway.mockImplementation(async () => new Response('{}', { status })); };
    beforeEach(() => { m.oidc.mockResolvedValue('identidade'); serve({ a: ogg(60) }); });
    afterAll(() => gateway.mockRestore());

    it('vira texto e o agente responde, logo depois da abertura ou no meio', async () => {
      for (const at of ['q', 'ia']) {
        m.askAgent.mockClear();
        hears('Quanto custa?');
        const x = db({ session: session(at) });
        expect(await handleInbound(x.db, 'tk', audio())).toBe('resumed');
        const [url, init] = gateway.mock.calls[0];
        expect(url).toBe('https://ai-gateway.vercel.sh/v4/ai/transcription-model');
        expect(init!.headers).toMatchObject({ Authorization: 'Bearer identidade' });
        expect(JSON.parse(init!.body as string)).toEqual({ audio: ogg(60).toString('base64'), mediaType: 'audio/ogg', providerOptions: { gateway: { disallowPromptTraining: true } } });
        expect(asked().files).toEqual([]);
        expect(asked().lines.at(-1)!.text).toBe('[áudio] Quanto custa?');
        expect(sent()).toContain('O preço é R$ 500.');
        const logs = x.called('agent_log').map((c) => c.p_data as unknown as { action: string; reply: string; usd: number });
        expect(logs.map((l) => l.action)).toEqual(['audio', 'responder']);
        expect(logs[0]).toMatchObject({ reply: 'Áudio de 60 segundos.', error: null });
        expect(logs[0].usd).toBeCloseTo(0.0035, 4);
        // No registro não entra o que a pessoa falou; o áudio não fica em lugar nenhum.
        expect(JSON.stringify(logs)).not.toContain('Quanto custa');
        expect(JSON.stringify([x.result(), logs])).not.toMatch(new RegExp(`whatsapp/media|${ogg(60).toString('base64').slice(0, 20)}`));
      }
    });
    it('vários áudios seguidos têm uma resposta só', async () => {
      serve({ a: ogg(10), b: ogg(20, 'x') }, [listed('2026-12-31T12:00:12.000Z', 'b', 'audio'), listed('2026-12-31T12:00:10.000Z', 'a', 'audio')]);
      hears('Oi', 'Quanto custa?');
      const x = db({ session: session('ia') });
      await handleInbound(x.db, 'tk', audio());
      expect(asked().lines.at(-1)!.text).toBe('[áudio] Oi\n[áudio] Quanto custa?');
      expect(await handleInbound(db({ session: session('ia', x.result().session.vars) }).db, 'tk', audio('b', { at: '2026-12-31T12:00:12.000Z' }))).toBe('still_waiting');
      expect(gateway).toHaveBeenCalledTimes(2);
      expect(m.askAgent).toHaveBeenCalledTimes(1);
    });
    it.each([['Estou com falta de ar.', 'Ligue 192.'], ['Quero falar com uma atendente.', 'Chamei a equipe.']])('“%s” é conferido antes da IA', async (said, answer) => {
      hears(said);
      await handleInbound(db({ session: session('ia') }).db, 'tk', audio());
      expect(m.askAgent).not.toHaveBeenCalled();
      expect(sent()).toEqual([answer]);
    });
    it('“Parar.” dito em áudio vale como escrito', async () => {
      hears('Parar.');
      const x = db({ session: session('ia') });
      expect(await handleInbound(x.db, 'tk', audio())).toBe('opted_out');
      expect(x.result()).toMatchObject({ optedOut: true, session: { status: 'done' } });
      expect(m.askAgent).not.toHaveBeenCalled();
    });
    it('urgência na legenda não espera a transcrição', async () => {
      hears();
      await handleInbound(db({ session: session('ia') }).db, 'tk', audio('a', { media: undefined, text: 'estou com falta de ar' }));
      expect(sent()).toEqual(['Ligue 192.']);
      expect(gateway).not.toHaveBeenCalled();
    });
    it.each([['não deu para entender', () => hears('')], ['sem crédito', () => refuses(402)], ['sem acesso', () => refuses(403)], ['pedidos demais', () => refuses(429)]])('%s: pede para escrever; na segunda vez, a equipe', async (_name, set) => {
      set();
      const x = db({ session: session('ia') });
      expect(await handleInbound(x.db, 'tk', audio())).toBe('asked_text');
      expect(sent()).toEqual(['Não consegui ouvir o áudio agora. Pode escrever?']);
      expect(x.called('agent_log')).toMatchObject([{ p_data: { action: 'falha', reply: null, error: expect.any(String) } }]);
      set();
      const again = db({ session: session('ia', { ...x.result().session.vars, pediu_texto_em: '2026-12-31T10:00:00.000Z' }) });
      expect(await handleInbound(again.db, 'tk', audio('a', { at: '2026-12-31T12:05:00.000Z' }))).toBe('handoff');
      expect(m.pushToTeam).toHaveBeenCalled();
      expect(m.askAgent).not.toHaveBeenCalled();
    });
    it('áudio que não deu para ouvir junto com foto: a IA vê a foto e sabe do áudio', async () => {
      serve({ a: ogg(10), f: JPG }, [listed('2026-12-31T12:00:11.000Z', 'f')]);
      refuses(402);
      await handleInbound(db({ session: session('ia') }).db, 'tk', audio());
      expect(asked().files).toHaveLength(1);
      expect(asked().lines.at(-1)!.text).toBe('[áudio que não deu para ouvir]\n[mandou uma foto]');
    });
    it('mais de 3 minutos: a equipe assume, sem pagar a transcrição', async () => {
      for (const file of [ogg(181), Buffer.concat([Buffer.from('ID3'), Buffer.alloc(3 * 1024 * 1024)])]) {
        vi.mocked(m.askAgent).mockClear();
        m.zernioFetch.mockClear();
        serve({ a: file });
        hears();
        const x = db({ session: session('ia') });
        await handleInbound(x.db, 'tk', audio());
        expect(gateway).not.toHaveBeenCalled();
        expect(sent()).toEqual(['Chamei a equipe.']);
        expect(x.called('agent_log')[0]).toMatchObject({ p_data: { action: 'falha', usd: 0, error: 'O áudio tem mais de 3 minutos.' } });
      }
    });
    it.each([['serviço fora do ar', () => refuses(500)], ['sem resposta', () => { gateway.mockReset(); gateway.mockRejectedValue(new Error('x')); }], ['sem identidade', () => { hears(); m.oidc.mockRejectedValue(new Error('x')); }]])('%s: a equipe assume, com o motivo no registro', async (_name, set) => {
      set();
      const x = db({ session: session('ia') });
      await handleInbound(x.db, 'tk', audio());
      expect(sent()).toEqual(['Chamei a equipe.']);
      expect(m.askAgent).not.toHaveBeenCalled();
      expect(x.called('agent_log')[0]).toMatchObject({ p_data: { action: 'falha', error: expect.stringContaining('transcrição do áudio') } });
    });
    it('com o agente desligado no meio, não baixa nem transcreve', async () => {
      hears();
      await handleInbound(db({ session: session('ia'), may: 'limit' }).db, 'tk', audio());
      expect(gateway).not.toHaveBeenCalled();
      expect(sent()).toEqual(['Chamei a equipe.']);
    });
    it('sem registro do gasto, a equipe assume', async () => {
      hears('Quanto custa?');
      await handleInbound(db({ session: session('ia'), logFails: true }).db, 'tk', audio());
      expect(m.askAgent).not.toHaveBeenCalled();
      expect(sent()).toEqual(['Chamei a equipe.']);
    });
    it('fluxo sem agente não ouve áudio', async () => {
      hears();
      await handleInbound(db({ flows: [liveFlow] }).db, 'tk', audio());
      expect(gateway).not.toHaveBeenCalled();
    });
  });
});
