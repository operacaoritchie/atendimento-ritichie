import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const zernioFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/zernio', () => ({ zernioFetch }));
const pushToTeam = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/push-team', () => ({ pushToTeam }));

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
  pushToTeam.mockReset();
  pushToTeam.mockResolvedValue({ sent: 1, removed: 0, failed: 0 });
  zernioFetch.mockReset();
  zernioFetch.mockImplementation(async () => Response.json({ success: true }));
});

describe('banco travado no começo', () => {
  const failing = (errors: object[]) => {
    const d = db([ok()]);
    const rpc = (d.client as unknown as { rpc: ReturnType<typeof vi.fn> }).rpc;
    const real = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (name: string, args: Record<string, unknown>) =>
      name === 'flow_begin' && errors.length ? { data: null, error: errors.shift() } : real(name, args));
    return { ...d, begins: () => rpc.mock.calls.filter(([name]) => name === 'flow_begin').length };
  };
  const timeout = () => ({ code: '57014', message: 'canceling statement due to statement timeout' });
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout'] }));
  afterEach(() => void vi.useRealTimers());

  it('tenta de novo e a pessoa recebe a resposta uma vez só', async () => {
    const d = failing([timeout(), timeout()]);
    const run = handleInbound(d.client, 'tk', event());
    await vi.runAllTimersAsync();
    expect(await run).toBe('started');
    expect(d.begins()).toBe(3);
    expect(sent()).toHaveLength(1);
  });
  it('desiste depois de três novas tentativas', async () => {
    const d = failing(Array.from({ length: 9 }, timeout));
    const run = handleInbound(d.client, 'tk', event()).catch((e: Error) => e.message);
    await vi.runAllTimersAsync();
    expect(await run).toMatch(/statement timeout/);
    expect(d.begins()).toBe(4);
  });
  it('outro erro não é repetido', async () => {
    const d = failing([{ code: '42501', message: 'unauthorized' }]);
    await expect(handleInbound(d.client, 'tk', event())).rejects.toThrow('unauthorized');
    expect(d.begins()).toBe(1);
  });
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
  it('compartilhar um post no meio da pergunta não responde nem encerra; a resposta seguinte vale', async () => {
    const session = { id: 'S1', nodeId: 'q', waiting: 'reply', vars: {}, flow: flow() };
    const d = db([ok({ session })]);
    expect(await handleInbound(d.client, 'tk', event({ text: '', shared: true }))).toBe('still_waiting');
    expect(d.committed()).toEqual([{}]);
    expect(await handleInbound(d.client, 'tk', event({ text: '(11) 90000-0000' }))).toBe('resumed');
    expect(d.committed()[1]).toMatchObject({ fields: { telefone: '11900000000' } });
  });
  describe('áudio ou foto no lugar da resposta', () => {
    const media = event({ text: '', media: true });
    const waiting = (vars: Record<string, string> = {}, f = flow()) => ({ session: { id: 'S1', nodeId: 'q', waiting: 'reply', vars, flow: f } });
    const ago = (s: number) => ({ comentario: 'live', pediu_texto_em: new Date(Date.now() - s * 1000).toISOString() });

    it('na primeira vez pede para escrever e continua na mesma pergunta, com o prazo de novo', async () => {
      const f = flow();
      f.nodes[1].data.amount = 10;
      f.nodes[1].data.unit = 'minutes';
      const d = db([ok(waiting({ comentario: 'live' }, f))]);
      expect(await handleInbound(d.client, 'tk', media)).toBe('asked_text');
      expect(sent()).toEqual([{ path: '/v1/inbox/conversations/u1/messages', accountId: 'IG', message: 'Não consigo ouvir áudio nem ver foto por aqui. Pode escrever?' }]);
      const r = d.committed()[0] as unknown as { session: { wakeAt: string; vars: object } };
      expect(r).toMatchObject({ events: [{ kind: 'sent', nodeId: 'q' }], session: { id: 'S1', version: 3, status: 'waiting', nodeId: 'q', waiting: 'reply', vars: { comentario: 'live', pediu_texto_em: expect.any(String) } } });
      expect(Date.parse(r.session.wakeAt) - Date.now()).toBeGreaterThan(590_000);
    });
    it('fotos mandadas juntas valem por uma; a segunda vez depois do pedido passa para a equipe, sem outra mensagem', async () => {
      const burst = db([ok(waiting(ago(5)))]);
      expect(await handleInbound(burst.client, 'tk', media)).toBe('still_waiting');
      expect(burst.committed()).toEqual([{}]);
      const d = db([ok(waiting(ago(40)))]);
      expect(await handleInbound(d.client, 'tk', media)).toBe('handoff');
      expect(d.committed()[0]).toMatchObject({ handoff: true, events: [{ kind: 'handoff' }], session: { id: 'S1', status: 'done' } });
      expect(zernioFetch).not.toHaveBeenCalled();
    });
    it('quem escreve depois do pedido segue o fluxo, e a conta zera', async () => {
      const d = db([ok(waiting(ago(40)))]);
      expect(await handleInbound(d.client, 'tk', event({ text: '(11) 90000-0000' }))).toBe('resumed');
      const r = d.committed()[0] as unknown as { fields: object; session: { vars: object } };
      expect(r.fields).toEqual({ telefone: '11900000000' });
      expect(r.session.vars).not.toHaveProperty('pediu_texto_em');
    });
    it('fora de um fluxo não responde, e pergunta que pede foto para a equipe aceita a foto', async () => {
      expect(await handleInbound(db([ok()]).client, 'tk', media)).toBe('ignored');
      const photo = flow({ nodes: [node('t', 'trigger'), node('q', 'question', { messages: [{ text: 'Mande uma foto.' }] }), node('h', 'handoff')], edges: [link('t', 'q'), link('q', 'h')] });
      expect(await handleInbound(db([ok(waiting({}, photo))]).client, 'tk', media)).toBe('resumed');
      expect(zernioFetch).not.toHaveBeenCalled();
    });
    it('se o pedido não sair, registra a falha e continua esperando', async () => {
      zernioFetch.mockImplementation(async () => Response.json({ error: 'x' }, { status: 500 }));
      const d = db([ok(waiting())]);
      expect(await handleInbound(d.client, 'tk', media)).toBe('asked_text');
      expect(d.committed()[0]).toMatchObject({ events: [{ kind: 'failed' }], session: { status: 'waiting' } });
    });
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
    expect((await runDue(d.client, 'tk')).found).toBe(2);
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
  const p = { platform: 'whatsapp' as const, accountId: 'WA' };
  const quick = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `Opção ${i + 1}`, payload: `zf:${F}:q:${i + 1}` }));
  it('no WhatsApp, de 4 a 10 opções viram a lista de tocar, com o código de cada uma', () => {
    expect(sendBody(p, { text: 'Escolha', quickReplies: quick(4) })).toEqual({
      accountId: 'WA',
      interactive: { type: 'list', body: { text: 'Escolha' }, action: { button: 'Ver opções', sections: [{ rows: quick(4).map((q) => ({ id: q.payload, title: q.title })) }] } },
    });
    expect(sendBody(p, { text: 'Escolha', quickReplies: quick(3) })).toEqual({ accountId: 'WA', message: 'Escolha', quickReplies: quick(3) });
    // Mais do que cabe na lista continua numerado.
    expect(sendBody(p, { text: 'Escolha', quickReplies: quick(11) })).toMatchObject({ message: expect.stringContaining('11. Opção 11') });
  });
  it('no WhatsApp, link sozinho vira botão; junto de respostas vai no texto', () => {
    const site = { title: 'Abrir o site', url: 'https://x.com' };
    expect(sendBody(p, { text: 'Oi', buttons: [site] })).toEqual({
      accountId: 'WA', interactive: { type: 'cta_url', body: { text: 'Oi' }, action: { name: 'cta_url', parameters: { display_text: 'Abrir o site', url: 'https://x.com' } } },
    });
    expect(sendBody(p, { text: 'Oi', buttons: [site, { title: 'Sim', payload: 'a' }] })).toEqual({
      accountId: 'WA', message: 'Oi\n\nAbrir o site: https://x.com', buttons: [{ type: 'postback', title: 'Sim', payload: 'a' }],
    });
  });
  it('no Instagram nada muda', () => {
    const ig = { platform: 'instagram' as const, accountId: 'IG' };
    expect(sendBody(ig, { text: 'Escolha', quickReplies: quick(4) })).toEqual({ accountId: 'IG', message: 'Escolha', quickReplies: quick(4) });
    expect(sendBody(ig, { text: 'Oi', buttons: [{ title: 'Site', url: 'https://x.com' }] })).toEqual({ accountId: 'IG', message: 'Oi', buttons: [{ type: 'url', title: 'Site', url: 'https://x.com' }] });
  });
});

