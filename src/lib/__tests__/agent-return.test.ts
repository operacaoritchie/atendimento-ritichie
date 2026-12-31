import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ zernioFetch: vi.fn(), pushToTeam: vi.fn(), askAgent: vi.fn(), guard: vi.fn(), robot: vi.fn(), user: vi.fn(), after: vi.fn() }));
vi.mock('@/lib/server/zernio', () => ({ zernioFetch: m.zernioFetch, fetchWithTimeout: vi.fn() }));
vi.mock('@/lib/server/push-team', () => ({ pushToTeam: m.pushToTeam }));
vi.mock('@/lib/server/agent', () => ({ askAgent: m.askAgent, hasAgentKey: () => true }));
vi.mock('@/lib/server/access', () => ({ guardConversation: m.guard }));
vi.mock('@/lib/server/server-leads', () => ({ sessionlessDb: () => ({ rpc: m.robot }) }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: m.user }) }));
vi.mock('next/server', () => ({ after: m.after }));

import { POST } from '@/app/api/conversations/[conversationId]/robot/route';
import type { FlowGraph, FlowNode, FlowNodeData, NodeType } from '@/lib/flows/types';
import { returnToRobot, runDue } from '@/lib/server/flows';

const n = (id: string, type: NodeType, data: FlowNodeData = {}): FlowNode => ({ id, type, data, position: { x: 0, y: 0 } });
const e = (source: string, target: string, sourceHandle?: string) => ({ id: `${source}>${target}`, source, target, sourceHandle });
const flow: FlowGraph = {
  id: 'F', name: 'Agente', version: 3,
  nodes: [n('t', 'trigger', { trigger: 'keyword', keywords: [{ value: 'PALAVRA COMBINADA', match: 'exact' }] }), n('q', 'question', { messages: [{ text: 'O que quer melhorar?' }] }), n('ia', 'agent', { base: 'Papada: R$ 500.', can: {}, amount: 2, unit: 'hours', maxReplies: 5 }), n('eq', 'message', { messages: [{ text: 'Chamei a equipe.' }] }), n('urg', 'message', { messages: [{ text: 'Ligue 192.' }] }), n('fim', 'handoff'), n('ret', 'question', { messages: [{ text: 'Ainda tem interesse?' }], amount: 20, unit: 'hours' }), n('silencio', 'handoff')],
  edges: [e('t', 'q'), e('q', 'ia'), e('ia', 'eq', 'opt:equipe'), e('ia', 'urg', 'opt:urgencia'), e('ia', 'ret', 'timeout'), e('ret', 'ia'), e('ret', 'silencio', 'timeout'), e('eq', 'fim'), e('urg', 'fim')],
};
const other: FlowGraph = { id: 'O', name: 'Outro', version: 1, nodes: [n('t', 'trigger', { trigger: 'keyword', keywords: [{ value: 'oi', match: 'exact' }] })], edges: [] };
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const msg = (min: number, direction: 'incoming' | 'outgoing', message: string, over: object = {}) => ({ id: `${min}`, direction, message, createdAt: ago(min), attachments: [], ...over });
/** 60 min: abertura. 50: ela responde, e o agente passa para a equipe (49). */
const story = [msg(50, 'incoming', 'Meu nariz'), msg(49.5, 'outgoing', 'Chamei a equipe.')];

let last: Record<string, unknown> | null;
let messages: object[];
let begin: Record<string, unknown>;
let may: string;
let due: object[];
let fails: Record<string, { message: string; code?: string }[]>;
const person = (over = {}) => ({ id: 'P', accountId: 'WA', conversationId: 'c', platform: 'whatsapp', username: null, name: 'Ana', phone: null, fields: {}, tagIds: [], lastInboundAt: ago(5), optedOut: false, paused: true, ...over });

