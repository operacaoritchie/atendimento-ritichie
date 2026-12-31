import { AGENT_FIELDS, type AgentLine, type AgentReply, type AgentTurn } from '@/lib/agent/types';
import { readingLine } from '@/lib/agent/reading';
import { durationLabel } from './blocks';
import { agentHere } from './agent-at';
import { ARRIVED, ASK, CAME, COMMENTED, readyText, saidYes, withoutCode } from './bridge';
import { fieldSlug, plain } from './fields';
import { entryStart, findEntry, nextNode, startsByWord } from './match';
import { BACK_WORDS, forChannel, STOP_REPLY, STOP_WORDS } from './message';
import { optionTitle, resumeFrom, runFlow, type FlowDeps, type FlowWait, type OutMessage } from './run';
import type { FlowGraph, FlowInbound, FlowNode, FlowPerson } from './types';

/** Botão "Testar": roda o fluxo com o motor de verdade, mas sem enviar, gravar ou chamar nada de fora. */

export type SimLine =
  | { from: 'person' | 'comment'; text: string; live?: true; ad?: true }
  /** on: saiu no WhatsApp, em um fluxo que começou no Instagram. */
  | { from: 'robot'; message: OutMessage; public?: boolean; on?: 'whatsapp'; agent?: true }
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
  /** A pessoa do teste segue a conta? Começa que não, para dar para ver o pedido. */
  follows: boolean;
  /** Último botão para o WhatsApp que a pessoa recebeu, enquanto ela não chega. `asking`: o robô perguntou se é ela. */
  bridge?: { nodeId: string; asking?: true };
  /** Etapa do card neste teste. */
  stage?: string;
  /** Quanto as respostas da IA custaram neste teste, em US$. */
  usd?: number;
  /** Já passou do Instagram para o WhatsApp. */
  crossed?: true;
}

const PERSON: FlowPerson = {
  id: 'teste', accountId: '', conversationId: 'teste', platform: 'instagram', username: 'pessoa.teste', name: 'Pessoa Teste',
  phone: null, fields: {}, tagIds: [], lastInboundAt: null, optedOut: false, paused: false,
};

export const startSim = (platform: FlowPerson['platform'], accountId: string): SimState => ({
  person: { ...PERSON, platform, accountId, ...(platform === 'whatsapp' ? { username: null, phone: '+5511900000000' } : {}) },
  vars: {}, wait: null, lines: [], visited: [], ahead: 0, follows: false,
});

export interface SimNames {
  stage: (id?: string) => string | undefined;
  flow: (id?: string) => string | undefined;
  /** Quem responde pelo Agente de IA no teste. Sem isto, o bloco passa para a equipe. */
  agent?: (turn: AgentTurn, lines: AgentLine[]) => Promise<{ reply: AgentReply; usd: number }>;
}

const OPENED = 'A pessoa abriu o WhatsApp.';
/** A conversa como o agente lê: só o que a pessoa viu e escreveu neste canal. */
const linesFor = (lines: SimLine[]): AgentLine[] =>
  lines.slice(Math.max(0, lines.findLastIndex((l) => l.from === 'note' && l.text === OPENED))).flatMap((l): AgentLine[] => {
    if (l.from === 'note') return l.text === OPENED ? [{ from: 'robot', text: CAME }] : [];
    if (l.from === 'comment') return [{ from: 'person', text: `${COMMENTED} ${l.text}` }];
    if (l.from === 'person') return [{ from: 'person', text: withoutCode(l.text) || l.text }];
    if (l.from !== 'robot') return [];
    const buttons = [...(l.message.buttons ?? []), ...(l.message.quickReplies ?? [])].map((b) => b.title);
    return [{ from: 'robot', text: l.message.text ?? '', ...(buttons.length ? { buttons } : {}) }];
  });

/** Código do teste: igual para todo mundo, porque nada sai daqui. */
const TEST_CODE = 'TESTE234';