describe('lista do WhatsApp respondida', () => {
  const f = flow({
    nodes: [
      node('t', 'trigger'),
      node('q', 'question', { messages: [{ text: 'Faturamento?' }], optionStyle: 'quick', options: ['Até R$ 20 mil', 'R$ 20 a 40 mil', 'R$ 40 a 150 mil', 'Acima de R$ 150 mil'].map((title, i) => ({ id: `o${i + 1}`, title })) }),
      node('s', 'setField', { field: 'faturamento', fieldLabel: 'Faturamento' }),
      node('vip', 'setField', { field: 'faturamento', fieldLabel: 'Faturamento' }),
      node('m', 'message', { messages: [{ text: 'Anotado' }] }),
      node('time', 'message', { messages: [{ text: 'O time fala com você' }] }),
    ],
    edges: [link('t', 'q'), link('q', 's'), link('q', 'vip', 'opt:o4'), link('s', 'm'), link('vip', 'time')],
  });
  const answer = async (over: object) => {
    const d = db([ok({ flows: [f], session: { id: 'S1', nodeId: 'q', waiting: 'reply', vars: {}, flow: f } })]);
    await handleInbound(d.client, 'tk', event(over));
    return { said: sent().map((s) => s.message), fields: (d.committed()[0] as unknown as { fields: Record<string, string> }).fields };
  };
  it('o toque segue o caminho da opção e grava o nome dela, mesmo se o texto vier diferente', async () => {
    expect(await answer({ text: 'Acima de R$ 150 mil\nDescrição', payload: `zf:${F}:q:o4` })).toEqual({ said: ['O time fala com você'], fields: { faturamento: 'Acima de R$ 150 mil' } });
  });
  it('quem digita o número ainda é entendido', async () => {
    expect((await answer({ text: '4' })).fields).toEqual({ faturamento: 'Acima de R$ 150 mil' });
  });
  it('opção sem caminho próprio segue por “Outra resposta”', async () => {
    expect(await answer({ text: 'R$ 20 a 40 mil', payload: `zf:${F}:q:o2` })).toEqual({ said: ['Anotado'], fields: { faturamento: 'R$ 20 a 40 mil' } });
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

describe('registro para o painel de Resultados', () => {
  const asks = flow({
    nodes: [
      node('t', 'trigger', { trigger: 'keyword', keywords: [{ value: 'curso', match: 'contains' }] }),
      node('q', 'question', { messages: [{ text: 'E aí?' }], options: [{ id: 'a', title: 'Ver valores' }] }),
      node('c', 'condition', { conditions: [{ field: 'message', op: 'contains', value: 'grávida' }] }),
      node('v', 'message', { messages: [{ text: 'R$ 10' }] }),
      node('h', 'handoff'),
    ],
    edges: [link('t', 'q'), link('q', 'v', 'opt:a'), link('q', 'c'), link('c', 'h', 'true'), link('c', 'h', 'false')],
  });
  const session = { id: 'S1', nodeId: 'q', waiting: 'reply', vars: {}, flow: asks };
  const first = async (begin: object, over: Partial<FlowInbound>) => {
    const d = db([ok({ flows: [asks], session, ...begin })]);
    await handleInbound(d.client, 'tk', event(over));
    return (d.committed()[0] as unknown as { events: unknown[] }).events[0];
  };
  it('toque no botão', async () => {
    expect(await first({}, { text: 'qualquer', payload: `zf:${F}:q:a` })).toEqual({ flowId: F, nodeId: 'q', kind: 'choice', detail: 'Ver valores' });
  });
  it('frase que o robô não entendeu, e a que ele entendeu', async () => {
    expect(await first({}, { text: 'faz bigode chinês?' })).toEqual({ flowId: F, nodeId: 'q', kind: 'unknown', detail: 'faz bigode chinês?' });
    expect(await first({}, { text: 'estou grávida' })).toEqual({ flowId: F, nodeId: 'q', kind: 'reply' });
  });
  it('sem saída para texto, registra a frase e a pessoa continua esperando', async () => {
    const mute = { ...asks, edges: [link('t', 'q'), link('q', 'v', 'opt:a')] };
    const d = db([ok({ flows: [mute], session: { ...session, flow: mute } })]);
    expect(await handleInbound(d.client, 'tk', event({ text: 'tem outra data?' }))).toBe('still_waiting');
    expect(d.committed()).toEqual([{ events: [{ flowId: F, nodeId: 'q', kind: 'unknown', detail: 'tem outra data?' }] }]);
  });
});

describe('robô chama a equipe', () => {
  const calls = flow({ nodes: [node('t', 'trigger', { trigger: 'keyword', keywords: [{ value: 'curso', match: 'contains' }] }), node('h', 'handoff')], edges: [link('t', 'h')] });
  it('avisa os celulares depois de gravar, no canal da conversa', async () => {
    const d = db([ok({ flows: [calls] })]);
    await handleInbound(d.client, 'tk', event());
    expect(pushToTeam).toHaveBeenCalledTimes(1);
    expect(pushToTeam.mock.calls[0].slice(1)).toEqual(['tk', expect.objectContaining({ title: '🙋 Pessoa Teste precisa de atendimento', body: 'quero o curso' }), 'instagram']);
  });
  it('aviso que falha não derruba o fluxo, e conversa normal não avisa', async () => {
    pushToTeam.mockRejectedValueOnce(new Error('push fora'));
    const d = db([ok({ flows: [calls] })]);
    expect(await handleInbound(d.client, 'tk', event())).toBe('started');
    pushToTeam.mockClear();
    await handleInbound(db([ok()]).client, 'tk', event());
    expect(pushToTeam).not.toHaveBeenCalled();
  });
  it('também quando o prazo acaba e o próximo bloco é a equipe', async () => {
    const late = flow({ nodes: [node('q', 'question', { amount: 1, unit: 'hours' }), node('h', 'handoff')], edges: [link('q', 'h', 'timeout')] });
    const d = db([], [{ person: person(), session: { id: 'S1', nodeId: 'q', waiting: 'reply', vars: {}, flow: late } }]);
    await runDue(d.client, 'tk');
    expect(pushToTeam.mock.calls[0][2]).toMatchObject({ body: 'O robô passou a conversa para a equipe.' });
  });
  describe('com os botões valendo', () => {
    const keeps = flow({
      nodes: [
        node('t', 'trigger', { trigger: 'keyword', keywords: [{ value: 'curso', match: 'contains' }] }),
        node('q', 'question', { messages: [{ text: 'Qual área?' }], options: [{ id: 'a', title: 'Outra área' }] }),
        node('v', 'message', { messages: [{ text: 'Qual região?' }] }),
        node('h', 'handoff', { keepButtons: true }),
      ],
      edges: [link('t', 'q'), link('q', 'v', 'opt:a'), link('q', 'h')],
    });
    const session = { id: 'S1', nodeId: 'q', waiting: 'reply', vars: {}, flow: keeps };
    it('avisa a equipe, não para o robô e registra a frase que ele não entendeu', async () => {
      const d = db([ok({ flows: [keeps], session })]);
      await handleInbound(d.client, 'tk', event({ text: 'Moro BH' }));
      expect(pushToTeam).toHaveBeenCalledTimes(1);
      expect(d.committed()[0]).toMatchObject({ handoff: false, session: { status: 'done' } });
      expect((d.committed()[0] as unknown as { events: { kind: string }[] }).events.map((x) => x.kind)).toEqual(expect.arrayContaining(['unknown', 'handoff']));
    });
    it('quem toca em um botão depois continua de onde parou', async () => {
      const d = db([ok({ flows: [keeps], session: null })]);
      expect(await handleInbound(d.client, 'tk', event({ text: 'Outra área', payload: `zf:${F}:q:a` }))).toBe('tapped');
      expect(JSON.stringify(sent())).toContain('Qual região?');
    });
    it('o que ela escreve depois fica só com a equipe', async () => {
      const d = db([ok({ flows: [keeps], session: null })]);
      expect(await handleInbound(d.client, 'tk', event({ text: 'e tem estacionamento?' }))).toBe('ignored');
      expect(sent()).toEqual([]);
    });
    it('também quando o prazo acaba', async () => {
      const late = { ...keeps, edges: [link('q', 'h', 'timeout')] };
      const d = db([], [{ person: person(), session: { ...session, flow: late } }]);
      await runDue(d.client, 'tk');
      expect(pushToTeam).toHaveBeenCalledTimes(1);
      expect(d.committed()[0]).toMatchObject({ handoff: false });
    });
  });
});
