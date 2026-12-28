import { describe, expect, it, vi } from 'vitest';
import { blockBody } from '@/lib/flows/blocks';
import { findEntry } from '@/lib/flows/match';
import { answerDeadline, FlowBusy, needsText, resumeFrom, runFlow, type FlowDeps, type FlowRunResult } from '@/lib/flows/run';
import { simSay, simWait, startSim } from '@/lib/flows/simulate';
import type { FlowEdge, FlowGraph, FlowInbound, FlowNode, FlowNodeData, FlowPerson, NodeType } from '@/lib/flows/types';
import { validateFlow } from '@/lib/flows/validate';
import { blockData } from '@/lib/mcp/flow-format';

const NOW = Date.parse('2026-12-28T12:00:00Z');
const n = (id: string, type: NodeType, data: FlowNodeData = {}): FlowNode => ({ id, type, data, position: { x: 0, y: 0 } });
const e = (path: string): FlowEdge => {
  const [source, target, sourceHandle] = path.split('>');
  return { id: path, source, target, sourceHandle };
};
const flow = (nodes: FlowNode[], edges: string[]): FlowGraph => ({ id: '11111111-1111-4111-8111-111111111111', name: 'Curso', version: 1, nodes, edges: edges.map(e) });
const person = (p: Partial<FlowPerson> = {}): FlowPerson => ({
  id: 'p', accountId: 'IG', conversationId: '1', platform: 'instagram', username: 'ana', name: 'Ana', phone: null,
  fields: {}, tagIds: [], lastInboundAt: new Date(NOW - 60_000).toISOString(), optedOut: false, paused: false, ...p,
});
const deps = () =>
  ({ now: vi.fn(() => NOW), random: vi.fn(() => 0.5), sleep: vi.fn(async () => {}), send: vi.fn(async () => {}), privateReply: vi.fn(async () => {}) }) as never as FlowDeps & { send: ReturnType<typeof vi.fn>; sleep: ReturnType<typeof vi.fn> };
const msg = (text: string) => ({ messages: [{ text }] });

const ask = (field: FlowNodeData = {}, between: string[] = ['q>f']) =>
  flow(
    [
      n('t', 'trigger', { keywords: [{ value: 'curso', match: 'contains' }] }),
      n('q', 'question', { ...msg('Seu WhatsApp?'), amount: 2, unit: 'hours' }),
      n('c', 'condition', { conditions: [{ field: 'message', op: 'contains', value: '?' }] }),
      n('f', 'setField', { field: 'telefone', fieldType: 'phone', retryText: 'Manda com o DDD', retries: 2, ...field }),
      n('ok', 'message', msg('Anotado')),
      n('bad', 'message', msg('Vou chamar a equipe')),
      n('late', 'message', msg('Ainda por aí?')),
    ],
    ['t>q', ...between, 'f>ok', 'f>bad>invalid', 'q>late>timeout'],
  );

/** A pessoa responde a cada parada; devolve tudo o que o robô mandou. */
async function talk(g: FlowGraph, answers: (string | null)[], d = deps()) {
  let r: FlowRunResult = await runFlow({ flow: g, person: person(), vars: {}, start: g.nodes.find((x) => x.id === 'q')!, deps: d });
  for (const a of answers) {
    const back = resumeFrom(g, { nodeId: r.wait!.nodeId, waiting: r.wait!.waiting, vars: r.vars }, a === null ? null : { text: a })!;
    r = await runFlow({ flow: g, person: { ...person(), fields: r.fields }, vars: { ...r.vars, ...(a === null ? {} : { mensagem: a }) }, start: back.start, deps: d });
  }
  return { r, sent: d.send.mock.calls.map(([m]) => m.text), d };
}