async function walk(flow: FlowGraph, sim: SimState, start: FlowNode | null, vars: Record<string, string>, names: SimNames): Promise<SimState> {
  const lines: SimLine[] = [...sim.lines];
  const note = (text: string) => void lines.push({ from: 'note', text });
  const robot = async (message: OutMessage) => void lines.push({ from: 'robot', message: forChannel(sim.person.platform, message), ...(sim.crossed ? { on: 'whatsapp' as const } : {}), ...(byAgent ? { agent: true as const } : {}) });
  let bridge = sim.bridge;
  let stage = sim.stage;
  let usd = sim.usd ?? 0;
  let byAgent = false;
  const deps: FlowDeps = {
    now: () => Date.now() + sim.ahead,
    random: () => Math.random(),
    sleep: async () => {},
    send: robot,
    privateReply: (_c, m) => robot(m),
    commentReply: async (_c, text) => void lines.push({ from: 'robot', message: { text }, public: true }),
    sendTemplate: async ({ template, phone, params }) => {
      note(`Mandaria o modelo “${template.name}” no WhatsApp ${phone}.`);
      let i = 0;
      await robot({ text: template.body.replace(/\{\{[^}]+\}\}/g, () => params[i++] ?? '') });
    },
    makeLead: async ({ name, phone, answers, node }) => {
      const who = [name || sim.person.name, phone || sim.person.phone].filter(Boolean).join(', ');
      note(`Criaria o card em ${names.stage(node.stageId) ?? 'etapa não escolhida'} (${who})`);
      if (!stage || node.moveExisting) stage = node.stageId;
      for (const [label, value] of Object.entries(answers)) note(`No card: ${label}: ${value}`);
      return 'created';
    },
    async openBridge({ nodeId }) {
      bridge = { nodeId };
      return TEST_CODE;
    },
    async follows() {
      if (sim.person.platform !== 'instagram') return null;
      if (!sim.person.lastInboundAt) {
        note('Ainda não dá para saber se a pessoa segue: ela só comentou. Vale como quem segue.');
        return null;
      }
      note(sim.follows ? 'A pessoa segue a conta.' : 'A pessoa não segue a conta.');
      return sim.follows;
    },
    stage: async () => stage ?? null,
    ...(names.agent
      ? {
          async agent(turn: AgentTurn) {
            try {
              const r = await names.agent!(turn, linesFor(lines));
              usd += r.usd;
              if (r.reply.reading) note(readingLine(r.reply.reading));
              return r.reply;
            } catch (err) {
              usd += (err as { usd?: number }).usd ?? 0;
              throw err;
            }
          },
        }
      : {}),
    onEvent(e) {
      if (e.kind === 'node') byAgent = flow.nodes.find((n) => n.id === e.nodeId)?.type === 'agent';
      if (e.kind === 'blocked_window') note(sim.person.lastInboundAt ? 'Esta mensagem não sairia: passaram 24 horas desde a última mensagem da pessoa.' : 'Esta mensagem não sairia: quem só comentou recebe uma mensagem até responder.');
      if (e.kind === 'invalid') note('A resposta não está no formato pedido.');
      if (e.kind === 'failed') note(e.detail ?? 'Falhou.');
      if (e.kind === 'handoff') note(flow.nodes.find((n) => n.id === e.nodeId)?.data.keepButtons ? 'A equipe é avisada. Os botões continuam funcionando até ela responder.' : 'O robô para e a conversa fica com a equipe.');
      if (e.kind === 'opted_out') note('A pessoa deixa de receber mensagens automáticas.');
    },
  };
  const r = await runFlow({ flow, person: sim.person, vars, start, deps });
  if (r.goTo) note(`Continuaria no fluxo “${names.flow(r.goTo) ?? 'não encontrado'}”.`);
  const waiting = r.wait && flow.nodes.find((n) => n.id === r.wait!.nodeId);
  if (waiting && waiting.type === 'whatsapp') note(`Espera a pessoa chegar no WhatsApp por ${durationLabel(waiting.data.amount, waiting.data.unit)}.`);
  else if (r.wait?.waiting === 'time' && waiting) note(`Espera ${durationLabel(waiting.data.amount, waiting.data.unit)}.`);
  if (!r.wait && !r.goTo && !r.handoff && !r.callTeam) note('Fim do fluxo.');
  return {
    person: { ...sim.person, fields: r.fields, tagIds: r.tagIds, paused: r.handoff, optedOut: r.optedOut ?? sim.person.optedOut },
    vars: r.vars,
    wait: r.wait,
    lines,
    ahead: sim.ahead,
    follows: sim.follows,
    ...(bridge ? { bridge } : {}),
    ...(stage ? { stage } : {}),
    ...(usd ? { usd } : {}),
    ...(sim.crossed ? { crossed: true as const } : {}),
    visited: [...new Set([...sim.visited, ...r.events.filter((e) => e.kind === 'node' && e.nodeId).map((e) => e.nodeId!)])],
  };
}

