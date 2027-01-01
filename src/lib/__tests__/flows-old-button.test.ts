import { beforeEach, describe, expect, it, vi } from 'vitest';

const zernioFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/zernio', () => ({ zernioFetch }));
const pushToTeam = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/push-team', () => ({ pushToTeam }));

import { replacementOf } from '@/lib/flows/match';
import { handleInbound } from '@/lib/server/flows';
import type { FlowGraph, FlowInbound, FlowNode, FlowNodeData, FlowPerson } from '@/lib/flows/types';

const OLD = '00000000-0000-4000-8000-00000000000a';
const NEW = '00000000-0000-4000-8000-00000000000b';
const OTHER = '00000000-0000-4000-8000-00000000000c';
const node = (id: string, type: FlowNode['type'], data: FlowNodeData = {}): FlowNode => ({ id, type, position: { x: 0, y: 0 }, data });
const graph = (id: string, start: FlowNodeData, text: string): FlowGraph => ({
  id, name: text, version: 1,
  nodes: [node('t', 'trigger', start), node('m', 'message', { messages: [{ text }] })],
  edges: [{ id: 'e', source: 't', target: 'm', sourceHandle: null }],
});
const said = (value: string, match: 'exact' | 'contains' | 'startsWith' = 'exact'): FlowNodeData => ({ trigger: 'keyword', accountId: 'WA', keywords: [{ value, match }] });
const before = said('Quero participar', 'startsWith');
const now = graph(NEW, { ...said('Quero participar da turma'), keywords: [{ value: 'Quero participar da turma', match: 'exact' }, { value: 'teste', match: 'exact' }] }, 'Resposta do fluxo novo');
const other = graph(OTHER, said('ingresso'), 'Resposta de outro assunto');

const person = (over: Partial<FlowPerson> = {}): FlowPerson => ({
  id: 'P', accountId: 'WA', conversationId: 'c1', platform: 'whatsapp', username: null, name: 'Pessoa Teste', phone: '+5511900000000',
  fields: {}, tagIds: [], lastInboundAt: new Date().toISOString(), optedOut: false, paused: false, ...over,
});
const tap = (over: Partial<FlowInbound> = {}): FlowInbound => ({
  eventId: 'e1', kind: 'message', accountId: 'WA', conversationId: 'c1', platform: 'whatsapp', username: null, name: null, phone: null,
  text: 'Quero agendar', payload: `zf:${OLD}:valores:agendar`, at: new Date().toISOString(), ...over,
});
function db(begin: object, old: object | null = { starts: [before], title: 'Quero agendar', booked: false }) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === 'flow_begin') return { data: { status: 'ok', person: person(), first: false, flows: [other, now], session: null, ...begin }, error: null };
    if (name === 'flow_old_button') return { data: old, error: null };
    return { data: null, error: null };
  });
  type Done = { events: { flowId: string; kind: string; detail?: string }[]; handoff?: boolean; session?: { flowId: string } };
  return { client: { rpc } as never, calls, done: () => calls.find((c) => c.name === 'flow_commit')!.args.p_result as Done };
}
const sent = () => zernioFetch.mock.calls.filter(([path]) => !String(path).endsWith('/typing')).map(([, init]) => JSON.parse(init.body).message);

beforeEach(() => {
  pushToTeam.mockReset();
  pushToTeam.mockResolvedValue({ sent: 1, removed: 0, failed: 0 });
  zernioFetch.mockReset();
  zernioFetch.mockImplementation(async () => Response.json({ success: true }));
});

