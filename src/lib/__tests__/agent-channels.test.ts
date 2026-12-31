import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ zernioFetch: vi.fn(), pushToTeam: vi.fn(), askAgent: vi.fn() }));
vi.mock('@/lib/server/zernio', () => ({ zernioFetch: m.zernioFetch, fetchWithTimeout: vi.fn() }));
vi.mock('@/lib/server/push-team', () => ({ pushToTeam: m.pushToTeam }));
vi.mock('@/lib/server/agent', () => ({ askAgent: m.askAgent, hasAgentKey: () => true }));

import { agentHere, doorsOf, onlyExactWord } from '@/lib/flows/agent-at';
import { CAME, COMMENTED, withoutCode } from '@/lib/flows/bridge';
import { simArrive, simSay, startSim } from '@/lib/flows/simulate';
import { buildTemplate, TEMPLATES, type TemplateId } from '@/lib/flows/templates';
import type { FlowGraph, FlowInbound, FlowNode, FlowNodeData, FlowPlatform, NodeType } from '@/lib/flows/types';
import { validateFlow } from '@/lib/flows/validate';
import { handleInbound, returnToRobot, runDue } from '@/lib/server/flows';

const n = (id: string, type: NodeType, data: FlowNodeData = {}): FlowNode => ({ id, type, data, position: { x: 0, y: 0 } });
const e = (source: string, target: string, sourceHandle?: string) => ({ id: `${source}>${target}:${sourceHandle ?? ''}`, source, target, sourceHandle });
const agent = { base: 'Preço: R$ 500.', can: { answers: true, notes: true }, amount: 2, unit: 'hours' as const };
const bridge = { text: 'Toque no botão', buttonText: 'Abrir o WhatsApp', waNumber: '(11) 90000-0000', waText: 'Vim pelo Instagram.', amount: 2, unit: 'hours' as const };
const word: FlowNodeData = { trigger: 'keyword', accountId: 'IG', keywords: [{ value: 'modelo', match: 'contains' }] };
const tail = [n('eq', 'message', { messages: [{ text: 'Chamei a equipe.' }] }), n('urg', 'message', { messages: [{ text: 'Ligue 192.' }] }), n('fim', 'handoff')];
const out = [e('ia', 'eq', 'opt:equipe'), e('ia', 'eq', 'opt:proxima'), e('ia', 'urg', 'opt:urgencia'), e('eq', 'fim'), e('urg', 'fim')];
/** Modelo 1: a IA conversa no Instagram, e o WhatsApp só confirma. */
const onInstagram = (start: FlowNodeData = word): FlowGraph => ({
  id: 'F1', name: 'IA no Instagram', version: 1,
  nodes: [n('t', 'trigger', start), n('ia', 'agent', agent), n('w', 'whatsapp', bridge), n('conf', 'question', { messages: [{ text: 'Está certo?' }] }), ...tail],
  edges: [e('t', 'ia'), e('ia', 'w', 'opt:reservar'), e('w', 'conf'), e('conf', 'fim'), ...out],
});
/** Modelo 2: botão no Instagram, e a IA faz a triagem no WhatsApp. */
const onArrival = (start: FlowNodeData = word): FlowGraph => ({
  id: 'F2', name: 'IA no WhatsApp', version: 1,
  nodes: [n('t', 'trigger', start), n('w', 'whatsapp', bridge), n('ia', 'agent', agent), n('nao', 'message', { messages: [{ text: 'Ainda quer a vaga?' }] }), ...tail],
  edges: [e('t', 'w'), e('w', 'ia'), e('w', 'nao', 'timeout'), e('ia', 'eq', 'opt:reservar'), ...out],
});
const byWord: FlowGraph = {
  id: 'F3', name: 'Pela palavra', version: 1,
  nodes: [n('t', 'trigger', { trigger: 'keyword', keywords: [{ value: 'PALAVRA COMBINADA', match: 'exact' }] }), n('ia', 'agent', agent), ...tail],
  edges: [e('t', 'ia'), e('ia', 'eq', 'opt:reservar'), ...out],
};
const old: FlowGraph = { id: 'V', name: 'De sempre', version: 1, nodes: [n('t', 'trigger', { trigger: 'any' }), n('oi', 'message', { messages: [{ text: 'Fluxo de sempre' }] })], edges: [e('t', 'oi')] };

