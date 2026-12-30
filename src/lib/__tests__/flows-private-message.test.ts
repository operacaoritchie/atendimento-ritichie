import { beforeEach, describe, expect, it, vi } from 'vitest';

const zernioFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/zernio', () => ({ zernioFetch }));

import { firstName, hasLink } from '@/lib/flows/fields';
import { momentsOf } from '@/lib/flows/moment';
import { answersOf } from '@/lib/flows/run';
import { simSay, simWait, startSim } from '@/lib/flows/simulate';
import type { FlowEdge, FlowGraph, FlowNode, FlowNodeData, FlowPerson, NodeType } from '@/lib/flows/types';
import { validateFlow } from '@/lib/flows/validate';
import { handleInbound, runDue } from '@/lib/server/flows';
import { withCountry } from '@/lib/phone';

const F = '00000000-0000-4000-8000-000000000001';
const n = (id: string, type: NodeType, data: FlowNodeData = {}): FlowNode => ({ id, type, position: { x: 0, y: 0 }, data });
const e = (path: string): FlowEdge => {
  const [source, target, sourceHandle] = path.split('>');
  return { id: path, source, target, sourceHandle };
};
const msg = (text: string) => ({ messages: [{ text }] });
const template = { accountId: 'WA', name: 'lembrete', language: 'pt_BR', body: 'Olá, {{1}}! A live é dia {{2}}, até lá.', params: [{ from: 'name' as const }, { from: 'text' as const, value: '7 de janeiro' }] };

/** O fluxo da live: comentário, consentimento, telefone, faturamento, card, espera e lembrete por modelo. */
const live = (last: FlowNodeData = { via: 'template', template, phoneField: 'telefone' }): FlowGraph => ({
  id: F, name: 'Live', version: 1,
  nodes: [
    n('t', 'trigger', { trigger: 'comment', accountId: 'IG', keywords: [{ value: 'live', match: 'contains' }] }),
    n('m', 'message', { ...msg('Quer se inscrever?'), options: [{ id: 'sim', title: 'Quero' }] }),
    n('q', 'question', msg('Qual é o seu WhatsApp?')),
    n('s', 'setField', { field: 'telefone', fieldLabel: 'Telefone', fieldType: 'phone' }),
    n('q2', 'question', { ...msg('Faturamento?'), optionStyle: 'quick', options: [{ id: 'a', title: 'Até R$ 20 mil' }, { id: 'b', title: 'R$ 20 a 40 mil' }] }),
    n('s2', 'setField', { field: 'faturamento', fieldLabel: 'Faturamento' }),
    n('l', 'lead', { stageId: 'S', phoneField: 'telefone' }),
    n('d', 'delay', { amount: 3, unit: 'days' }),
    n('z', 'message', last),
  ],
  edges: ['t>m', 'm>q', 'q>s', 's>q>invalid', 's>q2', 'q2>s2', 's2>l', 'l>d', 'd>z'].map(e),
});
const known = { stageIds: new Set(['S']), tagIds: new Set<string>(), liveFlows: [], accounts: [{ id: 'IG', platform: 'instagram' }, { id: 'WA', platform: 'whatsapp' }] };
const check = (f: FlowGraph, k: object = {}) => validateFlow(f.nodes, f.edges, { ...known, ...k }, F).map((i) => `${i.level}: ${i.message}`);

describe('momento da conversa em cada bloco', () => {
  const at = (f: FlowGraph) => Object.fromEntries([...momentsOf(f.nodes, f.edges)].map(([id, set]) => [id, [...set].sort()]));
  it('comentário, janela aberta e janela fechada', () => {
    expect(at(live())).toMatchObject({ m: ['comment'], q: ['open'], q2: ['open'], l: ['open'], d: ['open'], z: ['closed'] });
  });
  it('soma as esperas e recomeça a contar quando a pessoa responde', () => {
    const f = (mid: FlowNode): FlowGraph => ({
      id: F, name: 'x', version: 1,
      nodes: [n('t', 'trigger', { trigger: 'keyword' }), n('d1', 'delay', { amount: 13, unit: 'hours' }), mid, n('d2', 'delay', { amount: 13, unit: 'hours' }), n('z', 'message', msg('oi'))],
      edges: ['t>d1', 'd1>x', 'x>d2', 'd2>z'].map(e),
    });
    expect(at(f(n('x', 'tag')))).toMatchObject({ z: ['closed'] });
    expect(at(f(n('x', 'question', msg('?'))))).toMatchObject({ z: ['open'] });
  });
  it('quem não respondeu no prazo de um dia já está fora da janela', () => {
    const f: FlowGraph = { id: F, name: 'x', version: 1, nodes: [n('t', 'trigger', { trigger: 'keyword' }), n('q', 'question', { ...msg('?'), amount: 1, unit: 'days' }), n('a', 'message'), n('b', 'message')], edges: ['t>q', 'q>a', 'q>b>timeout'].map(e) };
    expect(at(f)).toMatchObject({ a: ['open'], b: ['closed'] });
  });
  it('fluxo que dá voltas termina de ser lido', () => {
    const f: FlowGraph = { id: F, name: 'x', version: 1, nodes: [n('t', 'trigger', { trigger: 'keyword' }), n('d', 'delay', { amount: 1, unit: 'seconds' }), n('g', 'tag')], edges: ['t>d', 'd>g', 'g>d'].map(e) };
    expect(momentsOf(f.nodes, f.edges).get('g')).toBeDefined();
  });
});

