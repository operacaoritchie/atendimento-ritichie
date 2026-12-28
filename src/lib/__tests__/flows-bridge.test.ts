import { beforeEach, describe, expect, it, vi } from 'vitest';

const zernioFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/zernio', () => ({ zernioFetch }));
const pushToTeam = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/push-team', () => ({ pushToTeam }));

import { newCode, readCode, readyText, saidYes, waLink, waNumber } from '@/lib/flows/bridge';
import { fillText } from '@/lib/flows/fields';
import { channelsAt, momentsOf } from '@/lib/flows/moment';
import { simArrive, simSay, simWait, startSim, type SimState } from '@/lib/flows/simulate';
import type { FlowGraph, FlowInbound, FlowNode, FlowPerson } from '@/lib/flows/types';
import { validateFlow, type FlowKnown } from '@/lib/flows/validate';
import { handleInbound, linkBridge, runDue } from '@/lib/server/flows';

const F = '00000000-0000-4000-8000-000000000001';
const node = (id: string, type: FlowNode['type'], data: FlowNode['data'] = {}): FlowNode => ({ id, type, position: { x: 0, y: 0 }, data });
const link = (source: string, target: string, sourceHandle: string | null = null) => ({ id: `${source}-${target}`, source, target, sourceHandle });
const flow = (data: FlowNode['data'] = {}): FlowGraph => ({
  id: F, name: 'Modelo', version: 4,
  nodes: [
    node('t', 'trigger', { trigger: 'keyword', accountId: 'IG', keywords: [{ value: 'modelo', match: 'contains' }] }),
    node('q', 'question', { messages: [{ text: 'Qual o seu WhatsApp?' }] }),
    node('s', 'setField', { field: 'telefone', fieldType: 'phone' }),
    node('w', 'whatsapp', { text: 'Toque no botão 👇', buttonText: 'Abrir o WhatsApp', waNumber: '(11) 4916-8182', waText: 'Vim pelo Instagram.', phoneField: 'telefone', amount: 2, unit: 'hours', ...data }),
    node('ok', 'question', { messages: [{ text: 'Sua reserva está certa?' }], options: [{ id: 'sim', title: 'Confirmar' }] }),
    node('fim', 'handoff'),
    node('nao', 'message', { messages: [{ text: 'Ainda quer a vaga?' }] }),
  ],
  edges: [link('t', 'q'), link('q', 's'), link('s', 'w'), link('w', 'ok'), link('w', 'nao', 'timeout'), link('ok', 'fim', 'opt:sim')],
});
const names = { stage: () => undefined, flow: () => undefined };

describe('código', () => {
  it('tem 8 letras que não se confundem e volta inteiro do texto pronto', () => {
    for (let i = 0; i < 200; i++) {
      const code = newCode();
      expect(code).toMatch(/^[2-9A-HJKMNP-Z]{8}$/);
      expect(readCode(readyText('Oi!', code))).toBe(code);
    }
  });
  it('aceita minúscula, traço comprido e texto em volta', () => {
    expect(readCode('oi código: 7k2m–9qxd obrigada')).toBe('7K2M9QXD');
    expect(readCode('7K2M-9QXD')).toBe('7K2M9QXD');
  });
  it('telefone, data e palavra comum não são código', () => {
    for (const t of ['(11) 98888-7777', '98888-7777', '16/01', 'guarda-chuva', 'quero confirmar', '']) expect(readCode(t)).toBeNull();
  });
  it('número com ou sem 55, e link com o texto', () => {
    expect(waNumber('(11) 4916-8182')).toBe('551149168182');
    expect(waNumber('+55 11 94916-8182')).toBe('5511949168182');
    expect(waNumber('4916')).toBeNull();
    expect(waLink('551149168182', 'Oi & tchau')).toBe('https://wa.me/551149168182?text=Oi%20%26%20tchau');
  });
  it('só o sim confirma', () => {
    for (const t of ['Sim, fui eu', 'sim', 'Fui eu sim', '1']) expect(saidYes(t)).toBe(true);
    for (const t of ['Não fui eu', 'não', 'quem é?', 'nao fui eu nao', '2', '']) expect(saidYes(t)).toBe(false);
  });
});

