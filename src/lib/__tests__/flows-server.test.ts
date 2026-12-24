import { beforeEach, describe, expect, it, vi } from 'vitest';

const zernioFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/zernio', () => ({ zernioFetch }));

import { handleInbound, humanReplied, runDue, sendBody } from '@/lib/server/flows';
import type { FlowGraph, FlowInbound, FlowNode, FlowPerson } from '@/lib/flows/types';

const F = '00000000-0000-4000-8000-000000000001';
const G = '00000000-0000-4000-8000-000000000002';
const node = (id: string, type: FlowNode['type'], data: FlowNode['data'] = {}): FlowNode => ({ id, type, position: { x: 0, y: 0 }, data });
const link = (source: string, target: string, sourceHandle: string | null = null) => ({ id: `${source}-${target}`, source, target, sourceHandle });
const flow = (over: Partial<FlowGraph> = {}): FlowGraph => ({
  id: F, name: 'Curso', version: 3,
  nodes: [
    node('t', 'trigger', { trigger: 'keyword', keywords: [{ value: 'curso', match: 'contains' }] }),
    node('q', 'question', { messages: [{ text: 'Qual o seu WhatsApp?' }] }),
    node('s', 'setField', { field: 'telefone', fieldType: 'phone' }),
    node('l', 'lead', { stageId: 'S', phoneField: 'telefone', tagIds: ['T'] }),
  ],
  edges: [link('t', 'q'), link('q', 's'), link('s', 'l')],
  ...over,
});
const person = (over: Partial<FlowPerson> = {}): FlowPerson => ({
  id: 'P', accountId: 'IG', conversationId: 'u1', platform: 'instagram', username: 'pessoa', name: 'Pessoa Teste', phone: null,
  fields: {}, tagIds: [], lastInboundAt: new Date().toISOString(), optedOut: false, paused: false, ...over,
});
const event = (over: Partial<FlowInbound> = {}): FlowInbound => ({
  eventId: 'e1', kind: 'message', accountId: 'IG', conversationId: 'u1', platform: 'instagram', username: null, name: null, phone: null,
  text: 'quero o curso', payload: null, at: new Date().toISOString(), ...over,
});

/** Banco de mentira: responde ao flow_begin e guarda o que foi gravado. */
function db(begin: unknown[], due: unknown[] = []) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === 'flow_begin') return { data: begin.length > 1 ? begin.shift() : begin[0], error: null };
    if (name === 'flow_make_lead') return { data: 'created', error: null };
    if (name === 'flow_due') return { data: due, error: null };
    return { data: null, error: null };
  });
  const committed = () => calls.filter((c) => c.name === 'flow_commit').map((c) => c.args.p_result as Record<string, never>);
  return { client: { rpc } as never, calls, committed };
}
const ok = (over: object = {}) => ({ status: 'ok', person: person(), first: false, flows: [flow()], session: null, ...over });
const sent = () => zernioFetch.mock.calls.map(([path, init]) => ({ path, ...JSON.parse(init.body) }));

beforeEach(() => {
  zernioFetch.mockReset();
  zernioFetch.mockImplementation(async () => Response.json({ success: true }));
});