const event = (text: string, platform: FlowPlatform, over: Partial<FlowInbound> = {}): FlowInbound => ({
  kind: 'message', eventId: 'ev', accountId: platform === 'instagram' ? 'IG' : 'WA', platform, conversationId: 'c', text, payload: null, username: null, name: 'Ana', phone: null, at: new Date().toISOString(), ...over,
}) as FlowInbound;
const person = (platform: FlowPlatform, over = {}) => ({ id: 'P', accountId: platform === 'instagram' ? 'IG' : 'WA', conversationId: 'c', platform, username: null, name: 'Ana', phone: null, fields: {}, tagIds: [], lastInboundAt: new Date().toISOString(), optedOut: false, paused: false, ...over });

/** Banco de mentira, com as portas abertas em `open`. */
function db(platform: FlowPlatform, o: { open?: string[]; flows?: FlowGraph[]; person?: object; session?: object | null; claim?: object; last?: object } = {}) {
  const open = o.open ?? [];
  const begin = { status: 'ok', first: false, person: person(platform, o.person), flows: o.flows ?? [], session: o.session ?? null };
  const rpc = vi.fn(async (name: string, args: Record<string, unknown> = {}) => {
    const data = name === 'flow_begin' ? begin : name === 'flow_due' ? [begin] : name === 'flow_last_session' ? o.last : name === 'flow_bridge_claim' ? o.claim : name === 'flow_bridge_open' ? true : name === 'agent_log' ? false
      : name === 'agent_may_reply' ? ((args.p_where as string[]).every((d) => d === 'whatsapp' || open.includes(d)) ? 'ok' : 'channel') : null;
    return { data: data ?? null, error: null };
  });
  const called = (name: string) => rpc.mock.calls.filter(([x]) => x === name).map(([, a]) => a as Record<string, unknown>);
  return { db: { rpc } as never, called, result: () => called('flow_commit')[0].p_result as { handoff?: boolean; session: { nodeId?: string; vars: Record<string, string> } } };
}
const posts = () => m.zernioFetch.mock.calls.filter(([, i]) => i?.method === 'POST');
const sent = () => posts().filter(([p]) => !p.endsWith('/typing')).map(([, i]) => JSON.parse(i.body).message as string);
const asked = (i = 0) => m.askAgent.mock.calls[i][0] as { lines: { from: string; text: string }[]; known: { area: string; day: string; time: string } };
const reply = (texts: string[], exit: string | null = null) => ({ reply: { exit, texts, buttons: [], notes: { area: '', day: '', time: '' } }, usd: 0.01 });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => { queueMicrotask(fn); return 0; }) as never);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  m.zernioFetch.mockImplementation(async () => Response.json({}));
  m.pushToTeam.mockResolvedValue(null);
  m.askAgent.mockResolvedValue(reply(['Fica R$ 500.', 'Quer marcar?']));
});

describe('onde o agente conversa', () => {
  it('a posição no desenho decide a porta', () => {
    expect(doorsOf(onInstagram(), 'instagram')).toEqual(['instagram']);
    expect(doorsOf(onArrival(), 'instagram')).toEqual(['arrival']);
    expect(doorsOf(byWord, 'whatsapp')).toEqual(['whatsapp']);
    expect(agentHere(onInstagram(), 'instagram')?.id).toBe('ia');
    expect(agentHere(onInstagram(), 'whatsapp')).toBeUndefined();
    expect(agentHere(onArrival(), 'instagram')).toBeUndefined();
    expect(agentHere(onArrival(), 'whatsapp')?.id).toBe('ia');
  });
  it('agente dos dois lados precisa das duas portas; “Não chegou” continua no Instagram', () => {
    const both = onArrival();
    both.nodes.push(n('ia2', 'agent', agent));
    both.edges.push(e('w', 'ia2', 'timeout'));
    expect(doorsOf(both, 'instagram')).toEqual(['instagram', 'arrival']);
    expect(agentHere(both, 'instagram')?.id).toBe('ia2');
  });
  it('só palavra exata conta como fechada', () => {
    expect(onlyExactWord(byWord.nodes)).toBe(true);
    for (const t of [word, { trigger: 'comment' as const, keywords: [{ value: 'eu', match: 'exact' as const }] }, { trigger: 'any' as const }]) expect(onlyExactWord([n('t', 'trigger', t)])).toBe(false);
  });
  it('o agente lê o texto pronto sem o código', () => {
    expect(withoutCode('Vim pelo Instagram.\n\nCódigo: 7K2M-9QXD')).toBe('Vim pelo Instagram.');
    expect(withoutCode('ligo no 9888-7777')).toBe('ligo no 9888-7777');
  });
});

