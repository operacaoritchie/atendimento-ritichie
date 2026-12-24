import { durationLabel } from './blocks';
import { fieldSlug, plain } from './fields';
import { findEntry, nextNode, startsByWord } from './match';
import { BACK_WORDS, forChannel, STOP_REPLY, STOP_WORDS } from './message';
import { resumeFrom, runFlow, type FlowDeps, type FlowWait, type OutMessage } from './run';
import type { FlowGraph, FlowInbound, FlowNode, FlowPerson } from './types';

/** Botão "Testar": roda o fluxo com o motor de verdade, mas sem enviar, gravar ou chamar nada de fora. */

export type SimLine =
  | { from: 'person' | 'comment'; text: string }
  | { from: 'robot'; message: OutMessage; public?: boolean }
  | { from: 'note'; text: string };

export interface SimState {
  person: FlowPerson;
  vars: Record<string, string>;
  wait: FlowWait | null;
  lines: SimLine[];
  /** Blocos por onde a pessoa passou, para acender no quadro. */
  visited: string[];
  /** Quanto o relógio do teste já andou, em milissegundos: pular uma espera de 3 dias conta como 3 dias. */
  ahead: number;
}

const PERSON: FlowPerson = {
  id: 'teste', accountId: '', conversationId: 'teste', platform: 'instagram', username: 'pessoa.teste', name: 'Pessoa Teste',
  phone: null, fields: {}, tagIds: [], lastInboundAt: null, optedOut: false, paused: false,
};

export const startSim = (platform: FlowPerson['platform'], accountId: string): SimState => ({
  person: { ...PERSON, platform, accountId, ...(platform === 'whatsapp' ? { username: null, phone: '+5511900000000' } : {}) },
  vars: {}, wait: null, lines: [], visited: [], ahead: 0,
});

export interface SimNames {
  stage: (id?: string) => string | undefined;
  flow: (id?: string) => string | undefined;
}

async function walk(flow: FlowGraph, sim: SimState, start: FlowNode | null, vars: Record<string, string>, names: SimNames): Promise<SimState> {
  const lines: SimLine[] = [...sim.lines];
  const note = (text: string) => void lines.push({ from: 'note', text });
  const robot = async (message: OutMessage) => void lines.push({ from: 'robot', message: forChannel(sim.person.platform, message) });
  const deps: FlowDeps = {
    now: () => Date.now() + sim.ahead,
    random: () => Math.random(),
    sleep: async () => {},
    send: robot,
    privateReply: (_c, m) => robot(m),
    commentReply: async (_c, text) => void lines.push({ from: 'robot', message: { text }, public: true }),
    makeLead: async ({ name, phone, node }) => {
      const who = [name || sim.person.name, phone || sim.person.phone].filter(Boolean).join(', ');
      note(`Criaria o card em ${names.stage(node.stageId) ?? 'etapa não escolhida'} (${who})`);
      return 'created';
    },
    onEvent(e) {
      if (e.kind === 'blocked_window') note(sim.person.lastInboundAt ? 'Esta mensagem não sairia: passaram 24 horas desde a última mensagem da pessoa.' : 'Esta mensagem não sairia: quem só comentou recebe uma mensagem até responder.');
      if (e.kind === 'invalid') note('A resposta não está no formato pedido.');
      if (e.kind === 'failed') note(e.detail ?? 'Falhou.');
      if (e.kind === 'handoff') note('O robô para e a conversa fica com a equipe.');
      if (e.kind === 'opted_out') note('A pessoa deixa de receber mensagens automáticas.');
    },
  };
  const r = await runFlow({ flow, person: sim.person, vars, start, deps });
  if (r.goTo) note(`Continuaria no fluxo “${names.flow(r.goTo) ?? 'não encontrado'}”.`);
  const waiting = r.wait && flow.nodes.find((n) => n.id === r.wait!.nodeId);
  if (r.wait?.waiting === 'time' && waiting) note(`Espera ${durationLabel(waiting.data.amount, waiting.data.unit)}.`);
  if (!r.wait && !r.goTo && !r.handoff) note('Fim do fluxo.');
  return {
    person: { ...sim.person, fields: r.fields, tagIds: r.tagIds, paused: r.handoff, optedOut: r.optedOut ?? sim.person.optedOut },
    vars: r.vars,
    wait: r.wait,
    lines,
    ahead: sim.ahead,
    visited: [...new Set([...sim.visited, ...r.events.filter((e) => e.kind === 'node' && e.nodeId).map((e) => e.nodeId!)])],
  };
}