describe('conferência antes de publicar', () => {
  it('o fluxo da live passa, e os botões que seguem juntos não viram aviso', () => {
    expect(check(live(), { templates: new Set(['lembrete:pt_BR']) })).toEqual([]);
  });
  it('privado depois da espera, modelo não aprovado, variável vazia e telefone que falta impedem', () => {
    expect(check(live(msg('Lembrete')))).toEqual([expect.stringContaining('error: “Mensagem” não vai sair')]);
    expect(check(live(), { templates: new Set() })).toEqual([expect.stringContaining('não está aprovado')]);
    expect(check(live({ via: 'template' }))).toEqual([expect.stringContaining('escolha o modelo'), expect.stringContaining('escolha o telefone')]);
    expect(check(live({ via: 'template', phoneField: 'telefone', template: { ...template, params: [{ from: 'text', value: ' ' }] } }))).toEqual([expect.stringContaining('cada variável')]);
    const early = live();
    early.nodes[1] = n('m', 'message', { via: 'template', template, phoneField: 'telefone' });
    expect(check(early)[0]).toContain('ainda não tem o telefone');
  });
  it('resposta guardada depois do card avisa', () => {
    const f = live();
    f.nodes.push(n('q3', 'question', msg('Cidade?')), n('s3', 'setField', { field: 'cidade' }));
    f.edges = [...f.edges.filter((x) => x.id !== 'l>d'), ...['l>q3', 'q3>s3', 's3>d'].map(e)];
    expect(check(f)).toEqual([expect.stringContaining('não aparece no card')]);
  });
});

describe('respostas no card', () => {
  it('usa o nome do campo e deixa de fora o que já tem lugar', () => {
    const f = live();
    expect(answersOf(f, { telefone: '11955550100', faturamento: 'R$ 20 a 40 mil', de_outro_fluxo: 'x' }, { phoneField: 'telefone' })).toEqual({ Faturamento: 'R$ 20 a 40 mil' });
  });
});

const person = (over: Partial<FlowPerson> = {}): FlowPerson => ({
  id: 'P', accountId: 'IG', conversationId: 'u1', platform: 'instagram', username: 'ana', name: 'Ana', phone: null,
  fields: { telefone: '11955550100' }, tagIds: [], lastInboundAt: new Date().toISOString(), optedOut: false, paused: false, ...over,
});
function db(replies: Record<string, unknown>) {
  const calls: { name: string; args: Record<string, never> }[] = [];
  const rpc = vi.fn(async (name: string, args: Record<string, never>) => {
    calls.push({ name, args });
    return replies[name] instanceof Error ? { data: null, error: { message: 'x' } } : { data: replies[name] ?? null, error: null };
  });
  return { client: { rpc } as never, args: (name: string) => calls.filter((c) => c.name === name).map((c) => c.args) };
}
const sent = () => zernioFetch.mock.calls.map(([path, init]) => ({ path, ...JSON.parse(init.body) }));
beforeEach(() => {
  zernioFetch.mockReset();
  zernioFetch.mockImplementation(async () => Response.json({ success: true }));
});

