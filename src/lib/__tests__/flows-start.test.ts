import { beforeEach, describe, expect, it, vi } from 'vitest';

const zernioFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/zernio', () => ({ zernioFetch, hasApiKey: () => true, missingKeyResponse: () => new Response(null, { status: 500 }) }));
vi.mock('@/lib/server/push-team', () => ({ pushToTeam: vi.fn(async () => ({ sent: 0, removed: 0, failed: 0 })) }));
const access = vi.hoisted(() => ({ guardConversation: vi.fn(), platformOfAccount: vi.fn() }));
vi.mock('@/lib/server/access', () => access);
const robot = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/lib/server/server-leads', () => ({ sessionlessDb: () => robot }));
const user = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => user }));

import { GET, POST } from '@/app/api/conversations/[conversationId]/flow/route';
import { adOfConversation } from '@/lib/flows/inbound';
import { manualEntry } from '@/lib/flows/match';
import type { FlowGraph, FlowNode, FlowNodeData } from '@/lib/flows/types';

const F = '00000000-0000-4000-8000-000000000001';
const start = (id: string, data: FlowNodeData): FlowNode => ({ id, type: 'trigger', data: { accountId: 'IG', ...data }, position: { x: 0, y: 0 } });
const starts = {
  comment: start('comment', { trigger: 'comment' }),
  word: start('word', { manual: true, trigger: 'keyword', keywords: [{ value: 'modelo', match: 'startsWith' }] }),
  ad: start('ad', { trigger: 'ad', ads: ['paciente modelo'] }),
};
const say = (id: string, text: string): FlowNode => ({ id, type: 'question', data: { messages: [{ text }] }, position: { x: 0, y: 0 } });
const flow = (nodes: FlowNode[] = [starts.comment, starts.word, starts.ad]): FlowGraph => ({
  id: F, name: 'Paciente Modelo', version: 7,
  nodes: [...nodes, say('ola', 'Olá'), say('veio', 'Olá, veio do anúncio')],
  edges: [
    ...nodes.filter((n) => n.id !== 'ad').map((n) => ({ id: n.id, source: n.id, target: 'ola' })),
    ...nodes.filter((n) => n.id === 'ad').map((n) => ({ id: n.id, source: n.id, target: 'veio' })),
  ],
});
const ad = { ids: ['901', '701'], names: ['Arte 2', 'Conversas - Paciente Modelo'] };
const conversation = {
  participantName: 'Ana', participantUsername: 'ana', participantId: 'u1',
  metadata: { meta_ad_id: '901', meta_ad_title: 'Arte 2' }, adAttribution: { adId: '901', name: 'Arte 2', campaignId: '701', campaignName: 'Conversas - Paciente Modelo' },
};

describe('por onde a pessoa entra', () => {
  it('pelo anúncio quando veio dele; senão pela mensagem; nunca pelo comentário', () => {
    expect(manualEntry(flow(), 'IG', ad)?.id).toBe('ad');
    expect(manualEntry(flow(), 'IG')?.id).toBe('word');
    expect(manualEntry(flow(), 'IG', { ids: ['5'], names: ['Curso'] })?.id).toBe('word');
    expect(manualEntry(flow([starts.comment]), 'IG', ad)).toBeNull();
    expect(manualEntry(flow([starts.ad]), 'IG')).toBeNull();
    expect(manualEntry(flow([{ ...starts.ad, data: { ...starts.ad.data, manual: true } }]), 'IG')?.id).toBe('ad');
    expect(manualEntry(flow(), 'OUTRA', ad)).toBeNull();
  });
  it('lê o anúncio guardado na conversa', () => {
    expect(adOfConversation(conversation)).toEqual({ ids: ['901', '701'], names: ['Arte 2', 'Conversas - Paciente Modelo'] });
    expect(adOfConversation({ metadata: { meta_ad_id: '901', meta_ad_title: 'Arte 2' } })).toEqual({ ids: ['901'], names: ['Arte 2'] });
    expect(adOfConversation({ participantName: 'Ana' })).toBeUndefined();
  });
});

