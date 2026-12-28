import { beforeEach, describe, expect, it, vi } from 'vitest';

const zernioFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/zernio', () => ({ zernioFetch }));
vi.mock('@/lib/server/push-team', () => ({ pushToTeam: vi.fn(async () => ({ sent: 0, removed: 0, failed: 0 })) }));

import { blockTitle } from '@/lib/flows/blocks';
import { inboundFromWebhook } from '@/lib/flows/inbound';
import { findEntry } from '@/lib/flows/match';
import { momentsOf } from '@/lib/flows/moment';
import { simSay, startSim } from '@/lib/flows/simulate';
import type { FlowEdge, FlowGraph, FlowNode, FlowNodeData, NodeType, TriggerKind } from '@/lib/flows/types';
import { validateFlow } from '@/lib/flows/validate';
import { blockData } from '@/lib/mcp/flow-format';
import { handleInbound } from '@/lib/server/flows';

const n = (id: string, type: NodeType, data: FlowNodeData = {}): FlowNode => ({ id, type, data, position: { x: 0, y: 0 } });
const edge = (path: string): FlowEdge => {
  const [source, target, sourceHandle] = path.split('>');
  return { id: path, source, target, sourceHandle };
};
const words = [{ value: 'curso', match: 'startsWith' as const }];
const start = (id: string, trigger: TriggerKind) => n(id, 'trigger', { trigger, accountId: 'IG', keywords: words });
const flow = (id: string, kinds: TriggerKind[]): FlowGraph => ({
  id, name: id, version: 1,
  nodes: [...kinds.map((k) => start(k, k)), n('p', 'commentReply', { text: 'Te chamei no Direct' }), n('q', 'question', { messages: [{ text: 'Qual é o seu nome?' }] })],
  edges: [...kinds.map((k) => edge(`${k}>${k === 'comment' ? 'p' : 'q'}`)), edge('p>q')],
});
const webhook = (over: object = {}) => ({
  id: 'e', event: 'comment.received', account: { id: 'IG', platform: 'instagram', username: 'conta' },
  comment: { id: 'c1', platform: 'instagram', platformPostId: '111', text: 'CURSO', author: { id: 'u', username: 'ana' }, ...over },
});
const comment = (over: object = {}) => inboundFromWebhook(webhook(over))!;
const known = { stageIds: new Set<string>(), tagIds: new Set<string>(), liveFlows: [] as never[], accounts: [{ id: 'IG', platform: 'instagram' }, { id: 'WA', platform: 'whatsapp' }] };
const messages = (nodes: FlowNode[], edges: FlowEdge[]) => validateFlow(nodes, edges, known).map((i) => i.message).join('\n');

describe('comentário em live', () => {
  it('chega ao motor marcado como live, com o código do comentário para responder', () => {
    expect(comment({ isLive: true })).toMatchObject({ kind: 'comment', live: true, commentId: 'c1', postId: '111', text: 'CURSO' });
    expect(comment().live).toBeUndefined();
    expect(inboundFromWebhook(webhook({ isLive: true, author: { id: 'x', username: 'Conta' } }))).toBeNull();
  });
  it('só começa quem tem “Comentou em live”, e comentário em post não começa esse', () => {
    const [post, live] = [flow('post', ['comment']), flow('live', ['live'])];
    expect(findEntry([post, live], comment({ isLive: true }), false)).toMatchObject({ flow: { id: 'live' }, nodeId: 'live' });
    expect(findEntry([live, post], comment(), false)).toMatchObject({ flow: { id: 'post' }, nodeId: 'comment' });
    expect(findEntry([post], comment({ isLive: true }), false)).toBeNull();
  });
  it('sem palavra vale qualquer comentário da live', () => {
    const any = flow('live', ['live']);
    any.nodes[0].data.keywords = [];
    expect(findEntry([any], comment({ isLive: true, text: 'oi gente' }), false)?.nodeId).toBe('live');
  });
});

describe('editor e conferência', () => {
  it('nome do bloco e regra de uma mensagem só até a pessoa responder', () => {
    expect(blockTitle(start('t', 'live'))).toBe('Comentou curso na live');
    const f = flow('x', ['live']);
    expect(momentsOf(f.nodes, f.edges).get('q')).toEqual(new Set(['comment']));
  });
  it('WhatsApp não tem live', () => {
    const f = flow('x', ['live']);
    f.nodes[0].data.accountId = 'WA';
    expect(messages(f.nodes, f.edges)).toContain('WhatsApp não tem comentários');
  });
  it('responder comentário não avisa à toa quando algum começo por comentário leva a ele', () => {
    const f = flow('x', ['comment', 'keyword', 'live']);
    expect(messages(f.nodes, f.edges)).not.toContain('Responder comentário');
    const only = { nodes: f.nodes.filter((x) => x.id !== 'comment'), edges: [edge('live>p'), edge('keyword>p'), edge('p>q')] };
    expect(messages(only.nodes, only.edges)).toContain('Responder comentário');
  });
  it('o assistente aceita o começo novo', () => {
    expect(blockData.safeParse({ trigger: 'live' }).success).toBe(true);
  });
});

describe('ensaio', () => {
  it('comentar na live começa pelo bloco da live', async () => {
    const f = flow('x', ['comment', 'live']);
    const names = { stage: () => undefined, flow: () => undefined };
    const s = await simSay(f, startSim('instagram', 'IG'), { text: 'curso', kind: 'comment', live: true }, names);
    expect(s.visited).toEqual(['live', 'q']);
    expect(s.lines[0]).toEqual({ from: 'comment', text: 'curso', live: true });
    expect(s.lines).toContainEqual({ from: 'robot', message: { text: 'Qual é o seu nome?' } });
  });
});

describe('envio', () => {
  const person = { id: 'P', accountId: 'IG', conversationId: 'u', platform: 'instagram', username: 'ana', name: 'Ana', phone: null, fields: {}, tagIds: [], lastInboundAt: null, optedOut: false, paused: false };
  const db = (session: unknown, f: FlowGraph) => {
    const committed: unknown[] = [];
    const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
      if (name === 'flow_commit') committed.push(args.p_result);
      return { data: name === 'flow_begin' ? { status: 'ok', person, first: true, flows: [f], session } : null, error: null };
    });
    return { client: { rpc } as never, committed };
  };
  beforeEach(() => {
    zernioFetch.mockReset();
    zernioFetch.mockImplementation(async () => Response.json({ success: true }));
  });
  it('chama no Direct por aquele comentário e não tenta responder em público na live', async () => {
    const f = flow('x', ['live']);
    f.edges = [edge('live>p'), edge('p>q')];
    expect(await handleInbound(db(null, f).client, 'tk', comment({ isLive: true }))).toBe('started');
    expect(zernioFetch.mock.calls.map(([path]) => path)).toEqual(['/v1/inbox/comments/111/c1/private-reply']);
  });
  it('quem repete a palavra na live não recebe tudo de novo', async () => {
    const f = flow('x', ['live']);
    const d = db({ id: 'S1', nodeId: 'q', waiting: 'reply', vars: {}, flow: f }, f);
    expect(await handleInbound(d.client, 'tk', comment({ isLive: true, id: 'c2' }))).toBe('still_waiting');
    expect(zernioFetch).not.toHaveBeenCalled();
    expect(d.committed).toEqual([{}]);
  });
});