/** A pessoa escreveu, comentou ou tocou em um botão. */
export async function simSay(flow: FlowGraph, sim: SimState, said: { text: string; payload?: string; kind?: FlowInbound['kind']; live?: boolean; ad?: boolean }, names: SimNames): Promise<SimState> {
  const kind = said.kind ?? 'message';
  const live = kind === 'comment' && said.live ? { live: true as const } : {};
  const at = new Date(Date.now() + sim.ahead).toISOString();
  // O comentário do teste é em um dos posts marcados, para o fluxo começar.
  const postId = flow.nodes.find((n) => n.type === 'trigger' && n.data.trigger === 'comment')?.data.posts?.[0]?.id ?? 'teste';
  // O anúncio do teste é um dos escolhidos no começo do fluxo.
  const byAd = flow.nodes.find((n) => n.type === 'trigger' && n.data.trigger === 'ad')?.data;
  const ads = [...(byAd?.ads ?? []), ...(byAd?.adList ?? []).map((a) => a.id)];
  const ad = kind === 'message' && said.ad ? { ad: { ids: ads, names: ads } } : {};
  const event: FlowInbound = {
    eventId: null, kind, accountId: sim.person.accountId, conversationId: 'teste', platform: sim.person.platform,
    username: null, name: null, phone: null, text: said.text, payload: said.payload ?? null, at, ...(kind === 'comment' ? { postId } : {}), ...live, ...ad,
  };
  const first = kind === 'message' && !sim.person.lastInboundAt;
  const next: SimState = {
    ...sim,
    person: kind === 'message' ? { ...sim.person, lastInboundAt: at } : sim.person,
    lines: [...sim.lines, { from: kind === 'message' ? 'person' : 'comment', text: said.text, ...live, ...(ad.ad ? { ad: true as const } : {}) }],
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
  if (sim.bridge?.asking && kind === 'message') {
    if (saidYes(said.text)) return arrive(flow, next, names);
    return { ...note('A pessoa não confirmou: o robô para e a conversa fica com a equipe.'), bridge: undefined, person: { ...next.person, paused: true } };
  }
  const base = { mensagem: said.text, ...(kind === 'message' ? {} : { comentario_id: 'teste', post_id: 'teste', comentario: said.text, ...(live.live ? { comentario_live: '1' } : {}) }) };
  const entry = findEntry([flow], event, first);
  if (sim.wait && kind === 'message' && entry?.handle === undefined) {
    const back = resumeFrom(flow, sim.wait, { text: said.text });
    if (back) return walk(flow, next, back.start, { ...sim.vars, ...base, mensagem: optionTitle(flow, sim.wait.nodeId, said.text) ?? said.text }, names);
    if (!entry || !startsByWord(entry)) return note(flow.nodes.find((n) => n.id === sim.wait!.nodeId)?.type === 'whatsapp' ? 'A equipe é avisada desta mensagem, e o fluxo continua esperando a pessoa no WhatsApp.' : 'O fluxo continua esperando.');
  }
  if (!entry) return note('Isso não começa este fluxo.');
  const tapped = entry.handle !== undefined;
  const start = entryStart(entry);
  if (tapped && !start) return note('Este botão não leva a nenhum bloco.');
  return walk(flow, { ...next, visited: [...next.visited, entry.nodeId] }, start, tapped ? { ...sim.vars, ...base } : base, names);
}

/** Pula a espera: o tempo passou ou a pessoa não respondeu no prazo. */
export async function simWait(flow: FlowGraph, sim: SimState, names: SimNames): Promise<SimState> {
  const back = sim.wait && resumeFrom(flow, sim.wait, null);
  if (!back) return sim;
  const crossing = flow.nodes.find((n) => n.id === sim.wait!.nodeId)?.type === 'whatsapp';
  const text = crossing ? 'O prazo passou e a pessoa não chegou no WhatsApp.' : back.timedOut ? 'O prazo passou sem resposta.' : 'O tempo passou.';
  const ahead = sim.ahead + Math.max(0, Date.parse(sim.wait!.wakeAt ?? '') - (Date.now() + sim.ahead) || 0);
  return walk(flow, { ...sim, ahead, lines: [...sim.lines, { from: 'note', text }] }, back.start, sim.vars, names);
}

/** Dali em diante a conversa é no WhatsApp, com as respostas que ela deu no Instagram. */
function arrive(flow: FlowGraph, sim: SimState, names: SimNames): Promise<SimState> {
  const { bridge, ...rest } = sim;
  return walk(flow, { ...rest, wait: null }, nextNode(flow, bridge!.nodeId), { mensagem: '', ...(agentHere(flow, 'whatsapp') ? { [ARRIVED]: '1' } : {}) }, names);
}

/** A pessoa mandou a mensagem pronta no WhatsApp. `code` falso: ela apagou o código antes de mandar. */
export async function simArrive(flow: FlowGraph, sim: SimState, code: boolean, names: SimNames): Promise<SimState> {
  const d = flow.nodes.find((n) => n.id === sim.bridge?.nodeId)?.data;
  if (!sim.bridge || sim.bridge.asking || !d) return sim;
  const phone = (d.phoneField && sim.person.fields[d.phoneField]) || '';
  const text = readyText(d.waText, TEST_CODE);
  const here: SimState = {
    ...sim,
    wait: null,
    crossed: true,
    // Outra conversa, em outra conta: os começos do Instagram não valem nela.
    person: { ...sim.person, platform: 'whatsapp', accountId: '', username: null, phone: phone ? `+55${phone}` : '+5511900000000', lastInboundAt: new Date(Date.now() + sim.ahead).toISOString() },
    lines: [...sim.lines, { from: 'note', text: OPENED }, { from: 'person', text: code ? text : text.split('\n')[0] }],
  };
  const note = (t: string): SimState => ({ ...here, bridge: undefined, lines: [...here.lines, { from: 'note', text: t }] });
  if (sim.person.paused) return note('A equipe já tinha assumido no Instagram: o robô não fala, e a equipe é avisada de que ela chegou.');
  if (code) return arrive(flow, here, names);
  if (!phone) return note('Sem o código e sem um telefone guardado, o robô não reconhece a pessoa. A equipe atende.');
  return { ...here, bridge: { ...sim.bridge, asking: true }, lines: [...here.lines, { from: 'robot', message: forChannel('whatsapp', ASK), on: 'whatsapp' }] };
}

/** Campos que os textos podem usar: os de sempre e os que este fluxo guarda. */
export function flowFields(nodes: FlowNode[]): { key: string; label: string }[] {
  const own = nodes
    .filter((n) => n.type === 'setField' && (n.data.field || n.data.fieldLabel))
    .map((n) => ({ key: n.data.field || fieldSlug(n.data.fieldLabel!), label: n.data.fieldLabel || n.data.field! }));
  if (nodes.some((n) => n.type === 'agent')) own.push(...AGENT_FIELDS.map(({ key, label }) => ({ key, label })));
  return [...new Map(own.map((f) => [f.key, f])).values()];
}