describe('repetir a resposta no texto', () => {
  const f = { nome_completo: 'ANA PAULA Souza', dia: 'Sábado, 16/01', ruim: 'veja golpe.com', longo: 'x'.repeat(90) };
  it('troca pelo que a pessoa respondeu e usa só o primeiro nome', () => {
    expect(fillText('Oi, {{nome}}! Dia: {{ dia }}.', f, 'Perfil')).toBe('Oi, Ana! Dia: Sábado, 16/01.');
    expect(fillText('Oi, {{nome}}!', {}, 'Bia')).toBe('Oi, Bia!');
  });
  it('sem valor, com link ou nome que não é nome, o espaço some', () => {
    expect(fillText('Oi, {{nome}}!\nDia: {{outro}}', {}, null)).toBe('Oi!\nDia:');
    expect(fillText('Oi, {{nome}}! {{ruim}}', f && { ruim: f.ruim }, 'studio.com')).toBe('Oi!');
    expect(fillText('{{longo}}', f, null)).toHaveLength(60);
  });
  it('a conferência barra campo que o fluxo não guardou', () => {
    const x = flow({ text: 'Dia {{dia}}, {{nome}}' });
    expect(validateFlow(x.nodes, x.edges, { stageIds: new Set(), tagIds: new Set(), liveFlows: [], accounts: [] }, F).map((i) => i.message).join()).toContain('repete {{dia}}');
    const y = flow({ text: 'Seu número: {{telefone}}' });
    expect(validateFlow(y.nodes, y.edges, { stageIds: new Set(), tagIds: new Set(), liveFlows: [], accounts: [] }, F).map((i) => i.message).join()).not.toContain('repete');
  });
});

describe('ensaio', () => {
  const upToButton = async (f = flow()) => {
    let s: SimState = startSim('instagram', 'IG');
    s = await simSay(f, s, { text: 'modelo' }, names);
    return simSay(f, s, { text: '85 99999-8888' }, names);
  };
  const last = (s: SimState) => s.lines.at(-1);

  it('manda o botão com o código e espera; quem chega continua no WhatsApp com as respostas', async () => {
    const f = flow();
    let s = await upToButton(f);
    const button = s.lines.find((l) => l.from === 'robot' && l.message.buttons?.length);
    expect(button).toMatchObject({ message: { text: 'Toque no botão 👇', buttons: [{ title: 'Abrir o WhatsApp' }] } });
    expect(decodeURIComponent((button as never as { message: { buttons: { url: string }[] } }).message.buttons[0].url)).toContain('Código: TEST-E234');
    expect(s.wait).toMatchObject({ nodeId: 'w', waiting: 'time' });
    s = await simArrive(f, s, true, names);
    expect(last(s)).toMatchObject({ on: 'whatsapp', message: { text: 'Sua reserva está certa?' } });
    expect(s.person).toMatchObject({ platform: 'whatsapp', fields: { telefone: '85999998888' } });
    s = await simSay(f, s, { text: 'Confirmar' }, names);
    expect(last(s)).toEqual({ from: 'note', text: 'O robô para e a conversa fica com a equipe.' });
  });
  it('escrever no Instagram durante a espera não conta como chegada', async () => {
    const f = flow();
    const s = await simSay(f, await upToButton(f), { text: 'já vou' }, names);
    expect(last(s)).toMatchObject({ from: 'note', text: expect.stringContaining('A equipe é avisada') });
    expect(s.wait).toMatchObject({ nodeId: 'w' });
  });
  it('sem o código, só continua depois do sim', async () => {
    const f = flow();
    const asked = await simArrive(f, await upToButton(f), false, names);
    expect(last(asked)).toMatchObject({ on: 'whatsapp', message: { text: expect.stringContaining('Foi você?') } });
    expect(last(await simSay(f, asked, { text: 'Sim, fui eu' }, names))).toMatchObject({ message: { text: 'Sua reserva está certa?' } });
    const no = await simSay(f, asked, { text: 'Não fui eu' }, names);
    expect(no.person.paused).toBe(true);
    expect(no.lines.some((l) => l.from === 'robot' && l.message.text === 'Sua reserva está certa?')).toBe(false);
  });
  it('no prazo sai pelo “Não chegou”, e ainda dá para chegar depois', async () => {
    const f = flow();
    const late = await simWait(f, await upToButton(f), names);
    expect(late.lines.some((l) => l.from === 'robot' && l.message.text === 'Ainda quer a vaga?')).toBe(true);
    expect(late.visited).not.toContain('ok');
    expect(last(await simArrive(f, late, true, names))).toMatchObject({ message: { text: 'Sua reserva está certa?' } });
  });
});

