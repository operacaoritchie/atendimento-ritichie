import { describe, expect, it, vi } from 'vitest';
import { fieldSlug, parseField } from '@/lib/flows/fields';
import { findEntry, keywordHit, optionPayload } from '@/lib/flows/match';
import { chosenOption, optionTitle, resumeFrom, runFlow, type FlowDeps } from '@/lib/flows/run';
import type { FlowEdge, FlowGraph, FlowInbound, FlowNode, FlowNodeData, FlowPerson, NodeType } from '@/lib/flows/types';
import { validateFlow } from '@/lib/flows/validate';

const NOW = Date.parse('2026-12-24T12:00:00Z');
const F = '11111111-1111-4111-8111-111111111111';
const n = (id: string, type: NodeType, data: FlowNodeData = {}): FlowNode => ({ id, type, data, position: { x: 0, y: 0 } });
const e = (path: string): FlowEdge => {
  const [source, target, sourceHandle] = path.split('>');
  return { id: path, source, target, sourceHandle };
};
const flow = (nodes: FlowNode[], edges: string[], id = F): FlowGraph => ({ id, name: 'Curso', version: 1, nodes, edges: edges.map(e) });
const person = (p: Partial<FlowPerson> = {}): FlowPerson => ({
  id: 'p', accountId: 'IG', conversationId: '1', platform: 'instagram', username: 'ana', name: 'Ana Souza', phone: null,
  fields: {}, tagIds: [], lastInboundAt: new Date(NOW - 60_000).toISOString(), optedOut: false, paused: false, ...p,
});
const deps = (): { [K in keyof FlowDeps]: ReturnType<typeof vi.fn> } & FlowDeps =>
  ({
    now: vi.fn(() => NOW), random: vi.fn(() => 0.5), sleep: vi.fn(async () => {}), send: vi.fn(async () => {}), privateReply: vi.fn(async () => {}),
    commentReply: vi.fn(async () => {}), makeLead: vi.fn(async () => 'created'), follows: vi.fn(async () => null),
  }) as never;
const msg = (text: string) => ({ messages: [{ text }] });
const inbound = (p: Partial<FlowInbound> = {}): FlowInbound => ({
  eventId: 'e', kind: 'message', accountId: 'IG', conversationId: '1', platform: 'instagram', username: 'ana', name: 'Ana', phone: null,
  text: '', payload: null, at: '', ...p,
});
const kinds = (r: { events: { kind: string }[] }) => r.events.filter((x) => x.kind !== 'node').map((x) => x.kind);

const curso = flow(
  [
    n('t', 'trigger', { trigger: 'comment', keywords: [{ value: 'Curso', match: 'contains' }] }),
    n('q', 'question', { ...msg('Oi! Qual é o seu WhatsApp?'), amount: 2, unit: 'hours' }),
    n('f', 'setField', { field: 'telefone', fieldType: 'phone' }),
    n('bad', 'message', msg('Não entendi o número.')),
    n('g', 'tag', { tagId: 'T1' }),
    n('l', 'lead', { stageId: 'S', phoneField: 'telefone' }),
    n('ok', 'message', msg('Recebemos o seu contato')),
    n('late', 'message', msg('Ainda por aí?')),
  ],
  ['t>q', 'q>f', 'f>g', 'f>bad>invalid', 'bad>q', 'g>l', 'l>ok', 'q>late>timeout'],
);

describe('campos', () => {
  it('nome vira código', () => {
    expect(fieldSlug('Telefone (vaga)')).toBe('telefone_vaga');
  });
  it.each([
    ['phone', '(31) 97777-0001', '31977770001'], ['phone', 'oi', null], ['phone', '123', null],
    ['email', ' Ana@X.com ', 'ana@x.com'], ['email', 'ana@x', null],
    ['cpf', '529.982.247-25', '52998224725'], ['cpf', '111.111.111-11', null],
    ['number', '1.500,50', '1500.50'], ['number', 'mil', null], ['text', '  ', null],
  ] as const)('%s: %s → %s', (type, raw, out) => expect(parseField(type, raw)).toBe(out));
});

