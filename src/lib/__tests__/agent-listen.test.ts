import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ zernioFetch: vi.fn(), pushToTeam: vi.fn(), askAgent: vi.fn() }));
vi.mock('@/lib/server/zernio', () => ({ zernioFetch: m.zernioFetch, fetchWithTimeout: vi.fn() }));
vi.mock('@/lib/server/push-team', () => ({ pushToTeam: m.pushToTeam }));
vi.mock('@/lib/server/agent', () => ({ askAgent: m.askAgent, hasAgentKey: () => true }));

import { systemPrompt, turnPrompt } from '@/lib/agent/prompt';
import { NO_NOTES } from '@/lib/agent/types';
import type { FlowGraph, FlowInbound, FlowNode, FlowNodeData, NodeType } from '@/lib/flows/types';
import { handleInbound } from '@/lib/server/flows';

const n = (id: string, type: NodeType, data: FlowNodeData = {}): FlowNode => ({ id, type, data, position: { x: 0, y: 0 } });
const e = (source: string, target: string, sourceHandle?: string) => ({ id: `${source}>${target}`, source, target, sourceHandle });
const flow: FlowGraph = {
  id: 'F', name: 'Agente', version: 1,
  nodes: [
    n('t', 'trigger', { trigger: 'keyword', keywords: [{ value: 'PALAVRA COMBINADA', match: 'exact' }] }), n('q', 'question', { messages: [{ text: 'O que quer melhorar?' }] }),
    n('ia', 'agent', { base: 'Preço: R$ 500.', can: {} }), n('urg', 'message', { messages: [{ text: 'Ligue 192.' }] }), n('eq', 'message', { messages: [{ text: 'Chamei a equipe.' }] }), n('fim', 'handoff'),
  ],
  edges: [e('t', 'q'), e('q', 'ia'), e('ia', 'urg', 'opt:urgencia'), e('ia', 'eq', 'opt:equipe'), e('eq', 'fim'), e('urg', 'fim')],
};
const plainFlow: FlowGraph = { id: 'O', name: 'Comum', version: 1, nodes: [n('t', 'trigger', { trigger: 'keyword', keywords: [{ value: 'oi', match: 'exact' }] }), n('p', 'question', { messages: [{ text: 'Seu nome?' }] }), n('ok', 'message', { messages: [{ text: 'Anotado.' }] })], edges: [e('t', 'p'), e('p', 'ok')] };

/** O relógio só anda quando alguém espera. */
const START = Date.parse('2026-12-31T15:00:00.000Z');
let now = START;
/** O que a pessoa escreveu: segundo e texto. Só aparece na lista depois da hora. */
let wrote: { s: number; text: string; files?: object[] }[];
let listFails = false;
let out: { s: number; text: string }[];
let state: { busyUntil: number; session: Record<string, unknown> | null; optedOut: boolean; paused: boolean; seen: Set<string> };
const rows: { action: string; usd: number }[] = [];
const commits: { session?: { status: string; vars: Record<string, string> } }[] = [];

const db = {
  rpc: async (name: string, args: Record<string, never>) => {
    const ok = (data: unknown) => ({ data, error: null });
    if (name === 'flow_begin') {
      if (state.busyUntil > now) return ok({ status: 'busy' });
      state.busyUntil = now + 90_000;
      return ok({
        status: 'ok', first: false, flows: [flow, plainFlow], session: state.session && structuredClone(state.session),
        person: { id: 'P', accountId: 'WA', conversationId: 'c', platform: 'whatsapp', username: null, name: 'Ana', phone: null, fields: {}, tagIds: [], lastInboundAt: new Date(now).toISOString(), optedOut: state.optedOut, paused: state.paused },
      });
    }
    if (name === 'flow_commit') {
      const r = args.p_result as { optedOut?: boolean; handoff?: boolean; session?: { status: string; nodeId: string; waiting: string; vars: Record<string, string>; flowId?: string } };
      commits.push(r as never);
      state.busyUntil = 0;
      if (r.optedOut) state.optedOut = true;
      if (r.handoff) state.paused = true;
      if (r.session) state.session = r.session.status === 'waiting' ? { id: 'S', nodeId: r.session.nodeId, waiting: r.session.waiting, vars: r.session.vars, flow: r.session.flowId === 'O' ? plainFlow : flow } : null;
      return ok(null);
    }
    if (name === 'agent_may_reply') return ok('ok');
    if (name === 'agent_log') { rows.push(args.p_data); return ok(false); }
    return ok(null);
  },
} as never;