beforeEach(() => {
  vi.clearAllMocks();
  process.env.PUSH_WEBHOOK_TOKEN = 'tk';
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => { queueMicrotask(fn); return 0; }) as never);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  fails = {};
  may = 'ok';
  due = [];
  last = {
    id: 'S', status: 'done', nodeId: 'q', startedAt: ago(60), endedAt: ago(49), flow,
    vars: { conversa: JSON.stringify([{ from: 'robot', text: 'O que quer melhorar?' }]), 'agente:ia': JSON.stringify({ replies: 5, notes: { area: 'papada', day: '', time: '' } }), pediu_texto_em: ago(55) },
  };
  messages = [...story, msg(5, 'incoming', 'Papada')];
  begin = { status: 'ok', person: person(), first: false, flows: [flow, other], session: null };
  m.guard.mockResolvedValue(null);
  m.pushToTeam.mockResolvedValue(null);
  m.user.mockResolvedValue({ data: null, error: null });
  m.robot.mockImplementation(async (name: string) => {
    const error = fails[name]?.shift();
    if (error) return { data: null, error };
    return { data: name === 'flow_last_session' ? last : name === 'flow_due' ? due : name === 'flow_begin' ? begin : name === 'agent_may_reply' ? may : name === 'agent_log' ? false : null, error: null };
  });
  m.zernioFetch.mockImplementation(async (path: string, init?: { method?: string }) => Response.json(!init?.method && path.includes('/messages?') ? { messages: [...messages].reverse() } : {}));
  m.askAgent.mockResolvedValue({ reply: { exit: null, texts: ['Papada fica R$ 500.'], buttons: [], notes: { area: 'papada', day: '', time: '' } }, usd: 0.01 });
});

const click = (answer = true) => returnToRobot({ rpc: m.user } as never, { rpc: m.robot } as never, 'tk', { accountId: 'WA', conversationId: 'c' }, answer);
const sent = () => m.zernioFetch.mock.calls.filter(([p, i]) => i?.method === 'POST' && !p.endsWith('/typing')).map(([, i]) => JSON.parse(i.body).message);
const commits = () => m.robot.mock.calls.filter(([name]) => name === 'flow_commit').map(([, a]) => a.p_result);
const lines = () => m.askAgent.mock.calls[0][0].lines as { from: string; text: string }[];
const resumed = () => m.user.mock.calls.filter(([name]) => name === 'flow_robot_resume').length;