describe('por onde entra', () => {
  it('palavra-chave ignora acento e maiúscula e não casa no meio de outra palavra', () => {
    const k = (value: string, match: 'contains' | 'exact' | 'startsWith' = 'contains') => ({ keywords: [{ value, match }] });
    expect(keywordHit(k('preço'), 'Qual o PRECO?')).toBe(true);
    expect(keywordHit(k('sim'), 'foi simples')).toBe(false);
    expect(keywordHit(k('sim', 'exact'), 'acho que sim')).toBe(false);
    expect(keywordHit(k('quero', 'startsWith'), 'Quero sim')).toBe(true);
    expect(keywordHit(k(' '), 'x')).toBe(false);
  });
  it('comentário e Direct não se misturam', () => {
    expect(findEntry([curso], inbound({ kind: 'comment', text: 'CURSO' }), false)?.nodeId).toBe('t');
    expect(findEntry([curso], inbound({ text: 'CURSO' }), false)).toBeNull();
  });
  it('palavra-chave vence primeira mensagem, que vence qualquer mensagem; e respeita a conta', () => {
    const f = (id: string, data: FlowNodeData) => flow([n('t', 'trigger', data)], [], id);
    const list = [f('any', { trigger: 'any' }), f('first', { trigger: 'first' }), f('key', { trigger: 'keyword', keywords: [{ value: 'oi', match: 'exact' }] })];
    expect(findEntry(list, inbound({ text: 'oi' }), true)?.flow.id).toBe('key');
    expect(findEntry(list, inbound({ text: 'bom dia' }), true)?.flow.id).toBe('first');
    expect(findEntry(list, inbound({ text: 'bom dia' }), false)?.flow.id).toBe('any');
    expect(findEntry([f('any', { trigger: 'any', accountId: 'WA' })], inbound({ text: 'x' }), false)).toBeNull();
  });
  it('botão tocado leva ao bloco dele, mesmo dias depois; código estranho é ignorado', () => {
    expect(findEntry([curso], inbound({ payload: optionPayload(F, 'q', 'a') }), false)).toMatchObject({ nodeId: 'q', handle: 'opt:a' });
    expect(findEntry([curso], inbound({ payload: optionPayload(F, 'sumiu', 'a') }), false)).toBeNull();
    expect(findEntry([curso], inbound({ payload: 'QUALQUER' }), false)).toBeNull();
  });
});