const at = (s: number) => new Date(START + s * 1000).toISOString();
const inbound = (s: number, text: string, over: Partial<FlowInbound> = {}): FlowInbound => ({ kind: 'message', eventId: `${s}${text}`, accountId: 'WA', platform: 'whatsapp', conversationId: 'c', text, payload: null, username: null, name: 'Ana', phone: null, at: at(s), ...over }) as FlowInbound;
const arrives = (s: number, text: string, over?: Partial<FlowInbound>) => { now = Math.max(now, START + s * 1000); return handleInbound(db, 'tk', inbound(s, text, over)); };
const lines = (call = 0) => (m.askAgent.mock.calls[call][0] as { lines: { from: string; text: string }[] }).lines;
const said = (call = 0) => lines(call).filter((l) => l.from === 'person').map((l) => l.text);
const texts = () => out.map((o) => o.text);
const lists = () => m.zernioFetch.mock.calls.filter(([p, i]) => !i?.method && p.includes('/messages?')).length;
const answer = (...t: string[]) => ({ reply: { exit: null, texts: t, buttons: [], notes: { area: '', day: '', time: '' } }, usd: 0.01 });
const thinks = (seconds: number, ...t: string[]) => async () => { now += seconds * 1000; return answer(...t); };

beforeEach(() => {
  vi.clearAllMocks();
  now = START;
  wrote = []; out = []; rows.length = 0; commits.length = 0; listFails = false;
  state = { busyUntil: 0, session: { id: 'S', nodeId: 'ia', waiting: 'reply', vars: { lidas: JSON.stringify({ from: START / 1000 - 60, keys: [] }) }, flow }, optedOut: false, paused: false, seen: new Set() };
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms = 0) => { queueMicrotask(() => { now += ms; fn(); }); return 0; }) as never);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  m.pushToTeam.mockResolvedValue(null);
  m.askAgent.mockImplementation(thinks(5, 'O preenchimento é R$ 500.', 'Quer marcar?'));
  m.zernioFetch.mockImplementation(async (path: string, init?: { method?: string; body: string }) => {
    if (init?.method === 'POST') {
      if (!path.endsWith('/typing')) out.push({ s: (now - START) / 1000, text: JSON.parse(init.body).message });
      return Response.json({});
    }
    if (listFails) return new Response('', { status: 500 });
    const messages = [
      ...wrote.filter((w) => START + w.s * 1000 <= now).map((w) => ({ direction: 'incoming', message: w.text, createdAt: at(w.s), attachments: w.files ?? [] })),
      ...out.map((o) => ({ direction: 'outgoing', message: o.text, createdAt: at(o.s), attachments: [] })),
    ].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)).reverse();
    return Response.json({ messages });
  });
});