describe('chaves desligadas: nada muda', () => {
  it.each([['modelo 1', onInstagram()], ['modelo 2', onArrival()]])('%s publicado: o fluxo de sempre atende, e a IA não é chamada', async (_n, f) => {
    expect(await handleInbound(db('instagram', { flows: [f, old] }).db, 'tk', event('quero ser modelo', 'instagram'))).toBe('started');
    expect(sent()).toEqual(['Fluxo de sempre']);
    expect(m.askAgent).not.toHaveBeenCalled();
  });
  it('a palavra-chave do WhatsApp continua atendendo ao lado deles', async () => {
    await handleInbound(db('whatsapp', { flows: [onInstagram(), onArrival(), byWord, old] }).db, 'tk', event('palavra combinada', 'whatsapp'));
    expect(sent()).toEqual(['Fica R$ 500.', 'Quer marcar?']);
  });
  it('desligaram depois do toque no botão: quem chega vai para a equipe', async () => {
    const x = db('whatsapp', { claim: { status: 'ok', nodeId: 'w', flow: onArrival(), fields: {}, tagIds: [] } });
    await handleInbound(x.db, 'tk', event('Vim pelo Instagram.\n\nCódigo: 7K2M-9QXD', 'whatsapp'));
    expect(sent()).toEqual(['Chamei a equipe.']);
    expect(x.result().handoff).toBe(true);
    expect(m.askAgent).not.toHaveBeenCalled();
  });
});