describe('o caminho completo do curso', () => {
  const start = (d: FlowDeps, p = person({ lastInboundAt: null })) =>
    runFlow({ flow: curso, person: p, vars: { comentario_id: 'c1', post_id: 'post' }, start: curso.nodes[1], started: true, deps: d });

  it('quem comentou recebe uma resposta por Direct e o fluxo espera com prazo', async () => {
    const d = deps();
    const r = await start(d);
    expect(d.privateReply).toHaveBeenCalledWith({ commentId: 'c1', postId: 'post' }, { text: 'Oi! Qual é o seu WhatsApp?' });
    expect(d.send).not.toHaveBeenCalled();
    expect(r.wait).toEqual({ nodeId: 'q', waiting: 'reply', wakeAt: '2026-12-24T14:00:00.000Z' });
    expect(kinds(r)).toEqual(['started', 'sent']);
  });
  it('só uma resposta por comentário: a segunda mensagem fica retida até a pessoa escrever', async () => {
    const d = deps();
    const two = flow([n('t', 'trigger'), n('a', 'message', { messages: [{ text: '1' }, { text: '2' }] })], ['t>a']);
    const r = await runFlow({ flow: two, person: person({ lastInboundAt: null }), vars: { comentario_id: 'c', post_id: 'x' }, start: two.nodes[1], deps: d });
    expect(d.privateReply).toHaveBeenCalledTimes(1);
    expect(kinds(r)).toEqual(['sent', 'blocked_window', 'finished']);
  });
  it('telefone certo: guarda, etiqueta, cria o lead e confirma', async () => {
    const d = deps();
    const back = resumeFrom(curso, { nodeId: 'q', waiting: 'reply' }, { text: '(31) 97777-0001' })!;
    const r = await runFlow({ flow: curso, person: person(), vars: { mensagem: '(31) 97777-0001' }, start: back.start, deps: d });
    expect(r.fields).toEqual({ telefone: '31977770001' });
    expect(r.tagIds).toEqual(['T1']);
    expect(d.makeLead).toHaveBeenCalledWith(expect.objectContaining({ phone: '31977770001' }));
    expect(d.send).toHaveBeenCalledWith({ text: 'Recebemos o seu contato' });
    expect(kinds(r)).toEqual(['lead', 'sent', 'finished']);
  });
  it('resposta que não é telefone: avisa e pergunta de novo, sem criar lead', async () => {
    const d = deps();
    const r = await runFlow({ flow: curso, person: person(), vars: { mensagem: 'oi' }, start: curso.nodes[2], deps: d });
    expect(d.send.mock.calls.map((c) => c[0].text)).toEqual(['Não entendi o número.', 'Oi! Qual é o seu WhatsApp?']);
    expect(d.makeLead).not.toHaveBeenCalled();
    expect(r.wait?.nodeId).toBe('q');
    expect(kinds(r)).toContain('invalid');
  });
  it('não respondeu no prazo: segue a saída do prazo', () => {
    expect(resumeFrom(curso, { nodeId: 'q', waiting: 'reply' }, null)).toMatchObject({ start: { id: 'late' }, timedOut: true });
  });
  it('bloco que sumiu da versão encerra em vez de travar', () => {
    expect(resumeFrom(curso, { nodeId: 'zz', waiting: 'reply' }, { text: 'x' })).toEqual({ start: null, timedOut: false });
  });
});

describe('botões', () => {
  const menu = flow(
    [
      n('t', 'trigger'), n('m', 'message', { ...msg('Escolha'), options: [{ id: 'a', title: 'Quero saber' }, { id: 'b', title: 'Agora não' }, { id: 'c', title: 'Site', url: 'https://x.com' }] }),
      n('sim', 'message', msg('Legal')), n('nao', 'message', msg('Tudo bem')),
    ],
    ['t>m', 'm>sim>opt:a', 'm>nao>opt:b'],
  );
  it('manda os botões com código próprio e espera a escolha', async () => {
    const d = deps();
    const r = await runFlow({ flow: menu, person: person(), vars: {}, start: menu.nodes[1], deps: d });
    expect(d.send.mock.calls[0][0].buttons).toEqual([
      { title: 'Quero saber', payload: optionPayload(F, 'm', 'a') }, { title: 'Agora não', payload: optionPayload(F, 'm', 'b') }, { title: 'Site', url: 'https://x.com' },
    ]);
    expect(r.wait).toEqual({ nodeId: 'm', waiting: 'reply', wakeAt: null });
  });
  it.each([['quero saber', 'sim'], ['2', 'nao'], ['AGORA NAO', 'nao']])('escrever "%s" vale como tocar', (text, id) => {
    expect(resumeFrom(menu, { nodeId: 'm', waiting: 'reply' }, { text })?.start?.id).toBe(id);
  });
  it('outra resposta sem saída própria: continua esperando o botão', () => {
    expect(resumeFrom(menu, { nodeId: 'm', waiting: 'reply' }, { text: 'quanto custa?' })).toBeNull();
  });
});