describe('várias mensagens seguidas, uma resposta', () => {
  it('avisos fora de ordem: responde uma vez, na ordem em que a pessoa escreveu', async () => {
    wrote = [{ s: 1, text: 'Valores?' }, { s: 5, text: 'Tem valores mínimo?' }];
    expect(await arrives(5, 'Tem valores mínimo?')).toBe('resumed');
    expect(await arrives(1, 'Valores?')).toBe('still_waiting');
    expect(said()).toEqual(['Valores?\nTem valores mínimo?']);
    expect(m.askAgent).toHaveBeenCalledTimes(1);
    expect(texts()).toEqual(['O preenchimento é R$ 500.', 'Quer marcar?']);
  });
  it('uma mensagem só: espera 6 segundos, com uma consulta antes e uma depois da IA', async () => {
    wrote = [{ s: 0, text: 'Quanto custa?' }];
    await arrives(0, 'Quanto custa?');
    expect(out[0].s).toBeGreaterThanOrEqual(11);
    expect(out[0].s).toBeLessThan(13);
    expect(lists()).toBe(2);
  });
  it('o aviso que chega atrasado ainda espera os 6 segundos', async () => {
    wrote = [{ s: 0, text: 'Oi' }, { s: 12, text: 'quanto custa?' }];
    now = START + 8000;
    await handleInbound(db, 'tk', inbound(0, 'Oi'));
    expect(said()).toEqual(['Oi\nquanto custa?']);
  });
  it('quem não para de escrever recebe resposta depois de 20 segundos', async () => {
    wrote = Array.from({ length: 15 }, (_, i) => ({ s: i * 4, text: `parte ${i}` }));
    m.askAgent.mockImplementationOnce(async () => { expect((now - START) / 1000).toBe(20); return answer('Entendi.'); });
    await arrives(0, 'parte 0');
    expect(said()[0]).toContain('parte 5');
    expect(said()[0]).not.toContain('parte 6');
  });
  it('escreveu enquanto a IA pensava: a resposta velha não sai, e o custo dela conta', async () => {
    wrote = [{ s: 0, text: 'Quanto custa?' }, { s: 8, text: 'e o Botox?' }];
    m.askAgent.mockImplementationOnce(thinks(5, 'Velha.')).mockImplementationOnce(thinks(5, 'Os dois.'));
    await arrives(0, 'Quanto custa?');
    expect(texts()).toEqual(['Os dois.']);
    expect(said(1)).toEqual(['Quanto custa?', 'e o Botox?']);
    expect(rows).toMatchObject([{ action: 'juntou', usd: 0.01 }, { action: 'responder', usd: 0.01 }]);
    expect(await arrives(8, 'e o Botox?')).toBe('still_waiting');
  });
  it('escreveu com a resposta já saindo: responde depois só o que faltou, sabendo o que já disse', async () => {
    wrote = [{ s: 0, text: 'Quanto custa?' }, { s: 12, text: 'Onde fica?' }];
    m.askAgent.mockImplementationOnce(thinks(5, 'R$ 500.', 'Quer marcar?')).mockImplementationOnce(thinks(5, 'Em BH.'));
    await arrives(0, 'Quanto custa?');
    expect(await arrives(12, 'Onde fica?')).toBe('resumed');
    expect(texts()).toEqual(['R$ 500.', 'Quer marcar?', 'Em BH.']);
    expect(lines(1)).toEqual([{ from: 'person', text: 'Quanto custa?' }, { from: 'robot', text: 'R$ 500.' }, { from: 'robot', text: 'Quer marcar?' }, { from: 'person', text: 'Onde fica?' }]);
  });
  it('os dois avisos ao mesmo tempo: o segundo espera a vez e não responde de novo', async () => {
    wrote = [{ s: 0, text: 'Valores?' }, { s: 0, text: 'Tem mínimo?' }];
    expect(await Promise.all([handleInbound(db, 'tk', inbound(0, 'Tem mínimo?')), handleInbound(db, 'tk', inbound(0, 'Valores?'))])).toEqual(['resumed', 'still_waiting']);
    expect(m.askAgent).toHaveBeenCalledTimes(1);
    expect(said()).toEqual(['Valores?\nTem mínimo?']);
  });
  it('a IA demorou demais para refazer: a resposta sai, e a outra mensagem é respondida depois', async () => {
    wrote = [{ s: 0, text: 'Quanto custa?' }, { s: 10, text: 'Onde fica?' }];
    m.askAgent.mockImplementationOnce(thinks(30, 'R$ 500.'));
    await arrives(0, 'Quanto custa?');
    expect(texts()).toEqual(['R$ 500.']);
    expect(await arrives(10, 'Onde fica?')).toBe('resumed');
    expect(said(1)).toEqual(['Quanto custa?', 'Onde fica?']);
  });
  it('sem conseguir ler a lista, cada mensagem é respondida: nenhuma se perde', async () => {
    listFails = true;
    expect(await arrives(5, 'Tem mínimo?')).toBe('resumed');
    expect(await arrives(1, 'Valores?')).toBe('resumed');
    expect(m.askAgent).toHaveBeenCalledTimes(2);
  });
  it('a IA sabe quanto tempo tem', async () => {
    await arrives(0, 'Oi');
    expect((m.askAgent.mock.calls[0][0] as { ms: number }).ms).toBe(62_000);
  });
});

