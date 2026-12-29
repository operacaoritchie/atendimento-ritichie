import { beforeEach, describe, expect, it, vi } from 'vitest';

const zernioFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/zernio', () => ({ zernioFetch }));
vi.mock('@/lib/server/push-team', () => ({ pushToTeam: vi.fn(async () => ({ sent: 0, removed: 0, failed: 0 })) }));

import { blockSummary, blockTitle } from '@/lib/flows/blocks';
import { inboundFromWebhook } from '@/lib/flows/inbound';
import { findEntry, optionPayload } from '@/lib/flows/match';
import { momentsOf } from '@/lib/flows/moment';
import { simSay, startSim } from '@/lib/flows/simulate';
import { buildTemplate } from '@/lib/flows/templates';
import type { FlowGraph, FlowNode, FlowNodeData, NodeType } from '@/lib/flows/types';
import { validateFlow } from '@/lib/flows/validate';
import { blockData } from '@/lib/mcp/flow-format';
import { handleInbound } from '@/lib/server/flows';

const F = '00000000-0000-4000-8000-000000000001';
const n = (id: string, type: NodeType, data: FlowNodeData = {}): FlowNode => ({ id, type, data, position: { x: 0, y: 0 } });
/** Um começo por fluxo, ligado a uma pergunta. */
const flow = (id: string, data: FlowNodeData): FlowGraph => ({
  id, name: id, version: 1,
  nodes: [n('t', 'trigger', { accountId: 'IG', ...data }), n('q', 'question', { messages: [{ text: 'O que você quer melhorar?' }], options: [{ id: 'a', title: 'Lábios' }] })],
  edges: [{ id: 't>q', source: 't', target: 'q' }],
});
const word = [{ value: 'modelo', match: 'startsWith' as const }];

// Formato visto nos avisos reais da Zernio em 29/12/2026, com códigos e nomes trocados.
const AD = { adId: '901', name: 'Modelo IG | arte 2', adSetId: '801', adSetName: 'CJ02 - Envolvimento', campaignId: '701', campaignName: 'Conversas - Paciente Modelo - Janeiro' };
const instagram = { referral: { source: 'ADS', type: 'OPEN_THREAD', ad_id: '901', ads_context_data: { ad_title: 'Modelo IG | arte 2', post_id: '1' } }, ad: AD };
const message = (metadata?: object, text = 'Tenho interesse', platform = 'instagram') =>
  inboundFromWebhook({
    id: 'e', event: 'message.received', account: { id: platform === 'instagram' ? 'IG' : 'WA', platform, username: 'conta' },
    message: { id: 'm', conversationId: 'c', platform, direction: 'incoming', text, attachments: [], sender: { id: '5531900000000', username: 'ana' }, sentAt: '2026-12-29T10:00:00Z' },
    conversation: { id: 'c' }, ...(metadata ? { metadata } : {}),
  })!;

describe('o aviso diz de qual anúncio a pessoa veio', () => {
  it('Instagram: códigos e nomes do anúncio, do conjunto e da campanha', () => {
    expect(message(instagram).ad).toEqual({ ids: ['901', '801', '701'], names: [AD.name, AD.adSetName, AD.campaignName] });
  });
  it('anúncio que a Zernio ainda não leu: vale o código e o título que a Meta manda', () => {
    expect(message({ referral: instagram.referral }).ad).toEqual({ ids: ['901'], names: ['Modelo IG | arte 2'] });
  });
  it('WhatsApp: o código vem em source_id, e post comum não conta', () => {
    expect(message({ referral: { source_type: 'ad', source_id: '55', ctwa_clid: 'x' } }, 'oi', 'whatsapp').ad?.ids).toEqual(['55']);
    expect(message({ referral: { source_type: 'post', source_id: '55' } }, 'oi', 'whatsapp').ad).toBeUndefined();
  });
  it('sem clique não há anúncio: mensagem comum, resposta a story, link com ref e só a origem da conversa', () => {
    for (const m of [undefined, { storyReply: { storyId: '1' } }, { referral: { source: 'SHORTLINK', ref: 'bio' } }, { ad: AD }]) expect(message(m).ad).toBeUndefined();
  });
});