describe('outros blocos', () => {
  const run = (nodes: FlowNode[], edges: string[], p = person(), d = deps(), vars = {}) => {
    const f = flow(nodes, edges);
    return runFlow({ flow: f, person: p, vars, start: f.nodes[0], deps: d }).then((r) => ({ r, d }));
  };
  it('condição lê etiqueta, campo e mensagem', async () => {
    const go = async (data: FlowNodeData, p = person()) =>
      (await run([n('c', 'condition', data), n('s', 'message', msg('sim')), n('x', 'message', msg('nao'))], ['c>s>true', 'c>x>false'], p, deps(), { mensagem: 'Quero o Preço' })).d.send.mock.calls[0][0].text;
    expect(await go({ conditions: [{ field: 'tag', op: 'equals', value: 'T1' }] }, person({ tagIds: ['T1'] }))).toBe('sim');
    expect(await go({ conditions: [{ field: 'tag', op: 'notEquals', value: 'T1' }] }, person({ tagIds: ['T1'] }))).toBe('nao');
    expect(await go({ conditions: [{ field: 'message', op: 'contains', value: 'preco' }] })).toBe('sim');
    expect(await go({ logic: 'or', conditions: [{ field: 'field:cidade', op: 'exists', value: '' }, { field: 'platform', op: 'equals', value: 'instagram' }] })).toBe('sim');
    expect(await go({ conditions: [{ field: 'field:cidade', op: 'exists', value: '' }] })).toBe('nao');
  });
  it.each([
    [true, 'equals', 'sim'], [false, 'equals', 'nao'], [null, 'equals', 'sim'],
    [true, 'notEquals', 'nao'], [false, 'notEquals', 'sim'], [null, 'notEquals', 'nao'],
  ] as const)('segue a conta: %s com %s vai pelo %s (sem saber, vale como quem segue)', async (answer, op, out) => {
    const d = deps();
    d.follows.mockResolvedValue(answer);
    await run([n('c', 'condition', { conditions: [{ field: 'follows', op, value: '' }] }), n('s', 'message', msg('sim')), n('x', 'message', msg('nao'))], ['c>s>true', 'c>x>false'], person(), d);
    expect(d.send.mock.calls[0][0].text).toBe(out);
  });
  it('só pergunta à Zernio se a pessoa segue quando alguma regra pede', async () => {
    const d = deps();
    await run([n('c', 'condition', { conditions: [{ field: 'platform', op: 'equals', value: 'instagram' }] })], [], person(), d);
    expect(d.follows).not.toHaveBeenCalled();
  });
  it('espera curta roda na hora; a longa vai para o relógio', async () => {
    const short = await run([n('d', 'delay', { amount: 5, unit: 'seconds' }), n('m', 'message', msg('oi'))], ['d>m']);
    expect(short.d.sleep).toHaveBeenCalledWith(5000);
    expect(short.d.send).toHaveBeenCalled();
    const long = await run([n('d', 'delay', { amount: 1, unit: 'days' }), n('m', 'message', msg('oi'))], ['d>m']);
    expect(long.r.wait).toEqual({ nodeId: 'd', waiting: 'time', wakeAt: '2026-12-25T12:00:00.000Z' });
  });
  it('fora das 24 h não manda e registra o motivo', async () => {
    const { r, d } = await run([n('m', 'message', msg('oi'))], [], person({ lastInboundAt: '2026-12-23T11:00:00Z' }));
    expect(d.send).not.toHaveBeenCalled();
    expect(kinds(r)).toEqual(['blocked_window', 'finished']);
  });
  it('falha de envio não derruba o resto do fluxo', async () => {
    const d = deps();
    d.send.mockRejectedValueOnce(new Error('Zernio 500'));
    const { r } = await run([n('m', 'message', msg('oi')), n('l', 'lead', { stageId: 'S' })], ['m>l'], person(), d);
    expect(d.makeLead).toHaveBeenCalled();
    expect(r.events.find((x) => x.kind === 'failed')?.detail).toBe('Zernio 500');
  });
  it('teste A/B respeita os pesos', async () => {
    const pick = async (x: number) => {
      const d = deps();
      d.random.mockReturnValue(x);
      return (await run([n('s', 'split', { paths: [{ id: 'a', name: 'A', weight: 30 }, { id: 'b', name: 'B', weight: 70 }] }), n('m', 'message', msg('A')), n('k', 'message', msg('B'))], ['s>m>path:a', 's>k>path:b'], person(), d)).d.send.mock.calls[0][0].text;
    };
    expect([await pick(0.1), await pick(0.29), await pick(0.31), await pick(0.999)]).toEqual(['A', 'A', 'B', 'B']);
  });
  it('volta sem espera para sozinha', async () => {
    const { r } = await run([n('a', 'tag', { tagId: 'T' }), n('b', 'tag', { tagId: 'T' })], ['a>b', 'b>a']);
    expect(kinds(r)).toEqual(['failed']);
  });
  it('chamar atendente encerra e pausa o robô', async () => {
    const { r, d } = await run([n('h', 'handoff'), n('m', 'message', msg('x'))], ['h>m']);
    expect(r.handoff).toBe(true);
    expect(d.send).not.toHaveBeenCalled();
  });
  it('chamar atendente com os botões valendo avisa a equipe e não pausa', async () => {
    const { r } = await run([n('h', 'handoff', { keepButtons: true }), n('m', 'message', msg('x'))], ['h>m']);
    expect(r).toMatchObject({ handoff: false, callTeam: true, wait: null });
    expect(kinds(r)).toEqual(['handoff']);
  });
  it('prazo que vence à noite espera até as 8h', async () => {
    const d = deps();
    const night = Date.parse('2026-12-24T23:00:00Z'); // 20h em Brasília
    d.now.mockReturnValue(night);
    const { r } = await run([n('q', 'question', { ...msg('Oi?'), amount: 2, unit: 'hours' })], [], person({ lastInboundAt: new Date(night).toISOString() }), d);
    expect(r.wait?.wakeAt).toBe('2026-12-25T11:00:00.000Z');
  });
});