describe('botão de um fluxo que saiu do ar', () => {
  it('responde o fluxo que ficou no lugar dele, e guarda o botão que a pessoa tocou', async () => {
    const d = db({});
    expect(await handleInbound(d.client, 'tk', tap())).toBe('old_button');
    expect(sent()).toEqual(['Resposta do fluxo novo']);
    expect(d.done().events[0]).toMatchObject({ flowId: OLD, kind: 'choice', detail: 'Quero agendar' });
    expect(d.done().events[1]).toMatchObject({ flowId: NEW, kind: 'started' });
    expect(pushToTeam).not.toHaveBeenCalled();
  });
  it('sem fluxo no lugar, a equipe é avisada e nada é enviado', async () => {
    const d = db({ flows: [other] });
    expect(await handleInbound(d.client, 'tk', tap())).toBe('old_button_team');
    expect(sent()).toEqual([]);
    expect(d.done().events.map((e) => e.kind)).toEqual(['choice', 'handoff']);
    // Não para o robô: se ela escrever a palavra de um fluxo, ele atende.
    expect(d.done().handoff).toBeUndefined();
    expect(pushToTeam).toHaveBeenCalledTimes(1);
  });
  it('quem já tem data marcada não volta para o começo: a equipe atende', async () => {
    const d = db({}, { starts: [before], title: 'Quero agendar', booked: true });
    expect(await handleInbound(d.client, 'tk', tap())).toBe('old_button_team');
    expect(sent()).toEqual([]);
    expect(d.done().events[1].detail).toBe('Já tem data marcada e tocou em um botão antigo');
  });
  it('com a equipe atendendo, ou depois de “parar”, o robô continua quieto', async () => {
    for (const [over, did] of [[{ paused: true }, 'paused'], [{ optedOut: true }, 'opted_out']] as const) {
      const d = db({ person: person(over) });
      expect(await handleInbound(d.client, 'tk', tap())).toBe(did);
      expect(d.calls.some((c) => c.name === 'flow_old_button')).toBe(false);
    }
    expect(sent()).toEqual([]);
    expect(pushToTeam).not.toHaveBeenCalled();
  });
  it('se o banco falhar, a pessoa não fica sem ninguém: a equipe é avisada', async () => {
    const d = db({}, null);
    expect(await handleInbound(d.client, 'tk', tap())).toBe('old_button_team');
    expect(pushToTeam).toHaveBeenCalledTimes(1);
  });
  it('quem estava parada no fluxo antigo também sai dele', async () => {
    const session = { id: 'S', nodeId: 'q', waiting: 'reply', vars: {}, flow: { ...graph(OLD, before, 'antigo'), nodes: [node('q', 'message', { messages: [{ text: 'E agora?' }], options: [{ id: 'sim', title: 'Sim' }] })], edges: [] } };
    const d = db({ session });
    expect(await handleInbound(d.client, 'tk', tap())).toBe('old_button');
    expect(d.done().session?.flowId).toBe(NEW);
  });
  it('quem está esperando no fluxo que está no ar não recomeça', async () => {
    const live = { ...now, nodes: [...now.nodes, node('q', 'message', { messages: [{ text: 'E agora?' }], options: [{ id: 'sim', title: 'Sim' }] })] };
    const d = db({ flows: [live], session: { id: 'S', nodeId: 'q', waiting: 'reply', vars: {}, flow: live } });
    expect(await handleInbound(d.client, 'tk', tap())).toBe('still_waiting');
    expect(sent()).toEqual([]);
  });
  it('botão que não é nosso, ou de fluxo no ar, segue como antes', async () => {
    const d = db({});
    expect(await handleInbound(d.client, 'tk', tap({ payload: 'outro-sistema' }))).toBe('ignored');
    expect(d.calls.some((c) => c.name === 'flow_old_button')).toBe(false);
  });
});

describe('qual fluxo ficou no lugar', () => {
  const ad = (over: FlowNodeData = {}): FlowNodeData => ({ trigger: 'ad', accountId: 'WA', ...over });
  it('pelas palavras, nos dois sentidos', () => {
    expect(replacementOf([other, now], [before], 'WA')?.flow.id).toBe(NEW);
    expect(replacementOf([graph(NEW, said('participar', 'contains'), 'x')], [said('quero participar da turma')], 'WA')?.flow.id).toBe(NEW);
    expect(replacementOf([other], [before], 'WA')).toBeNull();
  });
  it('pelos anúncios: os mesmos, ou os dois valendo para qualquer um', () => {
    expect(replacementOf([graph(NEW, ad({ ads: ['Turma'] }), 'x')], [ad({ ads: ['turma'] })], 'WA')?.flow.id).toBe(NEW);
    expect(replacementOf([graph(NEW, ad({ adList: [{ id: '1', name: 'A' }] } as FlowNodeData), 'x')], [ad({ adList: [{ id: '1', name: 'A' }] } as FlowNodeData)], 'WA')?.flow.id).toBe(NEW);
    expect(replacementOf([graph(NEW, ad(), 'x')], [ad()], 'WA')?.flow.id).toBe(NEW);
    expect(replacementOf([graph(NEW, ad(), 'x')], [ad({ ads: ['turma'] })], 'WA')).toBeNull();
  });
  it('nunca pega o fluxo de outra conta, nem o que só começa por comentário', () => {
    expect(replacementOf([now], [before], 'IG')).toBeNull();
    expect(replacementOf([graph(NEW, { ...before, trigger: 'comment' }, 'x')], [before], 'WA')).toBeNull();
  });
});