describe('mensagem que chega', () => {
  it('começa o fluxo, pergunta e grava onde a pessoa parou', async () => {
    const d = db([ok()]);
    expect(await handleInbound(d.client, 'tk', event())).toBe('started');
    expect(sent()).toEqual([{ path: '/v1/inbox/conversations/u1/messages', accountId: 'IG', message: 'Qual o seu WhatsApp?' }]);
    expect(d.committed()).toHaveLength(1);
    expect(d.committed()[0]).toMatchObject({ session: { flowId: F, version: 3, status: 'waiting', nodeId: 'q', waiting: 'reply' } });
  });
  it('continua na versão em que começou e cria o lead com +55', async () => {
    const old = flow({ version: 2 });
    const d = db([ok({ flows: [flow()], session: { id: 'S1', nodeId: 'q', waiting: 'reply', vars: {}, flow: old } })]);
    expect(await handleInbound(d.client, 'tk', event({ text: '(11) 90000-0000' }))).toBe('resumed');
    expect(d.calls.find((c) => c.name === 'flow_make_lead')?.args.p_data).toMatchObject({ flowId: F, stageId: 'S', phone: '+5511900000000', tagIds: ['T'] });
    expect(d.committed()[0]).toMatchObject({ fields: { telefone: '11900000000' }, session: { id: 'S1', version: 2, status: 'done' } });
  });
  it('parada em um botão, a palavra de um fluxo começa de novo; outro texto continua esperando', async () => {
    const menu = flow({
      id: G, nodes: [node('t', 'trigger'), node('m', 'message', { messages: [{ text: 'Escolha' }], options: [{ id: 'a', title: 'Agendar' }] }), node('x', 'message', { messages: [{ text: 'ok' }] })],
      edges: [link('t', 'm'), link('m', 'x', 'opt:a')],
    });
    const session = { id: 'S1', nodeId: 'm', waiting: 'reply', vars: {}, flow: menu };
    expect(await handleInbound(db([ok({ session })]).client, 'tk', event({ text: 'quero o curso' }))).toBe('started');
    expect(await handleInbound(db([ok({ session })]).client, 'tk', event({ text: 'bom dia' }))).toBe('still_waiting');
  });
  it('robô pausado ou pessoa que saiu: não envia nada, mas solta a pessoa', async () => {
    for (const p of [person({ paused: true }), person({ optedOut: true })]) {
      const d = db([ok({ person: p })]);
      await handleInbound(d.client, 'tk', event());
      expect(d.committed()).toEqual([{}]);
    }
    expect(zernioFetch).not.toHaveBeenCalled();
  });
  it('PARAR tira a pessoa e confirma uma vez; VOLTAR traz de volta', async () => {
    const out = db([ok()]);
    expect(await handleInbound(out.client, 'tk', event({ text: 'Parar' }))).toBe('opted_out');
    expect(out.committed()[0]).toMatchObject({ optedOut: true });
    expect(sent()).toHaveLength(1);
    const again = db([ok({ person: person({ optedOut: true }) })]);
    await handleInbound(again.client, 'tk', event({ text: 'Parar' }));
    expect(sent()).toHaveLength(1);
    const back = db([ok({ person: person({ optedOut: true }) })]);
    expect(await handleInbound(back.client, 'tk', event({ text: 'voltar' }))).toBe('opted_in');
    expect(back.committed()[0]).toEqual({ optedOut: false });
  });
  it('avisos repetidos ou sem fluxo no ar não rodam nada', async () => {
    for (const status of ['duplicate', 'idle']) {
      const d = db([{ status }]);
      expect(await handleInbound(d.client, 'tk', event())).toBe(status);
      expect(d.committed()).toEqual([]);
    }
  });
  it('espera a vez quando outra mensagem da mesma pessoa está rodando', async () => {
    vi.useFakeTimers();
    const d = db([{ status: 'busy' }, { status: 'busy' }, ok()]);
    const done = handleInbound(d.client, 'tk', event());
    await vi.advanceTimersByTimeAsync(2500);
    vi.useRealTimers();
    expect(await done).toBe('started');
  });
  it('envio recusado fica registrado e a pessoa é solta', async () => {
    zernioFetch.mockImplementation(async () => Response.json({ error: 'fora da janela' }, { status: 400 }));
    const d = db([ok()]);
    await handleInbound(d.client, 'tk', event());
    expect(JSON.stringify(d.committed()[0])).toContain('fora da janela');
  });
  it('comentário responde pelo caminho do comentário', async () => {
    const f = flow();
    f.nodes[0].data.trigger = 'comment';
    const d = db([ok({ flows: [f], person: person({ lastInboundAt: null }) })]);
    await handleInbound(d.client, 'tk', event({ kind: 'comment', commentId: 'c1', postId: 'p1' }));
    expect(sent()[0].path).toBe('/v1/inbox/comments/p1/c1/private-reply');
  });
  it('vai para outro fluxo no ar levando as respostas', async () => {
    const a = flow({ nodes: [flow().nodes[0], node('g', 'goTo', { flowId: G })], edges: [link('t', 'g')] });
    const b = flow({ id: G, nodes: [node('t2', 'trigger'), node('m', 'message', { messages: [{ text: 'Segundo fluxo' }] })], edges: [link('t2', 'm')] });
    const d = db([ok({ flows: [a, b] })]);
    await handleInbound(d.client, 'tk', event());
    expect(sent()[0].message).toBe('Segundo fluxo');
    expect(d.committed()[0]).toMatchObject({ session: { flowId: G } });
  });
});