describe('botão com só a saída “Outra resposta” ligada', () => {
  const f = flow([n('t', 'trigger'), n('m', 'message', { ...msg('Escolha'), options: [{ id: 'a', title: 'Quero' }] }), n('x', 'message', msg('Depois'))], ['t>m', 'm>x']);
  it('espera a pessoa em vez de mandar a próxima mensagem na hora', async () => {
    const d = deps();
    const r = await runFlow({ flow: f, person: person(), vars: {}, start: f.nodes[1], deps: d });
    expect(d.send).toHaveBeenCalledTimes(1);
    expect(r.wait).toEqual({ nodeId: 'm', waiting: 'reply', wakeAt: null });
    expect(resumeFrom(f, { nodeId: 'm', waiting: 'reply' }, { text: 'Quero' })?.start?.id).toBe('x');
  });
  it('sem nenhuma ligação, ou só com botão de link, não fica esperando', async () => {
    const last = await runFlow({ flow: { ...f, edges: [e('t>m')] }, person: person(), vars: {}, start: f.nodes[1], deps: deps() });
    expect(last.wait).toBeNull();
    const link = flow([n('t', 'trigger'), n('m', 'message', { ...msg('Veja'), options: [{ id: 'a', title: 'Site', url: 'https://x.com' }] }), n('x', 'message', msg('Depois'))], ['t>m', 'm>x']);
    const d = deps();
    await runFlow({ flow: link, person: person(), vars: {}, start: link.nodes[1], deps: d });
    expect(d.send).toHaveBeenCalledTimes(2);
  });
});