describe('devolver ao robô', () => {
  it('duas mensagens paradas entram uma vez só, e o que já foi dito não volta', async () => {
    messages = [...story, msg(6, 'incoming', 'Papada'), msg(5, 'incoming', 'Quanto custa?')];
    await (await click()).answer!();
    expect(m.askAgent).toHaveBeenCalledTimes(1);
    expect(lines().at(-1)).toEqual({ from: 'person', text: 'Papada\nQuanto custa?' });
    expect(JSON.stringify(lines()).match(/Quanto custa/g)).toHaveLength(1);
  });
  it('o agente responde o que ficou parado, lembrando a conversa', async () => {
    const r = await click();
    expect(r.agent).toBe('answering');
    expect(resumed()).toBe(1);
    expect(commits()).toEqual([]);
    await r.answer!();
    expect(sent()).toEqual(['Papada fica R$ 500.']);
    expect(lines()).toEqual([
      { from: 'robot', text: 'O que quer melhorar?' }, { from: 'person', text: 'Meu nariz' }, { from: 'robot', text: 'Chamei a equipe.' },
      { from: 'robot', text: '[a equipe devolveu a conversa para você]' }, { from: 'person', text: 'Papada' },
    ]);
    expect(m.askAgent.mock.calls[0][0].known).toMatchObject({ area: 'papada' });
    expect(commits()).toHaveLength(1);
    expect(commits()[0].session).toMatchObject({ flowId: 'F', version: 3, status: 'waiting', nodeId: 'ia', waiting: 'reply' });
  });
  it('sem nada parado, espera a pessoa, sabendo o que a equipe escreveu', async () => {
    messages = [...story, msg(40, 'incoming', 'E a papada?'), msg(30, 'outgoing', 'Fica R$ 500, Ana.')];
    expect(await click()).toEqual({ agent: 'waiting', pending: false, followUp: true });
    expect(m.askAgent).not.toHaveBeenCalled();
    expect(sent()).toEqual([]);
    const { session } = commits()[0];
    expect(session).toMatchObject({ status: 'waiting', nodeId: 'ia', wakeAt: expect.any(String) });
    expect(session.vars.pediu_texto_em).toBeUndefined();
    expect(JSON.parse(session.vars['agente:ia'])).toEqual({ replies: 0, notes: { area: 'papada', day: '', time: '' } });
    expect(JSON.parse(session.vars.conversa).map((l: { text: string }) => l.text).slice(2)).toEqual(['Chamei a equipe.', 'E a papada?', '[equipe] Fica R$ 500, Ana.', '[a equipe devolveu a conversa para você]']);
  });
  it('a equipe entrou no meio: a fala dela é marcada desde o começo', async () => {
    last = { ...last, status: 'cancelled', nodeId: 'ia', endedAt: ago(40) };
    messages = [msg(41, 'outgoing', 'Oi, sou a Bia.'), msg(5, 'incoming', 'Papada')];
    await (await click()).answer!();
    expect(lines().map((l) => l.text)).toEqual(['O que quer melhorar?', '[equipe] Oi, sou a Bia.', '[a equipe devolveu a conversa para você]', 'Papada']);
  });
  it('várias mensagens paradas têm uma resposta só; urgência continua antes da IA', async () => {
    messages = [...story, msg(6, 'incoming', 'Papada'), msg(5, 'incoming', 'estou com falta de ar')];
    await (await click()).answer!();
    expect(m.askAgent).not.toHaveBeenCalled();
    expect(sent()).toEqual(['Ligue 192.']);
    expect(commits()[0].handoff).toBe(true);
  });
  it('vídeo parado: pede para escrever', async () => {
    messages = [...story, msg(5, 'incoming', '', { attachments: [{ type: 'video', url: '/x' }] })];
    await (await click()).answer!();
    expect(sent()).toEqual(['Não consigo abrir isso por aqui. Pode escrever?']);
  });
  it('mais de 24 horas, ou a mensagem que já levou à equipe: não responde sozinho', async () => {
    last = { ...last, startedAt: ago(3000), endedAt: ago(2000) };
    for (const list of [[msg(1500, 'incoming', 'Papada')], [msg(2001, 'incoming', 'Meu nariz')]]) {
      messages = list;
      expect((await click()).agent).toBe('waiting');
    }
    expect(sent()).toEqual([]);
  });
  describe('follow-up do fluxo', () => {
    // Meio-dia em Brasília: longe da madrugada, que adia o lembrete.
    const NOON = Date.parse('2027-01-05T15:00:00Z');
    const back = (h: number) => new Date(NOON - h * 3_600_000).toISOString();
    const say = (h: number, direction: 'incoming' | 'outgoing', message: string) => msg(0, direction, message, { createdAt: back(h) });
    beforeEach(() => {
      vi.spyOn(Date, 'now').mockReturnValue(NOON);
      last = { ...last, startedAt: back(5), endedAt: back(4) };
      begin = { ...begin, person: person({ lastInboundAt: back(3) }) };
      messages = [say(3, 'incoming', 'E a papada?'), say(1, 'outgoing', 'Fica R$ 500, Ana.')];
    });
    afterEach(() => vi.mocked(Date.now).mockRestore());

    it('a equipe falou por último: sai no prazo do bloco, contado da devolução', async () => {
      expect(await click()).toMatchObject({ agent: 'waiting', followUp: true });
      const { session } = commits()[0];
      expect(session).toMatchObject({ nodeId: 'ia', wakeAt: new Date(NOON + 2 * 3_600_000).toISOString() });
      due = [{ person: person({ paused: false, lastInboundAt: back(3) }), session: { id: 'N', nodeId: session.nodeId, waiting: 'reply', vars: session.vars, flow }, flows: [flow] }];
      await runDue({ rpc: m.robot } as never, 'tk');
      expect(sent()).toEqual(['Ainda tem interesse?']);
      expect(commits()[1].session).toMatchObject({ status: 'waiting', nodeId: 'ret' });
      expect(m.askAgent).not.toHaveBeenCalled();
    });
    it('de madrugada, espera as 8h', async () => {
      const night = Date.parse('2027-01-06T00:30:00Z');
      vi.mocked(Date.now).mockReturnValue(night - 2 * 3_600_000);
      await click();
      expect(commits()[0].session.wakeAt).toBe('2027-01-06T11:00:00.000Z');
    });
    it('o follow-up já tinha saído: não repete o texto, segue o prazo seguinte', async () => {
      last = { ...last, status: 'cancelled', nodeId: 'ret' };
      expect(await click()).toMatchObject({ followUp: true });
      expect(commits()[0].session).toMatchObject({ nodeId: 'ret', wakeAt: new Date(NOON + 20 * 3_600_000).toISOString() });
    });
    it('a equipe não respondeu a última mensagem: não pergunta se ainda tem interesse', async () => {
      messages = [say(4.5, 'incoming', 'Meu nariz'), say(4.2, 'outgoing', 'Chamei a equipe.')];
      expect(await click()).toMatchObject({ agent: 'waiting', followUp: false });
      expect(commits()[0].session.wakeAt).toBeNull();
    });
    it('conversa fora das 24 horas, ou que fecha antes do prazo: não marca follow-up', async () => {
      for (const h of [30, 22.5]) {
        last = { ...last, startedAt: back(40), endedAt: back(35) };
        begin = { ...begin, person: person({ lastInboundAt: back(h) }) };
        messages = [say(h, 'incoming', 'E a papada?'), say(1, 'outgoing', 'Fica R$ 500, Ana.')];
        expect(await click()).toMatchObject({ agent: 'waiting', followUp: false });
        expect(commits().at(-1).session.wakeAt).toBeNull();
      }
    });
    it('bloco sem prazo ou sem saída de prazo: só espera', async () => {
      for (const f of [{ ...flow, edges: flow.edges.filter((x) => x.sourceHandle !== 'timeout') }, { ...flow, nodes: flow.nodes.map((x) => (x.id === 'ia' ? { ...x, data: { ...x.data, amount: undefined } } : x)) }]) {
        last = { ...last, flow: f };
        expect(await click()).toMatchObject({ agent: 'waiting', followUp: false });
      }
    });
  });
  it('pelo assistente, não escreve na hora, e guarda a mensagem parada', async () => {
    expect(await click(false)).toEqual({ agent: 'waiting', pending: true, followUp: false });
    expect(commits()[0].session.wakeAt).toBeNull();
    expect(sent()).toEqual([]);
    expect(JSON.parse(commits()[0].session.vars.conversa).at(-1)).toEqual({ from: 'person', text: 'Papada' });
  });
  it('conversa que não era do agente: só tira a pausa, como antes, sem ler mensagens', async () => {
    for (const x of [null, { ...last, flow: other }]) {
      last = x;
      expect(await click()).toEqual({ agent: 'none' });
    }
    expect(resumed()).toBe(2);
    expect(m.zernioFetch).not.toHaveBeenCalled();
    expect(m.robot.mock.calls.map(([name]) => name)).toEqual(['flow_last_session', 'flow_last_session']);
  });
  it.each([['off'], ['limit']])('agente %s: tira a pausa e não reabre', async (x) => {
    may = x;
    expect(await click()).toEqual({ agent: 'closed' });
    expect([resumed(), commits()]).toEqual([1, [{}]]);
  });
  it('pediu para sair, já está em conversa ou fluxo fora do ar: não reabre', async () => {
    const base = begin;
    for (const over of [{ person: person({ optedOut: true }) }, { session: { id: 'X', nodeId: 'ia', waiting: 'reply', vars: {}, flow } }, { flows: [other] }]) {
      begin = { ...base, ...over };
      expect(await click()).toEqual({ agent: 'none' });
    }
    expect(commits()).toEqual([{}, {}, {}]);
    expect(sent()).toEqual([]);
  });
  it('robô ocupado ou Zernio fora do ar: nada muda, e a pausa continua', async () => {
    begin = { status: 'busy' };
    expect(await click()).toEqual({ agent: 'busy' });
    m.zernioFetch.mockImplementation(async () => new Response('', { status: 503 }));
    await expect(click()).rejects.toThrow('503');
    expect([resumed(), commits()]).toEqual([0, []]);
  });
  it('a pausa não saiu: solta a pessoa sem reabrir', async () => {
    m.user.mockResolvedValue({ data: null, error: { message: 'x' } });
    await expect(click()).rejects.toThrow('flow_robot_resume');
    expect(commits()).toEqual([{}]);
  });
  it('banco demorou para gravar: repete a gravação, sem responder de novo; outro erro não repete', async () => {
    fails.flow_commit = [{ message: 'timeout', code: '57014' }];
    await (await click()).answer!();
    expect(commits()).toHaveLength(2);
    expect(sent()).toHaveLength(1);
    fails.flow_commit = [{ message: 'x', code: '42501' }];
    await expect((await click()).answer!()).rejects.toThrow('flow_commit');
    expect(commits()).toHaveLength(3);
  });
});

describe('rota do botão', () => {
  const post = (body: object = { accountId: 'WA' }) => POST(new Request('https://crm.test/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), { params: Promise.resolve({ conversationId: 'c' }) });
  it('devolve a tela na hora, e a resposta sai depois', async () => {
    const res = await post();
    expect(await res.json()).toEqual({ agent: 'answering', followUp: false });
    expect(sent()).toEqual([]);
    await m.after.mock.calls[0][0]();
    expect(sent()).toEqual(['Papada fica R$ 500.']);
  });
  it('confere o acesso, a conta, o robô ocupado e a falha', async () => {
    m.guard.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect((await post()).status).toBe(403);
    expect((await post({})).status).toBe(400);
    expect(m.robot).not.toHaveBeenCalled();
    begin = { status: 'busy' };
    expect((await post()).status).toBe(409);
    m.zernioFetch.mockImplementation(async () => new Response('', { status: 503 }));
    expect((await post()).status).toBe(502);
  });
});