describe('conferência e canais', () => {
  const known: FlowKnown = { stageIds: new Set(), tagIds: new Set(), liveFlows: [], accounts: [{ id: 'IG', platform: 'instagram' }, { id: 'WA', platform: 'whatsapp' }] };
  const says = (f: FlowGraph, k = known) => validateFlow(f.nodes, f.edges, k, F).map((i) => i.message).join('\n');
  it('o bloco completo passa sem erro', () => {
    expect(validateFlow(flow().nodes, flow().edges, known, F).filter((i) => i.nodeId === 'w')).toEqual([]);
  });
  it('cobra número, prazo de até 24 horas e telefone que o fluxo guardou', () => {
    expect(says(flow({ waNumber: '123' }))).toContain('escreva o número do WhatsApp com DDD');
    expect(says(flow({ amount: 2, unit: 'days' }))).toContain('até 24 horas');
    expect(says(flow({ amount: undefined }))).toContain('até 24 horas');
    expect(says(flow({ phoneField: 'outro' }))).toContain('ainda não guardou');
    expect(says({ ...flow(), edges: flow().edges.filter((e) => e.id !== 'w-ok') })).toContain('ligue a saída “Chegou”');
  });
  it('avisa quando o texto pronto aciona outro fluxo do WhatsApp', () => {
    const other = { id: 'x', name: 'Outro', nodes: [node('t', 'trigger', { trigger: 'keyword', accountId: 'WA', keywords: [{ value: 'instagram', match: 'contains' }] })] };
    expect(says(flow(), { ...known, liveFlows: [other] })).toContain('começa o fluxo “Outro”');
  });
  it('depois da chegada é só WhatsApp, com as 24 horas abertas; pelo “Não chegou” segue no Instagram', () => {
    const f = flow();
    const at = channelsAt(f.nodes, f.edges, (id) => (id === 'IG' ? 'instagram' : undefined));
    expect([...at.get('ok')!]).toEqual(['whatsapp']);
    expect([...at.get('nao')!]).toEqual(['instagram']);
    expect([...momentsOf(f.nodes, f.edges).get('ok')!]).toEqual(['open']);
  });
});