describe('mídia', () => {
  const photo = { mediaUrl: 'https://x.com/a.jpg', mediaType: 'image' as const };
  const f = (data: FlowNodeData) => flow([n('t', 'trigger'), n('m', 'message', data)], ['t>m']);
  const go = async (data: FlowNodeData, p = person(), vars = {}) => {
    const d = deps();
    const r = await runFlow({ flow: f(data), person: p, vars, start: f(data).nodes[1], deps: d });
    return { d, r };
  };
  it('no Instagram a mídia sai antes, e o texto com os botões logo depois', async () => {
    const { d } = await go({ messages: [{ text: 'Olha', ...photo }], options: [{ id: 'a', title: 'Site', url: 'https://x.com' }] });
    expect(d.send.mock.calls.map((c) => c[0])).toEqual([photo, { text: 'Olha', buttons: [{ title: 'Site', url: 'https://x.com' }] }]);
  });
  it('no WhatsApp a legenda vai junto; com botão, separa', async () => {
    const wa = person({ platform: 'whatsapp' });
    expect((await go({ messages: [{ text: 'Olha', ...photo }] }, wa)).d.send.mock.calls).toEqual([[{ text: 'Olha', ...photo }]]);
    expect((await go({ messages: [{ text: 'Olha', ...photo }], options: [{ id: 'a', title: 'Sim' }] }, wa)).d.send).toHaveBeenCalledTimes(2);
  });
  it('quem só comentou recebe o texto; a mídia não gasta a única resposta', async () => {
    const { d, r } = await go({ messages: [{ text: 'Olha', ...photo }] }, person({ lastInboundAt: null }), { comentario_id: 'c', post_id: 'p' });
    expect(d.privateReply).toHaveBeenCalledTimes(1);
    expect(d.privateReply.mock.calls[0][1]).toEqual({ text: 'Olha' });
    expect(r.events.find((x) => x.kind === 'failed')?.detail).toContain('mídia');
  });
});

describe('botão respondido por escrito', () => {
  const pick = (titles: string[], said: string) => {
    const id = chosenOption({ options: titles.map((title, i) => ({ id: String(i), title })) }, said);
    return id === null ? null : titles[Number(id)];
  };
  it('entende parte do nome e o nome no meio da frase', () => {
    for (const said of ['sim', 'Quero', 'SIM!', 'quero sim, por favor', '1']) expect(pick(['Quero sim', 'Agora não'], said), said).toBe('Quero sim');
    for (const said of ['não', 'agora não, obrigado']) expect(pick(['Quero sim', 'Agora não'], said), said).toBe('Agora não');
  });
  it('na dúvida não escolhe', () => {
    expect(pick(['Quero saber', 'Quero agendar'], 'quero')).toBeNull();
    expect(pick(['Quero'], 'não quero')).toBeNull();
    expect(pick(['Quero sim'], 'quanto custa?')).toBeNull();
    expect(pick(['Quero sim'], '👍')).toBeNull();
  });
});