describe('modelo 1: a IA no Instagram', () => {
  const o = { open: ['instagram'], flows: [onInstagram(), old] };
  it('responde no Direct, sem “digitando”, e registra', async () => {
    const x = db('instagram', o);
    expect(await handleInbound(x.db, 'tk', event('quero ser modelo', 'instagram'))).toBe('started');
    expect(posts().map(([p]) => p).some((p) => p.endsWith('/typing'))).toBe(false);
    expect(sent()).toEqual(['Fica R$ 500.', 'Quer marcar?']);
    expect(x.called('agent_log')).toHaveLength(1);
  });
  it('quer reservar: manda o botão do WhatsApp', async () => {
    const said = reply(['Combinado!'], 'reservar');
    m.askAgent.mockResolvedValue({ ...said, reply: { ...said.reply, notes: { area: 'papada', day: 'sábado', time: '10h' } } });
    const x = db('instagram', { ...o, session: { id: 'S', nodeId: 'ia', waiting: 'reply', vars: {}, flow: onInstagram() } });
    await handleInbound(x.db, 'tk', event('Sábado às 10h', 'instagram'));
    expect(JSON.stringify(posts())).toContain('Toque no botão');
    expect(x.result().session.nodeId).toBe('w');
  });
  it('urgência não passa pela IA', async () => {
    await handleInbound(db('instagram', { ...o, session: { id: 'S', nodeId: 'ia', waiting: 'reply', vars: {}, flow: onInstagram() } }).db, 'tk', event('estou com falta de ar', 'instagram'));
    expect(sent()).toEqual(['Ligue 192.']);
    expect(m.askAgent).not.toHaveBeenCalled();
  });
  it('com a equipe atendendo, a palavra não passa por cima dela', async () => {
    const x = db('instagram', { ...o, person: { paused: true } });
    expect(await handleInbound(x.db, 'tk', event('quero ser modelo', 'instagram'))).toBe('paused');
    expect(x.called('agent_test_restart')).toEqual([]);
    expect(sent()).toEqual([]);
  });
  it('no meio da conversa, a palavra é só parte da resposta: não recomeça', async () => {
    const x = db('instagram', { ...o, session: { id: 'S', nodeId: 'ia', waiting: 'reply', vars: {}, flow: onInstagram() } });
    expect(await handleInbound(x.db, 'tk', event('já fui modelo antes', 'instagram'))).toBe('resumed');
  });
  it('quem só comentou recebe uma mensagem só, com tudo', async () => {
    const f = onInstagram({ trigger: 'comment', accountId: 'IG', keywords: [] });
    const x = db('instagram', { open: ['instagram'], flows: [f], person: { lastInboundAt: null } });
    await handleInbound(x.db, 'tk', event('quanto custa?', 'instagram', { kind: 'comment', commentId: 'k', postId: 'p' }));
    expect(posts()).toHaveLength(1);
    expect(JSON.stringify(posts()[0])).toContain('Fica R$ 500.\\\\n\\\\nQuer marcar?');
    expect(asked().lines).toEqual([{ from: 'person', text: `${COMMENTED} quanto custa?` }]);
  });
  it('comentar em outro post no meio da conversa não a recomeça', async () => {
    const f = onInstagram({ trigger: 'comment', accountId: 'IG', keywords: [] });
    const x = db('instagram', { open: ['instagram'], flows: [f], session: { id: 'S', nodeId: 'ia', waiting: 'reply', vars: {}, flow: f } });
    expect(await handleInbound(x.db, 'tk', event('lindo!', 'instagram', { kind: 'comment', commentId: 'k', postId: 'p' }))).toBe('still_waiting');
    expect(m.askAgent).not.toHaveBeenCalled();
  });
  it('“Devolver ao robô” reabre no canal certo', async () => {
    const f = onInstagram();
    const at = new Date(Date.now() - 60_000).toISOString();
    m.zernioFetch.mockImplementation(async () => Response.json({ messages: [{ id: '1', direction: 'incoming', message: 'E aí?', createdAt: at, attachments: [] }] }));
    const x = db('instagram', { open: ['instagram'], flows: [f], person: { paused: true }, last: { id: 'S', status: 'done', nodeId: 'eq', platform: 'instagram', vars: {}, startedAt: at, endedAt: at, flow: f } });
    await returnToRobot({ rpc: vi.fn(async () => ({ data: null, error: null })) } as never, x.db, 'tk', { accountId: 'IG', conversationId: 'c' }, true);
    expect(x.called('agent_may_reply')[0].p_where).toEqual(['instagram']);
    expect(x.called('flow_begin')[0]).toMatchObject({ p_event: { platform: 'instagram' } });
  });
});