describe('o que não espera', () => {
  it.each([['Estou com falta de ar', 'Ligue 192.'], ['Quero falar com uma atendente', 'Chamei a equipe.']])('“%s” é atendido na hora', async (text, reply) => {
    wrote = [{ s: 0, text }];
    await arrives(0, text);
    expect(out).toEqual([{ s: 0, text: reply }]);
    expect(lists()).toBe(0);
    expect(m.askAgent).not.toHaveBeenCalled();
  });
  it('PARAR logo depois de uma pergunta: a pergunta não é respondida', async () => {
    wrote = [{ s: 0, text: 'Quanto custa?' }, { s: 3, text: 'Parar.' }];
    expect(await arrives(0, 'Quanto custa?')).toBe('opted_out');
    expect(m.askAgent).not.toHaveBeenCalled();
    expect(out).toHaveLength(1);
    expect(state).toMatchObject({ optedOut: true, session: null });
  });
  it('PARAR enquanto a IA pensava: a resposta não sai', async () => {
    wrote = [{ s: 0, text: 'Quanto custa?' }, { s: 8, text: 'PARAR' }];
    expect(await arrives(0, 'Quanto custa?')).toBe('opted_out');
    expect(texts()).not.toContain('O preenchimento é R$ 500.');
    expect(texts()).not.toContain('Chamei a equipe.');
    expect(out).toHaveLength(1);
    expect(commits).toHaveLength(1);
    expect(state.optedOut).toBe(true);
    expect(rows).toMatchObject([{ action: 'juntou', usd: 0.01 }]);
    await arrives(8, 'PARAR');
    expect(out).toHaveLength(1);
  });
  it.each([['no meio da espera', 3, 0], ['enquanto a IA pensava', 8, 1]])('urgência %s não passa pela IA', async (_name, s, calls) => {
    wrote = [{ s: 0, text: 'Oi' }, { s, text: 'estou com falta de ar' }];
    await arrives(0, 'Oi');
    expect(texts()).toEqual(['Ligue 192.']);
    expect(m.askAgent).toHaveBeenCalledTimes(calls);
  });
});

describe('o que não volta como pergunta', () => {
  it('a mensagem de antes da palavra, e a própria palavra', async () => {
    state.session = null;
    wrote = [{ s: 0, text: 'bom dia' }, { s: 3, text: 'PALAVRA COMBINADA' }, { s: 10, text: 'Papada' }];
    expect(await arrives(3, 'PALAVRA COMBINADA')).toBe('started');
    expect(out).toEqual([{ s: 3, text: 'O que quer melhorar?' }]);
    await arrives(10, 'Papada');
    expect(said()).toEqual(['PALAVRA COMBINADA', 'Papada']);
  });
  it('a palavra no meio fica para a vez dela', async () => {
    wrote = [{ s: 0, text: 'Oi' }, { s: 2, text: 'PALAVRA COMBINADA' }];
    await arrives(0, 'Oi');
    expect(said()).toEqual(['Oi']);
    expect(await arrives(2, 'PALAVRA COMBINADA')).toBe('started');
  });
  it('com o agente aberto a qualquer mensagem, as mensagens continuam sendo juntadas', async () => {
    const trigger = flow.nodes[0].data;
    flow.nodes[0].data = { trigger: 'any' };
    wrote = [{ s: 0, text: 'Oi' }, { s: 3, text: 'quanto custa?' }];
    await arrives(0, 'Oi').finally(() => { flow.nodes[0].data = trigger; });
    expect(said()).toEqual(['Oi\nquanto custa?']);
  });
  it('conversa que já estava aberta antes desta versão: o que veio antes não é respondido de novo', async () => {
    state.session = { ...state.session, vars: {} };
    wrote = [{ s: 0, text: 'já respondida' }, { s: 60, text: 'Onde fica?' }];
    await arrives(60, 'Onde fica?');
    expect(said()).toEqual(['Onde fica?']);
  });
});

it('fluxo sem agente responde na hora, sem consultar a conversa', async () => {
  state.session = { id: 'S', nodeId: 'p', waiting: 'reply', vars: {}, flow: plainFlow };
  wrote = [{ s: 0, text: 'Ana' }, { s: 2, text: 'Maria' }];
  await arrives(0, 'Ana');
  expect(out).toEqual([{ s: 0, text: 'Anotado.' }]);
  expect(lists()).toBe(0);
});

it('a orientação da IA pede uma resposta para tudo, sem repetir', () => {
  expect(systemPrompt('x', {})).toMatch(/várias mensagens seguidas[\s\S]*Não repita preço/);
  expect(turnPrompt([], NO_NOTES, new Date())).toContain('tudo o que a pessoa disse depois da última fala do atendimento');
});
