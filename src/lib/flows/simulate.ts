import { fieldSlug } from './fields';
import { durationLabel } from './blocks';
import { findEntry, nextNode } from './match';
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
}

const PERSON: FlowPerson = {
  id: 'teste', accountId: '', conversationId: 'teste', platform: 'instagram', username: 'pessoa.teste', name: 'Pessoa Teste',
  phone: null, fields: {}, tagIds: [], lastInboundAt: null, optedOut: false, paused: false,
};

export const startSim = (platform: FlowPerson['platform'], accountId: string): SimState => ({
  person: { ...PERSON, platform, accountId, ...(platform === 'whatsapp' ? { username: null, phone: '+5511900000000' } : {}) },
  vars: {}, wait: null, lines: [], visited: [],
});

export interface SimNames {
  stage: (id?: string) => string | undefined;
  flow: (id?: string) => string | undefined;
}

async function walk(flow: FlowGraph, sim: SimState, start: FlowNode | null, vars: Record<string, string>, names: SimNames): Promise<SimState> {
  const lines: SimLine[] = [...sim.lines];
  const note = (text: string) => void lines.push({ from: 'note', text });
  const robot = async (message: OutMessage) => void lines.push({ from: 'robot', message });
  const deps: FlowDeps = {
    now: () => Date.now(),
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
    http: async (r) => {
      note(`Chamaria ${r.url || 'outro sistema'}. No teste nada é chamado.`);
      return '';
    },
    onEvent(e) {
      if (e.kind === 'blocked_window') note('Esta mensagem não sairia: quem só comentou recebe uma mensagem até responder.');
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
    person: { ...sim.person, fields: r.fields, tagIds: r.tagIds },
    vars: r.vars,
    wait: r.wait,
    lines,
    visited: [...new Set([...sim.visited, ...r.events.filter((e) => e.kind === 'node' && e.nodeId).map((e) => e.nodeId!)])],
  };
}

/** A pessoa escreveu, comentou ou tocou em um botão. */
export async function simSay(flow: FlowGraph, sim: SimState, said: { text: string; payload?: string; kind?: FlowInbound['kind'] }, names: SimNames): Promise<SimState> {
  const kind = said.kind ?? 'message';
  const at = new Date().toISOString();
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
  const base = { mensagem: said.text, ...(kind === 'message' ? {} : { comentario_id: 'teste', post_id: 'teste', comentario: said.text }) };
  const entry = findEntry([flow], event, first);
  if (sim.wait && kind === 'message' && entry?.handle === undefined) {
    const back = resumeFrom(flow, sim.wait, { text: said.text });
    if (!back) return { ...next, lines: [...next.lines, { from: 'note', text: 'O fluxo continua esperando.' }] };
    return walk(flow, next, back.start, { ...sim.vars, ...base }, names);
  }
  if (!entry) return { ...next, lines: [...next.lines, { from: 'note', text: 'Isso não começa este fluxo.' }] };
  const tapped = entry.handle !== undefined;
  const start = nextNode(flow, entry.nodeId, entry.handle);
  if (tapped && !start) return { ...next, lines: [...next.lines, { from: 'note', text: 'Este botão não leva a nenhum bloco.' }] };
  return walk(flow, { ...next, visited: [...next.visited, entry.nodeId] }, start, tapped ? { ...sim.vars, ...base } : base, names);
}

/** Pula a espera: o tempo passou ou a pessoa não respondeu no prazo. */
export async function simWait(flow: FlowGraph, sim: SimState, names: SimNames): Promise<SimState> {
  const back = sim.wait && resumeFrom(flow, sim.wait, null);
  if (!back) return sim;
  const text = back.timedOut ? 'O prazo passou sem resposta.' : 'O tempo passou.';
  return walk(flow, { ...sim, lines: [...sim.lines, { from: 'note', text }] }, back.start, sim.vars, names);
}

/** Campos que os textos podem usar: os de sempre e os que este fluxo guarda. */
export function flowFields(nodes: FlowNode[]): { key: string; label: string }[] {
  const own = nodes
    .filter((n) => n.type === 'setField' && (n.data.field || n.data.fieldLabel))
    .map((n) => ({ key: n.data.field || fieldSlug(n.data.fieldLabel!), label: n.data.fieldLabel || n.data.field! }));
  return [...new Map(own.map((f) => [f.key, f])).values()];
}