describe('no servidor', () => {
  it('quem responde “2” fica com a faixa, e ela vai para o card', async () => {
    const d = db({
      flow_begin: { status: 'ok', person: person(), first: false, flows: [live()], session: { id: 'S1', flow: live(), nodeId: 'q2', waiting: 'reply', vars: {} } },
      flow_make_lead: 'created',
    });
    await handleInbound(d.client, 'tk', { eventId: 'e', kind: 'message', accountId: 'IG', conversationId: 'u1', platform: 'instagram', username: null, name: null, phone: null, text: '2', payload: null, at: new Date().toISOString() });
    expect(d.args('flow_make_lead')[0]).toMatchObject({ p_data: { answers: { Faturamento: 'R$ 20 a 40 mil' }, phone: '+5511955550100' } });
  });

  const due = () => [{ person: person({ lastInboundAt: '2026-01-01T00:00:00Z' }), session: { id: 'S1', flow: live(), nodeId: 'd', waiting: 'time', vars: {} }, flows: [live()] }];
  it('depois da espera manda o modelo pelo número oficial, com as variáveis', async () => {
    const d = db({ flow_due: due(), flow_may_message: 'ok' });
    await runDue(d.client, 'tk');
    expect(d.args('flow_may_message')[0]).toEqual({ p_token: 'tk', p_person: 'P', p_phone: '+5511955550100' });
    expect(sent()).toEqual([{ path: '/v1/inbox/conversations', accountId: 'WA', participantId: '5511955550100', templateName: 'lembrete', templateLanguage: 'pt_BR', templateParams: ['Ana', '7 de janeiro'] }]);
  });
  it.each([['opted_out'], ['blocked'], ['limit_person'], ['limit_phone'], ['limit_day'], [null], [new Error('sem função')]])('não manda para quem não pode receber: %s', async (answer) => {
    const d = db({ flow_due: due(), flow_may_message: answer });
    await runDue(d.client, 'tk');
    expect(zernioFetch).not.toHaveBeenCalled();
    expect((d.args('flow_commit')[0] as unknown as { p_result: { events: { kind: string }[] } }).p_result.events.some((x) => x.kind === 'failed')).toBe(true);
  });
  it('variável sem valor não manda modelo incompleto', async () => {
    const list = due();
    list[0].person.name = null;
    await runDue(db({ flow_due: list, flow_may_message: 'ok' }).client, 'tk');
    expect(zernioFetch).not.toHaveBeenCalled();
  });
  it('telefone com e sem código do país', () => {
    expect([withCountry('11955550100'), withCountry('5511955550100'), withCountry('+15550100')]).toEqual(['+5511955550100', '+5511955550100', '+15550100']);
  });
});

describe('botão Testar', () => {
  it('percorre a live inteira e mostra as respostas e o modelo', async () => {
    const f = live();
    const names = { stage: () => 'Curso › Novo lead', flow: () => undefined };
    let s = await simSay(f, startSim('instagram', 'IG'), { text: 'live', kind: 'comment' }, names);
    for (const text of ['quero', '11 95555-0100', '2']) s = await simSay(f, s, { text }, names);
    s = await simWait(f, s, names);
    const said = s.lines.map((l) => (l.from === 'robot' ? l.message.text : l.text));
    expect(said).toContain('No card: Faturamento: R$ 20 a 40 mil');
    expect(said).toContain('Olá, Pessoa! A live é dia 7 de janeiro, até lá.');
    expect(said.at(-1)).toBe('Fim do fluxo.');
  });
});

describe('o que a pessoa escreve não vira golpe no modelo', () => {
  it.each([
    ['Ana', 'Ana'], ['Mariana Souza | Harmonização', 'Mariana'], ['Dra. Ana Lima', 'Ana'], ['MARIA CLARA', 'Maria'], ['✨joão✨', 'João'],
    ['𝓜𝓪𝓻𝓲𝓪', 'Maria'], ["D'Ávila", "D'Ávila"], ['', ''], ['   ', ''],
    ['Clique em bit.ly/premio', 'cliente'], ['www.golpe.com', 'cliente'], ['Ligue 11 99999-0000', 'cliente'], ['🔥🔥', 'cliente'], ['A', 'cliente'], ['Aaaaaaaaaaaaaaaaaaaaaaaaa', 'cliente'],
  ])('nome “%s” sai como “%s”', (raw, out) => expect(firstName(raw)).toBe(out));

  it('reconhece link sem confundir com valor nem com ponto no fim', () => {
    expect(['https://x.co', 'veja golpe.com.br', 'bit.ly/a', 'WWW.X.COM'].every(hasLink)).toBe(true);
    expect(['R$ 40.000', 'De manhã. Obrigado', '7 de janeiro', 'Dra. Ana'].some(hasLink)).toBe(false);
  });

  const withField = (type: 'text' | 'email') => {
    const f = live({ via: 'template', phoneField: 'telefone', template: { ...template, params: [{ from: 'name' }, { from: 'field', value: 'resposta' }] } });
    f.nodes.push(n('r', 'setField', { field: 'resposta', fieldType: type }));
    return f;
  };
  const run = async (f: FlowGraph, resposta: string, name = 'Ana Lima') => {
    const p = person({ name, lastInboundAt: '2026-01-01T00:00:00Z', fields: { telefone: '11955550100', resposta } });
    await runDue(db({ flow_due: [{ person: p, session: { id: 'S1', flow: f, nodeId: 'd', waiting: 'time', vars: {} }, flows: [f] }], flow_may_message: 'ok' }).client, 'tk');
    return sent().map((x) => x.templateParams);
  };
  it('resposta com link ou longa demais não sai; e-mail conferido sai', async () => {
    expect(await run(withField('text'), 'entre em golpe.com')).toEqual([]);
    expect(await run(withField('text'), 'x'.repeat(61))).toEqual([]);
    expect(await run(withField('text'), 'de  manhã', 'Oferta em golpe.com')).toEqual([['cliente', 'de manhã']]);
    zernioFetch.mockClear();
    expect(await run(withField('email'), 'ana@exemplo.com')).toEqual([['Ana', 'ana@exemplo.com']]);
  });
});