describe('frase que contém o nome de um botão', () => {
  const ask = (...titles: string[]) => n('q', 'question', { ...msg('?'), options: titles.map((title, i) => ({ id: `o${i}`, title })) });
  const text = n('t', 'condition', { conditions: [] });
  const go = (f: FlowGraph, said: string) => ({ to: resumeFrom(f, { nodeId: 'q', waiting: 'reply' }, { text: said })?.start?.id ?? null, title: optionTitle(f, 'q', said) });
  const areas = flow([ask('Lábios', 'Rugas', 'Outra área'), n('a', 'message'), text], ['q>a>opt:o0', 'q>a>opt:o1', 'q>a>opt:o2', 'q>t']);
  const horas = flow([ask('9h', '13h', '17h'), n('a', 'message'), text], ['q>a>opt:o0', 'q>a>opt:o1', 'q>a>opt:o2', 'q>t']);
  const reserva = flow([ask('Quero reservar', 'Preciso pensar', 'Tenho uma dúvida'), n('a', 'message'), text], ['q>a>opt:o0', 'q>a>opt:o1', 'q>a>opt:o2', 'q>t']);

  it('com outro assunto junto, a frase inteira segue para “Outra resposta”', () => {
    for (const [f, said] of [
      [areas, 'fiz os lábios ontem e está roxo'], [areas, 'estou com muita dor nas rugas que apliquei'], [horas, 'às 13h comecei a ficar com febre'],
      [horas, '17h não consigo'], [reserva, 'quero reservar mas estou grávida'], [reserva, 'tenho uma dúvida, estou com muita dor'],
    ] as const) expect(go(f, said), said).toEqual({ to: 't', title: null });
  });
  it('só com palavras de ligação, continua valendo como o botão', () => {
    for (const [f, said, title] of [
      [horas, '13h', '13h'], [horas, 'às 13h, por favor', '13h'], [horas, 'pode ser 9h', '9h'], [horas, 'prefiro o horário das 17h', '17h'], [horas, '2', '13h'], [horas, '13h está ótimo', '13h'],
      [areas, 'os lábios', 'Lábios'], [areas, 'quero lábios', 'Lábios'], [areas, 'RUGAS!', 'Rugas'],
      [reserva, 'sim, quero reservar', 'Quero reservar'], [reserva, 'eu quero reservar, obrigada', 'Quero reservar'], [reserva, 'reservar', 'Quero reservar'],
    ] as const) expect(go(f, said), said).toEqual({ to: 'a', title });
  });
  it('dois botões na mesma frase: nenhum', () => {
    expect(go(areas, 'lábios e rugas')).toEqual({ to: 't', title: null });
  });
  it('sem saída para texto, ou com a mesma saída dos botões, vale o nome no meio da frase: ninguém fica sem resposta', () => {
    const presa = flow([ask('Curso', 'Agenda'), n('a', 'message')], ['q>a>opt:o0', 'q>a>opt:o1']);
    expect(go(presa, 'queria saber mais do curso de vocês')).toEqual({ to: 'a', title: 'Curso' });
    const guarda = flow([ask('Até R$ 20 mil', 'R$ 20 a 40 mil'), n('a', 'setField', { field: 'x' })], ['q>a>opt:o0', 'q>a>opt:o1', 'q>a']);
    expect(go(guarda, 'hoje eu faturo R$ 20 a 40 mil por mês')).toEqual({ to: 'a', title: 'R$ 20 a 40 mil' });
  });
});