describe('servidor', () => {
  const wa = (over: Partial<FlowPerson> = {}): FlowPerson => ({
    id: 'PW', accountId: 'WA', conversationId: 'c9', platform: 'whatsapp', username: null, name: 'Ana', phone: '+5585999998888',
    fields: {}, tagIds: [], lastInboundAt: new Date().toISOString(), optedOut: false, paused: false, ...over,
  });
  const event = (text: string, over: Partial<FlowInbound> = {}): FlowInbound => ({
    eventId: 'e', kind: 'message', accountId: 'WA', conversationId: 'c9', platform: 'whatsapp', username: null, name: null, phone: '+5585999998888',
    text, payload: null, at: new Date().toISOString(), ...over,
  });
  const claimed = (status = 'ok') => ({ status, nodeId: 'w', flow: flow(), fields: { telefone: '85999998888', nome: 'Ana' }, tagIds: ['T'] });
  function db(answers: Record<string, unknown[]>) {
    const calls: { name: string; args: Record<string, never> }[] = [];
    const rpc = vi.fn(async (name: string, args: Record<string, never>) => {
      calls.push({ name, args });
      const list = answers[name];
      return { data: !list ? null : list.length > 1 ? list.shift() : list[0], error: null };
    });
    return { client: { rpc } as never, calls, names: () => calls.map((c) => c.name), result: () => calls.findLast((c) => c.name === 'flow_commit')!.args.p_result as Record<string, never> };
  }
  const begin = (over: object = {}) => ({ status: 'ok', person: wa(), first: true, flows: [flow()], session: null, ...over });
  const sent = () => zernioFetch.mock.calls.map(([path, init]) => ({ path, ...JSON.parse(init.body) }));
  const CODE = 'Vim pelo Instagram.\n\nCódigo: 7K2M-9QXD';

  beforeEach(() => {
    pushToTeam.mockReset();
    pushToTeam.mockResolvedValue({ sent: 1, removed: 0, failed: 0 });
    zernioFetch.mockReset();
    zernioFetch.mockImplementation(async () => Response.json({ success: true }));
  });

  it('no Instagram, guarda o código antes de mandar o botão', async () => {
    const ig = wa({ id: 'PI', accountId: 'IG', conversationId: 'u1', platform: 'instagram', phone: null });
    const d = db({ flow_begin: [begin({ person: ig, session: { id: 'S', nodeId: 'q', waiting: 'reply', vars: {}, flow: flow() } })], flow_bridge_open: [true] });
    expect(await handleInbound(d.client, 'tk', event('85 99999-8888', { accountId: 'IG', conversationId: 'u1', platform: 'instagram', phone: null }))).toBe('resumed');
    const { p_data } = d.calls.find((c) => c.name === 'flow_bridge_open')!.args as never as { p_data: { code: string } };
    expect(p_data).toMatchObject({ flowId: F, version: 4, nodeId: 'w', phone: '85999998888' });
    expect(readCode(decodeURIComponent(sent()[0].buttons[0].url))).toBe(p_data.code);
    expect(d.result()).toMatchObject({ session: { nodeId: 'w', waiting: 'time', status: 'waiting' } });
  });
  it('sem gravar o código, o botão não sai e a pessoa segue pelo “Não chegou”', async () => {
    const ig = wa({ id: 'PI', accountId: 'IG', conversationId: 'u1', platform: 'instagram', phone: null });
    const d = db({ flow_begin: [begin({ person: ig, session: { id: 'S', nodeId: 'q', waiting: 'reply', vars: {}, flow: flow() } })], flow_bridge_open: [false] });
    await handleInbound(d.client, 'tk', event('85 99999-8888', { accountId: 'IG', conversationId: 'u1', platform: 'instagram', phone: null }));
    expect(sent().map((m) => m.message)).toEqual(['Ainda quer a vaga?']);
  });
  it('escreveu no Instagram enquanto é esperada no WhatsApp: a equipe vê e o fluxo continua', async () => {
    const ig = wa({ id: 'PI', accountId: 'IG', conversationId: 'u1', platform: 'instagram', phone: null });
    const d = db({ flow_begin: [begin({ person: ig, session: { id: 'S', nodeId: 'w', waiting: 'time', vars: {}, flow: flow() } })] });
    expect(await handleInbound(d.client, 'tk', event('posso levar minha mãe?', { accountId: 'IG', conversationId: 'u1', platform: 'instagram', phone: null }))).toBe('still_waiting');
    expect(pushToTeam).toHaveBeenCalledOnce();
    expect(d.result()).not.toHaveProperty('session');
    expect(d.result()).not.toHaveProperty('handoff');
  });
  it('código certo: continua no WhatsApp com as respostas, na versão em que a pessoa estava', async () => {
    const d = db({ flow_begin: [begin()], flow_bridge_claim: [claimed()] });
    expect(await handleInbound(d.client, 'tk', event(CODE))).toBe('arrived');
    expect(d.calls.find((c) => c.name === 'flow_bridge_claim')!.args).toMatchObject({ p_person: 'PW', p_code: '7K2M9QXD' });
    expect(sent()).toMatchObject([{ path: '/v1/inbox/conversations/c9/messages', accountId: 'WA', message: 'Sua reserva está certa?' }]);
    expect(d.result()).toMatchObject({ fields: { telefone: '85999998888', nome: 'Ana' }, tagIds: ['T'], session: { flowId: F, version: 4, nodeId: 'ok', waiting: 'reply' } });
    expect((d.result().events as { detail?: string }[])[0]).toMatchObject({ kind: 'choice', nodeId: 'w', detail: 'Chegou pelo código' });
  });
  it('espera o Instagram desocupar', async () => {
    vi.useFakeTimers();
    const d = db({ flow_begin: [begin()], flow_bridge_claim: [{ status: 'busy' }, claimed()] });
    const run = handleInbound(d.client, 'tk', event(CODE));
    await vi.runAllTimersAsync();
    expect(await run).toBe('arrived');
    vi.useRealTimers();
  });
  it('código de outra pessoa ou vencido: o robô não fala nem começa outro fluxo', async () => {
    const d = db({ flow_begin: [begin()], flow_bridge_claim: [{ status: 'closed' }] });
    expect(await handleInbound(d.client, 'tk', event(`modelo ${CODE}`))).toBe('code_closed');
    expect(sent()).toEqual([]);
  });
  it('código repetido no meio da conversa não vale como resposta', async () => {
    const d = db({ flow_begin: [begin({ session: { id: 'S', nodeId: 'ok', waiting: 'reply', vars: {}, flow: flow() } })], flow_bridge_claim: [{ status: 'mine' }] });
    expect(await handleInbound(d.client, 'tk', event(CODE))).toBe('still_waiting');
    expect(d.result()).toEqual({});
  });
  it('algo parecido com código, que não existe, segue o caminho normal', async () => {
    const any = flow();
    any.nodes[0].data = { trigger: 'any', accountId: 'WA' };
    const d = db({ flow_begin: [begin({ flows: [any] })], flow_bridge_claim: [{ status: 'none' }], flow_bridge_find: [null] });
    expect(await handleInbound(d.client, 'tk', event('ABCD-EFGH'))).toBe('started');
  });
  it('equipe já atendendo no Instagram: o robô cala e a equipe é avisada', async () => {
    const d = db({ flow_begin: [begin()], flow_bridge_claim: [claimed('team')] });
    expect(await handleInbound(d.client, 'tk', event(CODE))).toBe('handoff');
    expect(sent()).toEqual([]);
    expect(pushToTeam).toHaveBeenCalledOnce();
    expect(d.result()).toMatchObject({ handoff: true, fields: { nome: 'Ana' } });
  });
  it('equipe já atendendo no WhatsApp: guarda as respostas, fecha a espera e não fala', async () => {
    const d = db({ flow_begin: [begin({ person: wa({ paused: true }) })], flow_bridge_claim: [claimed()] });
    expect(await handleInbound(d.client, 'tk', event(CODE))).toBe('paused');
    expect(sent()).toEqual([]);
    expect(d.result()).toMatchObject({ fields: { nome: 'Ana' } });
    expect(d.result()).not.toHaveProperty('session');
  });
  it('quem pediu para sair continua sem receber', async () => {
    const d = db({ flow_begin: [begin({ person: wa({ optedOut: true }) })], flow_bridge_claim: [claimed()] });
    expect(await handleInbound(d.client, 'tk', event(CODE))).toBe('opted_out');
    expect(sent()).toEqual([]);
  });

  describe('sem o código', () => {
    const found = { id: 'B', nodeId: 'w', flow: flow() };
    const asking = { id: 'S', nodeId: 'w', waiting: 'reply', vars: { ponte: 'B' }, flow: flow() };
    it('pergunta se é a pessoa, sem mostrar nada dela', async () => {
      const d = db({ flow_begin: [begin()], flow_bridge_find: [found] });
      expect(await handleInbound(d.client, 'tk', event('Vim pelo Instagram.'))).toBe('asked_who');
      expect(sent()).toHaveLength(1);
      expect(sent()[0].message).toContain('Foi você?');
      expect(JSON.stringify(sent()[0])).not.toContain('Ana');
      expect(d.names()).not.toContain('flow_bridge_claim');
      expect(d.result()).toMatchObject({ session: { nodeId: 'w', waiting: 'reply', vars: { ponte: 'B' } } });
    });
    it('confirmou: continua', async () => {
      const d = db({ flow_begin: [begin({ session: asking })], flow_bridge_claim: [claimed()] });
      expect(await handleInbound(d.client, 'tk', event('Sim, fui eu', { payload: 'ponte:sim' }))).toBe('arrived');
      expect(d.calls.find((c) => c.name === 'flow_bridge_claim')!.args).toMatchObject({ p_bridge: 'B' });
      expect((d.result().events as { detail?: string }[])[0].detail).toBe('Chegou pelo telefone');
    });
    it('não era ela: nada aparece, o telefone deixa de valer e a equipe atende', async () => {
      const d = db({ flow_begin: [begin({ session: asking })] });
      expect(await handleInbound(d.client, 'tk', event('Não fui eu'))).toBe('handoff');
      expect(sent()).toEqual([]);
      expect(d.names()).toContain('flow_bridge_refuse');
      expect(d.names()).not.toContain('flow_bridge_claim');
    });
    it('tocar no “Sim” depois de tudo encerrado não abre nada', async () => {
      const d = db({ flow_begin: [begin()], flow_bridge_find: [null] });
      expect(await handleInbound(d.client, 'tk', event('Sim, fui eu', { payload: 'ponte:sim' }))).toBe('ignored');
      expect(sent()).toEqual([]);
    });
    it('a palavra de outro fluxo e quem já está em um fluxo não passam pela pergunta', async () => {
      const f = flow();
      f.nodes[0].data.accountId = 'WA';
      const d = db({ flow_begin: [begin({ flows: [f] })], flow_bridge_find: [found] });
      expect(await handleInbound(d.client, 'tk', event('quero ser modelo'))).toBe('started');
      expect(d.names()).not.toContain('flow_bridge_find');
    });
    it('sem resposta à pergunta, ela só vence', async () => {
      const d = db({ flow_due: [[{ person: wa(), session: asking, flows: [flow()] }]] });
      await runDue(d.client, 'tk');
      expect(sent()).toEqual([]);
      expect(d.result()).toEqual({ session: { id: 'S', status: 'done' } });
    });
  });
  it('o card só é procurado quando há código, e só no WhatsApp', async () => {
    const d = db({ flow_bridge_link: [true] });
    await linkBridge(d.client, 'tk', event('oi'));
    await linkBridge(d.client, 'tk', event(CODE, { platform: 'instagram' }));
    expect(d.calls).toEqual([]);
    await linkBridge(d.client, 'tk', event(CODE));
    expect(d.calls[0].args).toEqual({ p_token: 'tk', p_account: 'WA', p_conversation: 'c9', p_code: '7K2M9QXD' });
  });
});