describe('modelo 2: botão no Instagram, IA no WhatsApp', () => {
  const o = { open: ['arrival'], flows: [onArrival(), old] };
  const claim = { status: 'ok', nodeId: 'w', flow: onArrival(), fields: { quer_melhorar: 'papada', dia_preferido: 'sábado', horario_preferido: '' }, tagIds: [] };
  it('no Instagram só sai o botão, sem IA', async () => {
    await handleInbound(db('instagram', o).db, 'tk', event('quero ser modelo', 'instagram'));
    expect(posts()).toHaveLength(1);
    expect(JSON.stringify(posts())).toContain('Toque no botão');
    expect(m.askAgent).not.toHaveBeenCalled();
  });
  it('na chegada, a IA sabe de onde ela veio e o que já escolheu, e não vê o código', async () => {
    await handleInbound(db('whatsapp', { ...o, claim }).db, 'tk', event('Vim pelo Instagram.\n\nCódigo: 7K2M-9QXD', 'whatsapp'));
    expect(asked().lines).toEqual([{ from: 'robot', text: CAME }, { from: 'person', text: 'Vim pelo Instagram.' }]);
    expect(asked().known).toEqual({ area: 'papada', day: 'sábado', time: '' });
    expect(sent()).toEqual(['Fica R$ 500.', 'Quer marcar?']);
  });
  it('quem começa pela palavra não herda anotação antiga', async () => {
    await handleInbound(db('whatsapp', { flows: [byWord], person: { fields: claim.fields } }).db, 'tk', event('palavra combinada', 'whatsapp'));
    expect(asked().known).toEqual({ area: '', day: '', time: '' });
  });
  it('não chegou: o lembrete pronto sai mesmo com a chave desligada depois', async () => {
    await runDue(db('instagram', { flows: [onArrival()], session: { id: 'S', nodeId: 'w', waiting: 'time', vars: {}, flow: onArrival() } }).db, 'tk');
    expect(sent()).toEqual(['Ainda quer a vaga?']);
  });
  it('o botão Testar faz o mesmo caminho', async () => {
    const ask = vi.fn(async () => reply(['Vi que quer papada.']));
    const f = onArrival();
    const names = { stage: () => undefined, flow: () => undefined, agent: ask } as never;
    let s = await simSay(f, startSim('instagram', 'IG'), { text: 'modelo' }, names);
    s = await simArrive(f, s, true, names);
    expect(s.lines.at(-1)).toMatchObject({ from: 'robot', on: 'whatsapp', message: { text: 'Vi que quer papada.' } });
    expect((ask.mock.calls as unknown[][])[0][1]).toEqual([{ from: 'robot', text: CAME }, { from: 'person', text: 'Vim pelo Instagram.' }]);
  });
});

describe('publicar e criar', () => {
  const known = { stageIds: new Set<string>(), tagIds: new Set<string>(), liveFlows: [], accounts: [{ id: 'IG', platform: 'instagram' as const }, { id: 'WA', platform: 'whatsapp' as const }] };
  const issues = (f: Pick<FlowGraph, 'nodes' | 'edges'>, level: string) => validateFlow(f.nodes, f.edges, known).filter((i) => i.level === level).map((i) => i.message).join('\n');
  it('no Instagram aceita qualquer começo, dizendo quem será atendido e qual chave ligar', () => {
    expect(issues(onInstagram(), 'error')).toBe('');
    expect(issues(onInstagram(), 'warning')).toMatch(/no Instagram com todos[^]*“Instagram” ligado/);
    expect(issues(onArrival(), 'error')).toBe('');
    expect(issues(onArrival(), 'warning')).toMatch(/no WhatsApp com todos que chegarem[^]*“Botão do Instagram” ligado/);
  });
  it('no WhatsApp, ou sem conta escolhida, continua só palavra exata', () => {
    for (const accountId of ['WA', undefined]) expect(issues(onInstagram({ ...word, accountId }), 'error')).toContain('palavra-chave exata');
  });
  it.each<TemplateId>(['agentOnInstagram', 'agentOnWhatsapp'])('%s: só falta a base e o número', (template) => {
    expect(TEMPLATES.find((t) => t.id === template)?.platform).toBe('instagram');
    const f = buildTemplate({ template, platform: 'instagram', accountId: 'IG', trigger: 'keyword', word: 'modelo', link: '', lead: null });
    const errors = issues(f, 'error').split('\n');
    expect(errors).toHaveLength(2);
    expect(errors.join()).toMatch(/base aprovada/);
    expect(errors.join()).toMatch(/número do WhatsApp/);
    for (const x of f.nodes) { if (x.type === 'agent') x.data.base = 'x'; if (x.type === 'whatsapp') x.data.waNumber = '(11) 90000-0000'; }
    expect(issues(f, 'error')).toBe('');
    expect(doorsOf(f as FlowGraph, 'instagram')).toEqual([template === 'agentOnInstagram' ? 'instagram' : 'arrival']);
    const spots = f.nodes.map((x) => `${x.position.x},${x.position.y}`);
    expect(new Set(spots).size).toBe(spots.length);
  });
});