describe('conferência antes de publicar', () => {
  const known = { stageIds: new Set(['S']), tagIds: new Set(['T1']), liveFlows: [], accounts: [{ id: 'IG', platform: 'instagram' }, { id: 'WA', platform: 'whatsapp' }] };
  const check = (nodes: FlowNode[], edges: string[], k = known) => validateFlow(nodes, edges.map(e), k, F);
  const errors = (l: ReturnType<typeof check>) => l.filter((i) => i.level === 'error').map((i) => i.message);
  it('segunda mensagem sem resposta no meio: avisa que não sai para quem só comentou', () => {
    const list = check(curso.nodes, curso.edges.map((x) => x.id));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ level: 'warning', nodeId: 'late' });
  });
  it('botão sem destino e resposta escrita sem saída viram aviso', () => {
    const nodes = [n('t', 'trigger', { trigger: 'keyword', keywords: [{ value: 'oi', match: 'exact' }] }), n('m', 'message', { ...msg('Escolha'), options: [{ id: 'a', title: 'Sim' }, { id: 'b', title: 'Não' }] }), n('x', 'message', msg('x'))];
    expect(check(nodes, ['t>m', 'm>x>opt:a']).map((i) => i.message)).toEqual([expect.stringContaining('“Não” não leva'), expect.stringContaining('fica sem resposta')]);
    expect(check(nodes, ['t>m', 'm>x>opt:a', 'm>x>opt:b', 'm>x'])).toEqual([]);
  });
  it('texto com botão no Instagram: até 640 letras, e nunca vazio', () => {
    const nodes = (text: string, accountId = 'IG') => [
      n('t', 'trigger', { trigger: 'keyword', accountId, keywords: [{ value: 'oi', match: 'exact' }] }),
      n('m', 'message', { messages: [{ text, mediaUrl: 'https://x.com/a.jpg' }], options: [{ id: 'a', title: 'Site', url: 'https://x.com' }] }),
    ];
    expect(errors(check(nodes('a'.repeat(641)), ['t>m']))).toEqual([expect.stringContaining('640')]);
    expect(errors(check(nodes('a'.repeat(641), 'WA'), ['t>m']))).toEqual([]);
    expect(errors(check(nodes(''), ['t>m']))).toEqual([expect.stringContaining('precisa de um texto')]);
    expect(check(nodes('oi'), ['t>m'])).toEqual([]);
  });
  it('mídia na primeira mensagem de quem comentou: avisa que não chega', () => {
    const list = check([n('t', 'trigger', { trigger: 'comment', accountId: 'IG', keywords: [{ value: 'oi', match: 'exact' }] }), n('m', 'message', { messages: [{ text: 'Olha', mediaUrl: 'https://x.com/a.jpg' }] })], ['t>m']);
    expect(list).toEqual([expect.objectContaining({ level: 'warning', nodeId: 'm', message: expect.stringContaining('mídia') })]);
  });
  it('condição sem valor não passa', () => {
    const c = (op: 'contains' | 'exists') => check([n('t', 'trigger', { trigger: 'keyword', keywords: [{ value: 'oi', match: 'exact' }] }), n('c', 'condition', { conditions: [{ field: 'message', op, value: ' ' }] })], ['t>c']);
    expect(errors(c('contains'))).toEqual(['“Condição” tem uma regra sem valor.']);
    expect(c('exists')).toEqual([]);
  });
  it('mensagem no privado depois de 24 horas não publica e aponta o modelo do WhatsApp', () => {
    const nodes = [n('t', 'trigger', { trigger: 'keyword', keywords: [{ value: 'oi', match: 'exact' }] }), n('d', 'delay', { amount: 1, unit: 'days' }), n('m', 'message', msg('Lembrete'))];
    expect(errors(check(nodes, ['t>d', 'd>m']))).toEqual([expect.stringContaining('Troque para Modelo do WhatsApp')]);
    expect(check([nodes[0], { ...nodes[1], data: { amount: 23, unit: 'hours' } }, nodes[2]], ['t>d', 'd>m'])).toEqual([]);
  });
  it('aponta o que falta, com o bloco', () => {
    const list = check([n('t', 'trigger', { trigger: 'keyword' }), n('m', 'message'), n('l', 'lead'), n('solto', 'message', msg('x'))], ['t>m', 'm>l']);
    expect(errors(list)).toEqual(['Escreva a palavra que começa o fluxo.', '“Mensagem” está sem texto.', 'Escolha o funil e a etapa do lead.']);
    expect(list.find((i) => i.level === 'warning')).toMatchObject({ nodeId: 'solto' });
  });
  it('volta sem pergunta é erro; com pergunta não', () => {
    const loop = [n('t', 'trigger', { trigger: 'any', accountId: 'IG' }), n('a', 'message', msg('1')), n('b', 'message', msg('2'))];
    expect(errors(check(loop, ['t>a', 'a>b', 'b>a']))).toEqual([expect.stringContaining('dá voltas')]);
    loop[2] = n('b', 'question', msg('2'));
    expect(errors(check(loop, ['t>a', 'a>b', 'b>a']))).toEqual([]);
  });
  it('avisa quando outro fluxo no ar usa a mesma palavra e quando o WhatsApp de anúncio seria atingido', () => {
    const other = { id: 'o', name: 'Preços', nodes: [n('t', 'trigger', { trigger: 'keyword', keywords: [{ value: 'PREÇO', match: 'exact' }] })] };
    const mine = [n('t', 'trigger', { trigger: 'keyword', keywords: [{ value: 'preco', match: 'contains' }] }), n('m', 'message', msg('x'))];
    expect(check(mine, ['t>m'], { ...known, liveFlows: [other] as never })[0].message).toContain('“Preços”');
    expect(check([n('t', 'trigger', { trigger: 'any' }), mine[1]], ['t>m'])[0].message).toContain('anúncio');
    expect(errors(check([n('t', 'trigger', { trigger: 'comment', accountId: 'WA' }), mine[1]], ['t>m']))).toEqual([expect.stringContaining('não tem comentários')]);
  });
});