describe('pedir de novo quando a resposta não vale', () => {
  it('manda o texto próprio, espera e aceita a resposta certa', async () => {
    const { r, sent } = await talk(ask(), ['oi', '31 97777-0001']);
    expect(sent).toEqual(['Seu WhatsApp?', 'Manda com o DDD', 'Anotado']);
    expect(r.fields.telefone).toBe('31977770001');
    expect(Object.keys(r.vars).filter((k) => k.startsWith('tentativas'))).toEqual([]);
  });
  it('depois das tentativas, sai por “Não é válido”', async () => {
    const { r, sent } = await talk(ask(), ['oi', 'não sei', 'xis']);
    expect(sent).toEqual(['Seu WhatsApp?', 'Manda com o DDD', 'Manda com o DDD', 'Vou chamar a equipe']);
    expect(r.fields.telefone).toBeUndefined();
    expect(r.wait).toBeNull();
  });
  it('mantém o prazo da pergunta, mesmo com uma condição no meio', async () => {
    for (const g of [ask(), ask({}, ['q>c', 'c>f>false'])]) {
      const first = await talk(g, ['oi']);
      expect(first.r.wait).toEqual({ nodeId: 'f', waiting: 'reply', wakeAt: new Date(NOW + 2 * 3_600_000).toISOString() });
      expect((await talk(g, ['oi', null])).sent.at(-1)).toBe('Ainda por aí?');
      expect(answerDeadline(g, 'f')).toBe(2 * 3_600_000);
    }
  });
  it('sem texto próprio, tudo segue como antes', async () => {
    const { sent } = await talk(ask({ retryText: undefined, retries: undefined }), ['oi']);
    expect(sent).toEqual(['Seu WhatsApp?', 'Vou chamar a equipe']);
  });
  it('canal cheio: o pedido vai para a fila e não gasta tentativa', async () => {
    const d = deps();
    d.send.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new FlowBusy(5000));
    const { r } = await talk(ask({ retries: 1 }), ['oi'], d);
    expect(r.wait).toMatchObject({ nodeId: 'f', waiting: 'time' });
    const back = resumeFrom(ask({ retries: 1 }), { nodeId: 'f', waiting: 'time', vars: r.vars }, null)!;
    const again = await runFlow({ flow: ask({ retries: 1 }), person: person(), vars: r.vars, start: back.start, deps: d });
    expect(d.send.mock.lastCall![0].text).toBe('Manda com o DDD');
    expect(again.wait).toMatchObject({ nodeId: 'f', waiting: 'reply' });
  });
  it('áudio no lugar da resposta também é tratado enquanto pede de novo', () => {
    expect(needsText(ask(), 'f')).toBe(true);
  });
  it('o Testar mostra o pedido e o prazo', async () => {
    const names = { stage: () => undefined, flow: () => undefined };
    let s = await simSay(ask(), startSim('instagram', 'IG'), { text: 'curso' }, names);
    s = await simSay(ask(), s, { text: 'oi' }, names);
    expect(s.lines.at(-1)).toEqual({ from: 'robot', message: { text: 'Manda com o DDD' } });
    s = await simWait(ask(), s, names);
    expect(s.lines).toContainEqual({ from: 'robot', message: { text: 'Ainda por aí?' } });
  });
});

describe('pausa entre mensagens', () => {
  const run = async (pauses: (number | undefined)[]) => {
    const d = deps();
    const g = flow([n('m', 'message', { messages: pauses.map((pause, i) => ({ text: `m${i}`, ...(pause ? { pause } : {}) })) })], []);
    await runFlow({ flow: g, person: person(), vars: {}, start: g.nodes[0], deps: d });
    return d;
  };
  it('espera o tempo pedido antes de cada uma, e a pausa não vai no envio', async () => {
    const d = await run([undefined, 5, undefined]);
    expect(d.sleep.mock.calls.map(([ms]) => ms)).toEqual([5000, 700]);
    expect(d.send.mock.calls.map(([m]) => m)).toEqual([{ text: 'm0' }, { text: 'm1' }, { text: 'm2' }]);
  });
  it('a pausa da primeira não atrasa nada, e a soma tem teto para não prender a conversa', async () => {
    const d = await run([10, 10, 10, 10, 10]);
    const total = d.sleep.mock.calls.reduce((s, [ms]) => s + ms, 0);
    expect(d.sleep).toHaveBeenCalledTimes(4);
    expect(total).toBeLessThanOrEqual(32_000);
  });
});