describe('qual fluxo começa', () => {
  const all = flow('todos', { trigger: 'ad' });
  const mine = flow('escolhido', { trigger: 'ad', ads: ['paciente modelo'] });
  const key = flow('palavra', { trigger: 'keyword', keywords: word });

  it('quem vem do anúncio começa com qualquer texto; quem não vem, não', () => {
    for (const text of ['Tenho interesse', 'Olá', 'Qual o valor?', '']) expect(findEntry([mine], message(instagram, text), true)?.flow.id).toBe('escolhido');
    expect(findEntry([mine, all], message(undefined, 'Tenho interesse'), true)).toBeNull();
    expect(findEntry([mine, all], message(undefined, 'Natal'), true)).toBeNull();
  });
  it('escolhe por parte do nome, sem ligar para maiúscula e acento, ou pelo código inteiro', () => {
    const hit = (ads: string[]) => !!findEntry([flow('x', { trigger: 'ad', ads })], message(instagram), true);
    for (const ads of [['PACIENTE MODELO'], ['cj02'], ['arte 2'], ['701'], [' 801 '], ['901'], ['curso', 'janéiro']]) expect(hit(ads), ads.join()).toBe(true);
    for (const ads of [['curso'], ['70'], [], [' ']]) expect(hit(ads), ads.join()).toBe(false);
  });
  it('marcado na lista: a campanha inteira, o conjunto ou um anúncio só, sempre pelo código', () => {
    const hit = (id: string) => !!findEntry([flow('x', { trigger: 'ad', adList: [{ id, name: 'Conversas - Paciente Modelo' }] })], message(instagram), true);
    for (const id of ['701', '801', '901']) expect(hit(id), id).toBe(true);
    // O nome guardado é só para a tela: campanha de outro código não vale, mesmo com nome igual.
    expect(hit('702')).toBe(false);
    expect(findEntry([flow('x', { trigger: 'ad', adList: [] })], message(instagram), true)).toBeNull();
    const [listed, everyone] = [flow('lista', { trigger: 'ad', adList: [{ id: '701', name: 'x' }] }), flow('todos', { trigger: 'ad' })];
    expect(findEntry([everyone, listed], message(instagram), true)?.flow.id).toBe('lista');
  });
  it('anúncio escolhido ganha de “qualquer anúncio”, e o anúncio ganha da palavra e de “qualquer mensagem”', () => {
    const any = flow('qualquer', { trigger: 'any' });
    expect(findEntry([any, key, all, mine], message(instagram, 'modelo'), true)?.flow.id).toBe('escolhido');
    expect(findEntry([any, key, all], message(instagram, 'modelo'), true)?.flow.id).toBe('todos');
    expect(findEntry([any, key, flow('curso', { trigger: 'ad', ads: ['curso'] })], message(instagram, 'modelo'), true)?.flow.id).toBe('palavra');
    expect(findEntry([any, key, all, mine], message(undefined, 'modelo'), true)?.flow.id).toBe('palavra');
  });
  it('respeita a conta e as palavras que não ativam; palavra que sobrou de outro começo não atrapalha', () => {
    expect(findEntry([mine], { ...message(instagram), accountId: 'OUTRA' }, true)).toBeNull();
    expect(findEntry([flow('x', { trigger: 'ad', exclude: ['parceria'] })], message(instagram, 'proposta de parceria'), true)).toBeNull();
    expect(findEntry([flow('x', { trigger: 'ad', keywords: word })], message(instagram, 'oi'), true)?.flow.id).toBe('x');
  });
  it('botão tocado continua valendo mais que o anúncio', () => {
    const f = { ...mine, id: F };
    expect(findEntry([f], { ...message(instagram), payload: optionPayload(F, 'q', 'a') }, false)).toMatchObject({ nodeId: 'q', handle: 'opt:a' });
  });
});

describe('motor de verdade', () => {
  beforeEach(() => {
    zernioFetch.mockReset();
    zernioFetch.mockImplementation(async () => Response.json({ success: true }));
  });
  const person = (over = {}) => ({ id: 'P', accountId: 'IG', conversationId: 'c', platform: 'instagram', username: 'ana', name: 'Ana', phone: null, fields: {}, tagIds: [], lastInboundAt: new Date().toISOString(), optedOut: false, paused: false, ...over });
  const db = (over = {}) => {
    const rpc = vi.fn(async (name: string) => ({ data: name === 'flow_begin' ? { status: 'ok', person: person(), first: true, flows: [flow(F, { trigger: 'ad', ads: ['paciente modelo'] })], session: null, ...over } : null, error: null }));
    return { rpc } as never;
  };
  it('responde a quem veio do anúncio e fica quieto com quem não veio', async () => {
    expect(await handleInbound(db(), 'tk', message(instagram, 'Oi bom dia! Tenho interesse'))).toBe('started');
    expect(zernioFetch).toHaveBeenCalledTimes(1);
    expect(await handleInbound(db(), 'tk', message(undefined, 'Natal'))).toBe('ignored');
    expect(zernioFetch).toHaveBeenCalledTimes(1);
  });
  it('com a equipe na conversa, ou para quem pediu para sair, o anúncio não chama o robô', async () => {
    expect(await handleInbound(db({ person: person({ paused: true }) }), 'tk', message(instagram))).toBe('paused');
    expect(await handleInbound(db({ person: person({ optedOut: true }) }), 'tk', message(instagram))).toBe('opted_out');
    expect(zernioFetch).not.toHaveBeenCalled();
  });
});