/** A pessoa escreveu, comentou ou tocou em um botão. */
export async function simSay(flow: FlowGraph, sim: SimState, said: { text: string; payload?: string; kind?: FlowInbound['kind'] }, names: SimNames): Promise<SimState> {
  const kind = said.kind ?? 'message';
  const at = new Date(Date.now() + sim.ahead).toISOString();
  const event: FlowInbound = {
    eventId: null, kind, accountId: sim.person.accountId, conversationId: 'teste', platform: sim.person.platform,
    username: null, name: null, phone: null, text: said.text, payload: said.payload ?? null, at,
  };
  const first = kind === 'message' && !sim.person.lastInboundAt;
  const next: SimState = {
    ...sim,
    person: kind === 'message' ? { ...sim.person, lastInboundAt: at } : sim.person,
    lines: [...sim.lines, { from: kind === 'message' ? 'person' : 'comment', text: said.text }],
  };
  const note = (text: string): SimState => ({ ...next, lines: [...next.lines, { from: 'note', text }] });
  // As mesmas regras do envio de verdade: PARAR, VOLTAR e a pausa quando a equipe assume.
  const word = kind === 'message' ? plain(said.text) : '';
  if (STOP_WORDS.has(word)) {
    const lines: SimLine[] = sim.person.optedOut ? next.lines : [...next.lines, { from: 'robot', message: { text: STOP_REPLY } }];
    return { ...next, wait: null, lines, person: { ...next.person, optedOut: true } };
  }
  if (sim.person.optedOut && BACK_WORDS.has(word)) return { ...note('A pessoa volta a receber mensagens automáticas.'), person: { ...next.person, optedOut: false } };
  if (sim.person.optedOut) return note('A pessoa pediu para sair: o robô não responde até ela escrever VOLTAR.');
  if (sim.person.paused) return note('A conversa está com a equipe: o robô não responde.');
  const base = { mensagem: said.text, ...(kind === 'message' ? {} : { comentario_id: 'teste', post_id: 'teste', comentario: said.text }) };
  const entry = findEntry([flow], event, first);
  if (sim.wait && kind === 'message' && entry?.handle === undefined) {
    const back = resumeFrom(flow, sim.wait, { text: said.text });
    if (back) return walk(flow, next, back.start, { ...sim.vars, ...base }, names);
    if (!entry || !startsByWord(entry)) return note('O fluxo continua esperando.');
  }
  if (!entry) return note('Isso não começa este fluxo.');
  const tapped = entry.handle !== undefined;
  const start = nextNode(flow, entry.nodeId, entry.handle);
  if (tapped && !start) return note('Este botão não leva a nenhum bloco.');
  return walk(flow, { ...next, visited: [...next.visited, entry.nodeId] }, start, tapped ? { ...sim.vars, ...base } : base, names);
}

/** Pula a espera: o tempo passou ou a pessoa não respondeu no prazo. */
export async function simWait(flow: FlowGraph, sim: SimState, names: SimNames): Promise<SimState> {
  const back = sim.wait && resumeFrom(flow, sim.wait, null);
  if (!back) return sim;
  const text = back.timedOut ? 'O prazo passou sem resposta.' : 'O tempo passou.';
  const ahead = sim.ahead + Math.max(0, Date.parse(sim.wait!.wakeAt ?? '') - (Date.now() + sim.ahead) || 0);
  return walk(flow, { ...sim, ahead, lines: [...sim.lines, { from: 'note', text }] }, back.start, sim.vars, names);
}

/** Campos que os textos podem usar: os de sempre e os que este fluxo guarda. */
export function flowFields(nodes: FlowNode[]): { key: string; label: string }[] {
  const own = nodes
    .filter((n) => n.type === 'setField' && (n.data.field || n.data.fieldLabel))
    .map((n) => ({ key: n.data.field || fieldSlug(n.data.fieldLabel!), label: n.data.fieldLabel || n.data.field! }));
  return [...new Map(own.map((f) => [f.key, f])).values()];
}