describe('relógio', () => {
  it('segue quem esperava e encerra quem foi pausado', async () => {
    const f = flow({ nodes: [node('w', 'delay', { amount: 1, unit: 'hours' }), node('m', 'message', { messages: [{ text: 'Voltei' }] })], edges: [link('w', 'm')] });
    const session = { id: 'S1', nodeId: 'w', waiting: 'time', vars: {}, flow: f };
    const d = db([], [{ person: person(), session }, { person: person({ id: 'P2', paused: true }), session: { ...session, id: 'S2' } }]);
    expect(await runDue(d.client, 'tk')).toBe(2);
    expect(sent().map((s) => s.message)).toEqual(['Voltei']);
    expect(d.committed()).toHaveLength(2);
  });
});

describe('caminhos que terminam em outro lugar', () => {
  it('depois de uma espera também vai para outro fluxo', async () => {
    const a = flow({ nodes: [node('w', 'delay', { amount: 1, unit: 'hours' }), node('g', 'goTo', { flowId: G })], edges: [link('w', 'g')] });
    const b = flow({ id: G, nodes: [node('t2', 'trigger'), node('m', 'message', { messages: [{ text: 'Segundo fluxo' }] })], edges: [link('t2', 'm')] });
    const d = db([], [{ person: person(), session: { id: 'S1', nodeId: 'w', waiting: 'time', vars: {}, flow: a }, flows: [a, b] }]);
    await runDue(d.client, 'tk');
    expect(sent().map((s) => s.message)).toEqual(['Segundo fluxo']);
    expect(d.committed()[0]).toMatchObject({ session: { id: 'S1', flowId: G } });
  });
  it('botão sem destino segue por “Outra resposta”', async () => {
    const f = flow({
      nodes: [node('t', 'trigger'), node('m', 'message', { messages: [{ text: 'Escolha' }], options: [{ id: 'a', title: 'Quero' }] }), node('x', 'message', { messages: [{ text: 'Depois' }] })],
      edges: [link('t', 'm'), link('m', 'x')],
    });
    const session = { id: 'S1', nodeId: 'm', waiting: 'reply', vars: {}, flow: f };
    await handleInbound(db([ok({ flows: [f], session })]).client, 'tk', event({ text: 'Quero', payload: `zf:${F}:m:a` }));
    expect(sent().map((s) => s.message)).toEqual(['Depois']);
  });
});

describe('corpo do envio', () => {
  it('no WhatsApp, link vira texto e lista longa vira opções numeradas', () => {
    const p = { platform: 'whatsapp' as const, accountId: 'WA' };
    expect(sendBody(p, { text: 'Oi', buttons: [{ title: 'Site', url: 'https://x.com' }, { title: 'Sim', payload: 'a' }] })).toEqual({
      accountId: 'WA', message: 'Oi\n\nSite: https://x.com', buttons: [{ type: 'postback', title: 'Sim', payload: 'a' }],
    });
    const quick = ['A', 'B', 'C', 'D'].map((title) => ({ title, payload: title }));
    expect(sendBody(p, { text: 'Escolha', quickReplies: quick })).toEqual({ accountId: 'WA', message: 'Escolha\n\n1. A\n2. B\n3. C\n4. D' });
  });
});

describe('quando a equipe responde', () => {
  it('pausa o robô e nunca atrapalha o envio', async () => {
    const d = db([]);
    await humanReplied(d.client, 'IG', 'u1');
    await humanReplied(d.client, null, 'u1');
    expect(d.calls).toEqual([{ name: 'flow_human_replied', args: { p_account: 'IG', p_conversation: 'u1' } }]);
  });
});