describe('PDF', () => {
  const g = flow([n('m', 'message', { messages: [{ text: 'Veja', mediaUrl: 'https://x.com/a.pdf', mediaType: 'file' }] })], []);
  const out = async (platform: FlowPerson['platform']) => {
    const d = deps();
    await runFlow({ flow: g, person: person({ platform }), vars: {}, start: g.nodes[0], deps: d });
    return d.send.mock.calls.map(([m]) => m);
  };
  it('no WhatsApp vai o arquivo; no Instagram, que não aceita, vai o link no texto', async () => {
    expect(await out('whatsapp')).toEqual([{ text: 'Veja', mediaUrl: 'https://x.com/a.pdf', mediaType: 'file' }]);
    expect(await out('instagram')).toEqual([{ text: 'Veja\nhttps://x.com/a.pdf' }]);
  });
});

describe('palavras que não ativam', () => {
  const start = (data: FlowNodeData) => flow([n('t', 'trigger', data), n('m', 'message', msg('oi'))], ['t>m']);
  const inbound = (text: string, p: Partial<FlowInbound> = {}): FlowInbound => ({
    eventId: 'e', kind: 'message', accountId: 'IG', conversationId: '1', platform: 'instagram', username: 'ana', name: 'Ana', phone: null, text, payload: null, at: '', ...p,
  });
  const curso = start({ keywords: [{ value: 'curso', match: 'contains' }], exclude: ['cancelar', 'já fiz'] });
  it('a mensagem com uma delas não começa o fluxo', () => {
    expect(findEntry([curso], inbound('quero o curso'), false)?.nodeId).toBe('t');
    expect(findEntry([curso], inbound('quero CANCELAR o curso'), false)).toBeNull();
    expect(findEntry([curso], inbound('ja fiz o curso'), false)).toBeNull();
    expect(findEntry([curso], inbound('curso cancelarei'), false)?.nodeId).toBe('t');
  });
  it('vale em comentário e em “qualquer mensagem”, e deixa outro fluxo atender', () => {
    const any = start({ trigger: 'any', exclude: ['obrigada'] });
    expect(findEntry([any], inbound('obrigada'), false)).toBeNull();
    const c = start({ trigger: 'comment', exclude: ['golpe'] });
    expect(findEntry([c], inbound('isso é golpe', { kind: 'comment' }), false)).toBeNull();
    expect(findEntry([curso, any], inbound('cancelar curso'), false)?.flow).toBe(any);
  });
  it('avisa quando a mesma palavra está nas duas listas', () => {
    const known = { stageIds: new Set<string>(), tagIds: new Set<string>(), liveFlows: [], accounts: [] };
    const bad = start({ keywords: [{ value: 'curso', match: 'contains' }], exclude: ['Curso'] });
    expect(validateFlow(bad.nodes, bad.edges, known).map((i) => i.message).join()).toContain('“curso” está nas duas listas');
  });
});

it('o cartão e o assistente conhecem as opções novas', () => {
  const texts = (type: NodeType, data: FlowNodeData) => blockBody(n('x', type, data)).map((p) => p.text);
  expect(texts('setField', { fieldLabel: 'Telefone', fieldType: 'phone', retryText: 'De novo?' })).toEqual(['Campo: Telefone', 'Pede de novo até 2 vezes']);
  expect(texts('trigger', { keywords: [{ value: 'curso', match: 'contains' }], exclude: ['cancelar'] })).toContain('Menos: cancelar');
  expect(texts('message', { messages: [{ text: 'a' }, { text: 'b', pause: 3 }, { mediaUrl: 'https://x.com/a.pdf', mediaType: 'file' }] })).toEqual(['a', 'Espera 3 segundos', 'b', 'PDF']);
  expect(blockData.safeParse({ messages: [{ text: 'a', pause: 3, mediaType: 'file', mediaUrl: 'https://x.com/a.pdf' }], retryText: 'x', retries: 3, exclude: ['a'] }).success).toBe(true);
  expect(blockData.safeParse({ messages: [{ text: 'a', pause: 60 }] }).success).toBe(false);
});