describe('editor, conferência, ensaio e assistente', () => {
  const known = { stageIds: new Set<string>(), tagIds: new Set<string>(), liveFlows: [] as never[], accounts: [{ id: 'IG', platform: 'instagram' }] };
  const says = (data: FlowNodeData, live: FlowGraph[] = []) => {
    const f = flow('x', { trigger: 'ad', ...data });
    return validateFlow(f.nodes, f.edges, { ...known, liveFlows: live as never[] }, 'x').map((i) => `${i.level}: ${i.message}`).join('\n');
  };
  it('nome, resumo e momento do bloco', () => {
    const t = flow('x', { trigger: 'ad', ads: ['Paciente Modelo'] });
    expect(blockTitle(t.nodes[0])).toBe('Clicou no anúncio');
    expect(blockSummary(t.nodes[0], {} as never)).toBe('Anúncios com: Paciente Modelo');
    expect(momentsOf(t.nodes, t.edges).get('q')).toEqual(new Set(['open']));
    expect(buildTemplate({ template: 'capture', platform: 'instagram', accountId: 'IG', trigger: 'ad', word: 'sobrou', link: '', lead: null }).nodes[0].data.keywords).toEqual([]);
  });
  it('avisa sobre anúncio não escolhido, escolha vazia e disputa com outro fluxo no ar', () => {
    expect(says({ ads: ['paciente modelo'] })).toBe('');
    expect(says({})).toContain('warning: Vale para todos os anúncios');
    expect(says({ ads: [] })).toContain('error: Escreva parte do nome');
    const other = flow('outro', { trigger: 'ad', ads: ['Paciente Modelo - BH'] });
    expect(says({ ads: ['paciente modelo'] }, [other])).toContain('já começa pelos mesmos anúncios');
    expect(says({ ads: ['curso'] }, [other])).toBe('');
    expect(says({ ads: ['curso'] }, [flow('outro', { trigger: 'ad' })])).toBe('');
    expect(says({ adList: [{ id: '1', name: 'Curso' }] })).toBe('');
    expect(says({ adList: [] })).toContain('error: Marque pelo menos');
    expect(says({ adList: [{ id: '1', name: 'Paciente Modelo - BH - Janeiro' }] }, [other])).toContain('já começa pelos mesmos anúncios');
  });
  it('o ensaio separa quem veio do anúncio', async () => {
    const f = flow('x', { trigger: 'ad', ads: ['paciente modelo'] });
    const names = { stage: () => undefined, flow: () => undefined };
    const listed = flow('y', { trigger: 'ad', adList: [{ id: '701', name: 'Paciente' }] });
    expect((await simSay(listed, startSim('instagram', 'IG'), { text: 'Olá', ad: true }, names)).visited).toEqual(['t', 'q']);
    const came = await simSay(f, startSim('instagram', 'IG'), { text: 'Olá', ad: true }, names);
    expect(came.visited).toEqual(['t', 'q']);
    expect(came.lines[0]).toEqual({ from: 'person', text: 'Olá', ad: true });
    const not = await simSay(f, startSim('instagram', 'IG'), { text: 'Olá' }, names);
    expect(not.visited).toEqual([]);
  });
  it('o assistente aceita o começo e recusa lista vazia', () => {
    expect(blockData.safeParse({ trigger: 'ad', ads: ['Paciente Modelo'] }).success).toBe(true);
    expect(blockData.safeParse({ trigger: 'ad', ads: [] }).success).toBe(false);
    expect(blockData.safeParse({ trigger: 'ad', adList: [{ id: '1', name: 'x' }], manual: true }).success).toBe(true);
  });
});