describe('rota do botão', () => {
  const ctx = { params: Promise.resolve({ conversationId: 'u1' }) };
  const post = (body: object = { accountId: 'IG', flowId: F }) =>
    POST(new Request('https://crm.test/api/conversations/u1/flow', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), ctx);
  const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  let messages: object[];
  let talk: object;
  let begin: Record<string, unknown>;
  const person = (over = {}) => ({ id: 'P', accountId: 'IG', conversationId: 'u1', platform: 'instagram', username: 'ana', name: 'Ana', phone: null, fields: {}, tagIds: [], lastInboundAt: ago(1), optedOut: false, paused: false, ...over });
  const sent = () => zernioFetch.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(init.body).message);
  const commits = () => robot.rpc.mock.calls.filter(([name]) => name === 'flow_commit').map(([, a]) => a.p_result);

  beforeEach(() => {
    process.env.PUSH_WEBHOOK_TOKEN = 'tk';
    access.guardConversation.mockReset().mockResolvedValue(null);
    access.platformOfAccount.mockReset().mockResolvedValue('instagram');
    user.rpc.mockReset().mockResolvedValue({ data: null, error: null });
    messages = [{ direction: 'outgoing', message: 'Oi', createdAt: ago(0) }, { direction: 'incoming', message: 'Tenho interesse', createdAt: ago(1) }];
    talk = conversation;
    begin = { status: 'ok', person: person(), first: false, flows: [flow()], session: null };
    robot.rpc.mockReset().mockImplementation(async (name: string) => ({ data: name === 'flow_begin' ? begin : null, error: null }));
    zernioFetch.mockReset().mockImplementation(async (path: string, init?: RequestInit) =>
      Response.json(init?.method === 'POST' ? { success: true } : path.includes('/messages') ? { messages } : { data: talk }));
  });

  it('inicia pelo anúncio, tira a pausa e deixa a pessoa esperando no fluxo', async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'started' });
    expect(sent()).toEqual(['Olá, veio do anúncio']);
    expect(user.rpc).toHaveBeenCalledWith('flow_robot_resume', { p_account: 'IG', p_conversation: 'u1' });
    const event = robot.rpc.mock.calls[0][1].p_event;
    expect(event).toMatchObject({ eventId: null, kind: 'message', text: 'Tenho interesse', username: 'ana', at: (messages[1] as { createdAt: string }).createdAt });
    expect(commits()[0]).toMatchObject({ session: { flowId: F, version: 7, status: 'waiting', nodeId: 'veio' } });
    expect(commits()[0].events[0]).toMatchObject({ kind: 'started' });
  });
  it('sem anúncio entra pela mensagem', async () => {
    talk = { participantName: 'Ana', participantUsername: 'ana' };
    await post();
    expect(sent()).toEqual(['Olá']);
  });
  it('mensagem apagada conta para o prazo, mas o texto dela não é lido', async () => {
    messages = [{ direction: 'incoming', message: 'Olá', createdAt: ago(2), isDeleted: true }];
    expect((await post()).status).toBe(200);
    expect(robot.rpc.mock.calls[0][1].p_event.text).toBe('');
  });
  it('fora das 24 horas, ou sem mensagem da pessoa, não envia nem mexe na pausa', async () => {
    for (const list of [[{ direction: 'incoming', message: 'oi', createdAt: ago(24.1) }], [{ direction: 'outgoing', message: 'oi', createdAt: ago(1) }], []]) {
      messages = list;
      expect((await post()).status).toBe(409);
    }
    expect(sent()).toEqual([]);
    expect(user.rpc).not.toHaveBeenCalled();
    expect(robot.rpc).not.toHaveBeenCalled();
  });
  it('quem pediu para sair, quem já está em um fluxo e fluxo fora do ar: recusa, sem enviar, e solta a pessoa', async () => {
    const cases: [object, string][] = [
      [{ person: person({ optedOut: true }) }, 'pediu para não receber'],
      [{ session: { id: 'S', nodeId: 'ola', waiting: 'reply', vars: {}, flow: flow() } }, 'já está em um fluxo'],
      [{ flows: [] }, 'não está mais no ar'],
      [{ flows: [flow([starts.comment])] }, 'não está mais no ar'],
      [{ flows: [flow([starts.comment, starts.ad])] }, 'não está mais no ar'],
    ];
    for (const [over, text] of cases) {
      const base = begin;
      begin = { ...base, ...over };
      const res = await post();
      expect(res.status).toBe(409);
      expect((await res.json()).error).toContain(text);
      begin = base;
    }
    expect(sent()).toEqual([]);
    expect(commits()).toEqual([{}, {}, {}, {}, {}]);
  });
  it('envio recusado aparece para quem clicou', async () => {
    zernioFetch.mockImplementation(async (path: string, init?: RequestInit) =>
      init?.method === 'POST' ? Response.json({ error: 'fora da janela' }, { status: 400 }) : Response.json(path.includes('/messages') ? { messages } : { data: talk }));
    const res = await post();
    expect(res.status).toBe(502);
    expect((await res.json()).error).toContain('fora da janela');
    expect(commits()).toHaveLength(1);
  });
  it('sem permissão, sem escolha ou com a Zernio fora do ar, para antes', async () => {
    access.guardConversation.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect((await post()).status).toBe(403);
    expect((await post({ accountId: 'IG' })).status).toBe(400);
    zernioFetch.mockImplementation(async () => new Response('', { status: 503 }));
    expect((await post()).status).toBe(502);
    expect(robot.rpc).not.toHaveBeenCalled();
    expect(user.rpc).not.toHaveBeenCalled();
  });
  it('a lista exige permissão de enviar e vem do banco', async () => {
    user.rpc.mockResolvedValue({ data: [{ id: F, name: 'Paciente Modelo' }], error: null });
    const get = (qs = '?accountId=IG') => GET(new Request(`https://crm.test/api/conversations/u1/flow${qs}`), ctx);
    expect(await (await get()).json()).toEqual({ flows: [{ id: F, name: 'Paciente Modelo' }] });
    expect(access.guardConversation).toHaveBeenCalledWith('u1', 'send', expect.any(Request));
    expect((await get('')).status).toBe(400);
    access.guardConversation.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect((await get()).status).toBe(403);
  });
});
