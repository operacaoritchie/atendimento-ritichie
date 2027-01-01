import { isUrgent, wantsPerson } from '@/lib/agent/rules';
import { typingMs } from '@/lib/agent/typing';
import { AGENT_FIELDS, MAX_REPLIES_DEFAULT, NO_NOTES, type AgentExit, type AgentNotes, type AgentReply, type AgentTurn } from '@/lib/agent/types';
import { agentHere, agentKey } from './agent-at';
import { ARRIVED, readyText, waLink, waNumber } from './bridge';
import { fillText, firstName, hasLink, parseField, plain } from './fields';
import { nextNode, optionPayload } from './match';
import { afterNight } from './night';
import {
  durationMs,
  INVALID,
  MAX_PAUSE,
  optionHandle,
  replyTexts,
  variantTexts,
  RETRIES,
  TIMEOUT,
  type FlowCondition,
  type FlowEvent,
  type FlowGraph,
  type FlowMessage,
  type FlowNode,
  type FlowNodeData,
  type FlowPerson,
  type FlowTemplate,
} from './types';

/**
 * Motor dos fluxos. Anda de bloco em bloco até terminar ou precisar esperar, e devolve o que mudou.
 * Não sabe de banco nem de rede: quem chama diz como enviar. O botão "Testar" usa este mesmo motor.
 */

export interface OutMessage extends FlowMessage {
  buttons?: { title: string; url?: string; payload?: string }[];
  quickReplies?: { title: string; payload: string }[];
  /** Só no WhatsApp: as opções viram uma lista de tocar, ou o único link vira botão. */
  as?: 'list' | 'link';
}

export interface FlowDeps {
  now(): number;
  random(): number;
  sleep(ms: number): Promise<void>;
  /** Mensagem no Direct ou no WhatsApp. Lança se não saiu. */
  send(message: OutMessage): Promise<void>;
  /** A única resposta por Direct que o Instagram deixa mandar a quem só comentou. */
  privateReply(comment: { postId: string; commentId: string }, message: OutMessage): Promise<void>;
  commentReply(comment: { postId: string; commentId: string }, text: string): Promise<void>;
  /** Modelo aprovado do WhatsApp, fora da janela. Lança se não saiu. */
  sendTemplate(data: { template: FlowTemplate; phone: string; params: string[] }): Promise<void>;
  makeLead(data: { name: string; phone: string; answers: Record<string, string>; node: FlowNodeData }): Promise<string>;
  /** Guarda a passagem para o WhatsApp e devolve o código que identifica a pessoa quando ela chegar. */
  openBridge(data: { nodeId: string; phone: string }): Promise<string>;
  /** A pessoa segue a conta no Instagram? `null`: não deu para saber. */
  follows(): Promise<boolean | null>;
  /** Uma resposta do Agente de IA. Lança se não houver. Sem isto, o bloco passa a conversa para a equipe. */
  agent?(turn: AgentTurn): Promise<AgentReply>;
  /** Mostra “digitando…” para a pessoa. Nunca lança. */
  typing?(): Promise<void>;
  /** Etapa em que o card da pessoa está. Null: ainda não tem card. */
  stage?(): Promise<string | null>;
  /** Cada acontecimento na hora em que ocorre (o teste mostra na conversa). */
  onEvent?(event: FlowEvent): void;
}

export interface FlowWait {
  nodeId: string;
  waiting: 'reply' | 'time';
  wakeAt: string | null;
}

export interface FlowRunResult {
  wait: FlowWait | null;
  goTo: string | null;
  handoff: boolean;
  /** A equipe foi chamada, mas o robô continua atendendo os botões. */
  callTeam?: boolean;
  /** Algum bloco aproveitou o que a pessoa escreveu: uma Condição sobre a mensagem deu “Sim”, ou a resposta foi guardada. */
  understood: boolean;
  optedOut?: boolean;
  vars: Record<string, string>;
  fields: Record<string, string>;
  tagIds: string[];
  removedTagIds: string[];
  events: FlowEvent[];
}

/** O canal está sem espaço para mais envios agora: a mensagem não saiu, mas pode sair daqui a pouco. */
export class FlowBusy extends Error {
  constructor(readonly waitMs: number) {
    super('O canal está recebendo mensagens demais agora.');
  }
}

/** A pessoa pediu para sair enquanto a IA pensava: a resposta não sai. */
export class PersonLeft extends Error {}

/** Guardado na conversa enquanto uma mensagem espera a vez: bloco e parte em que ficou, e desde quando espera. */
const QUEUED_AT = 'fila_em';
const QUEUED_SINCE = 'fila_desde';
/** O código que já foi guardado para uma mensagem que ficou na fila. */
const codeKey = (nodeId: string) => `codigo:${nodeId}`;
/** Depois disso a mensagem já não faz sentido para a pessoa. */
const QUEUE_LIMIT_MS = 12 * 3_600_000;
const QUEUE_WAIT_MS = { min: 1000, max: 5 * 60_000 };

/** A rodada parou porque o canal estava cheio, e a mensagem sai depois. */
export const isQueued = (r: Pick<FlowRunResult, 'wait' | 'vars'>): boolean => r.wait?.waiting === 'time' && r.vars[QUEUED_AT] !== undefined;

const MAX_STEPS = 60;
const WINDOW_MS = 24 * 3_600_000;
/** Espera curta roda na hora; a longa vai para o relógio, que confere de minuto em minuto. */
const INLINE_MS = 20_000;

/** Soma das pausas entre mensagens em uma rodada. O banco solta a pessoa em 90 segundos: a conversa não pode passar disso. */
const PAUSE_BUDGET_MS = 30_000;
const GAP_MS = 700;
/** Quantas vezes o robô já pediu de novo neste bloco. */
const triesKey = (nodeId: string) => `tentativas:${nodeId}`;
/** O que o agente já fez com esta pessoa: quantas respostas deu e o que anotou. */
function agentMemo(raw?: string): { replies: number; notes: AgentNotes } {
  try {
    const v = JSON.parse(raw ?? '{}') as { replies?: number; notes?: Partial<AgentNotes> };
    return { replies: Number(v.replies) || 0, notes: { ...NO_NOTES, ...v.notes } };
  } catch {
    return { replies: 0, notes: NO_NOTES };
  }
}
/** A equipe devolveu a conversa: o agente mantém o que anotou, e a conta de respostas recomeça. */
export function renewAgent(vars: Record<string, string>, nodeId: string): Record<string, string> {
  const out = { ...vars, [agentKey(nodeId)]: JSON.stringify({ ...agentMemo(vars[agentKey(nodeId)]), replies: 0 }) };
  delete out[QUEUED_AT];
  delete out[QUEUED_SINCE];
  return out;
}
export const asksAgain = (d: Pick<FlowNodeData, 'fieldType' | 'retryText'>): boolean => !!d.retryText?.trim() && !!d.fieldType && d.fieldType !== 'text';

/** A pergunta que trouxe a resposta até este bloco, mesmo com condições no meio. */
function askerOf(flow: Pick<FlowGraph, 'nodes' | 'edges'>, nodeId: string): FlowNode | null {
  const seen = new Set([nodeId]);
  const queue = [nodeId];
  for (const id of queue)
    for (const e of flow.edges) {
      if (e.target !== id || e.sourceHandle === TIMEOUT || seen.has(e.source)) continue;
      seen.add(e.source);
      const node = flow.nodes.find((n) => n.id === e.source);
      if (node?.type === 'question') return node;
      queue.push(e.source);
    }
  return null;
}
/** Prazo para responder, em milissegundos. Quem pede de novo usa o prazo da pergunta. Zero: sem prazo. */
export function answerDeadline(flow: Pick<FlowGraph, 'nodes' | 'edges'>, nodeId: string): number {
  const node = flow.nodes.find((n) => n.id === nodeId);
  const asker = node?.type === 'setField' ? askerOf(flow, nodeId) : node;
  return asker?.type === 'question' ? durationMs(asker.data.amount, asker.data.unit) : 0;
}

/** A pergunta espera texto: tem opções, ou a resposta vai ser guardada. Pergunta que pede uma foto para a equipe fica de fora. */
export function needsText(flow: Pick<FlowGraph, 'nodes' | 'edges'>, nodeId: string): boolean {
  const node = flow.nodes.find((n) => n.id === nodeId);
  if (node?.type === 'setField' || node?.type === 'agent') return true;
  if (node?.type !== 'question') return false;
  return (node.data.options ?? []).some((o) => o.title.trim()) || nextNode(flow, nodeId)?.type === 'setField';
}

/** O que uma Condição pode conferir sobre a pessoa. */
export function varsOf(person: FlowPerson, fields: Record<string, string>, vars: Record<string, string>): Record<string, string> {
  const name = (person.name ?? '').trim();
  return {
    ...fields,
    ...vars,
    nome: fields.nome ?? name,
    usuario: person.username ?? '',
    mensagem: vars.mensagem ?? '',
  };
}

function holds(c: FlowCondition, all: Record<string, string>, person: FlowPerson, tagIds: string[], follows: boolean | null): boolean {
  // Sem saber, vale como quem segue: ninguém é cobrado de seguir por engano.
  if (c.field === 'follows') return (follows !== false) === (c.op !== 'notEquals');
  if (c.field === 'tag') return tagIds.includes(c.value) === (c.op !== 'notEquals' && c.op !== 'notExists');
  const key = c.field.startsWith('field:') ? c.field.slice(6) : c.field === 'message' ? 'mensagem' : c.field === 'name' ? 'nome' : c.field;
  const actual = c.field === 'platform' ? person.platform : (all[key] ?? '');
  const a = plain(actual);
  const b = plain(c.value ?? '');
  switch (c.op) {
    case 'equals':
      return a === b;
    case 'notEquals':
      return a !== b;
    case 'contains':
      return b !== '' && a.includes(b);
    case 'exists':
      return a !== '';
    case 'notExists':
      return a === '';
    case 'gt':
      return a !== '' && Number(a) > Number(b);
    case 'lt':
      return a !== '' && Number(a) < Number(b);
  }
}

/** O que a pessoa respondeu neste fluxo, com o nome que quem montou deu a cada campo. Nome e telefone já têm lugar no card. */
export function answersOf(flow: Pick<FlowGraph, 'nodes'>, fields: Record<string, string>, lead: FlowNodeData): Record<string, string> {
  const out: Record<string, string> = {};
  if (flow.nodes.some((n) => n.type === 'agent')) for (const f of AGENT_FIELDS) if (fields[f.key]) out[f.label] = fields[f.key];
  for (const { type, data: d } of flow.nodes) {
    if (type !== 'setField' || !d.field || d.field === lead.nameField || d.field === lead.phoneField) continue;
    const value = fields[d.field];
    if (value) out[d.fieldLabel?.trim() || d.field] = value;
  }
  return out;
}

const wordsOf = (text: string) => plain(text).split(/[^a-z0-9]+/).filter(Boolean);

/** Palavras que não mudam o sentido de uma escolha: "às 13h, por favor" é "13h". Na dúvida, a palavra fica de fora desta lista. */
const LINKING = new Set(
  ('a o as os um uma e de do da dos das no na nos nas em ao aos para pra pro por com eu me mim meu minha que quero queria gostaria ' +
    'prefiro escolho acho seria pode ser posso consigo vou esta ta otimo perfeito mesmo favor sim ok oi ola bom boa dia tarde noite obrigado obrigada horario hora horas melhor fica').split(' '),
);

/**
 * Botão que a pessoa escolheu, tocando ou escrevendo: o título, o número, parte do título ("sim" para "Quero sim")
 * ou o título no meio da frase. Na dúvida entre dois botões, nenhum.
 * Com `strict`, o título no meio da frase só vale se o resto for palavra de ligação: "quero reservar mas estou grávida" não é "Quero reservar".
 */
export function chosenOption(data: FlowNodeData, text: string, strict = false): string | null {
  const said = plain(text);
  const taps = (data.options ?? []).filter((o) => !o.url);
  const exact = taps.find((o) => plain(o.title) === said) ?? (/^\d{1,2}$/.test(said) ? taps[Number(said) - 1] : undefined);
  if (exact) return exact.id;
  const mine = wordsOf(text);
  if (!mine.length) return null;
  const close = taps.filter((o) => {
    const title = wordsOf(o.title);
    // "não quero" não é "Quero".
    if (!title.length || mine.includes('nao') !== title.includes('nao')) return false;
    return mine.every((w) => title.includes(w)) || title.every((w) => mine.includes(w));
  });
  if (close.length !== 1) return null;
  const title = wordsOf(close[0].title);
  return strict && !mine.every((w) => title.includes(w) || LINKING.has(w)) ? null : close[0].id;
}

/**
 * O botão escolhido na pergunta. Se a frase traz outro assunto, ela segue inteira por “Outra resposta”, onde o fluxo a lê.
 * Sem essa saída, ou se ela leva ao mesmo lugar que o botão, vale o título no meio da frase, para ninguém ficar sem resposta.
 */
function pickedOption(flow: Pick<FlowGraph, 'nodes' | 'edges'>, nodeId: string, text: string): string | null {
  const data = flow.nodes.find((n) => n.id === nodeId)?.data;
  if (!data) return null;
  const sure = chosenOption(data, text, true);
  if (sure) return sure;
  const loose = chosenOption(data, text);
  const other = nextNode(flow, nodeId);
  return loose && (!other || nextNode(flow, nodeId, optionHandle(loose))?.id === other.id) ? loose : null;
}

/** O bloco de mensagem espera a pessoa quando tem botão de resposta e alguma saída ligada, seja a do botão ou “Outra resposta”. */
export const waitsForOption = (flow: Pick<FlowGraph, 'nodes' | 'edges'>, nodeId: string): boolean =>
  !!flow.nodes.find((n) => n.id === nodeId && n.data.via !== 'template')?.data.options?.some((o) => !o.url && o.title.trim()) && flow.edges.some((e) => e.source === nodeId);

/**
 * Mídia sai sozinha quando o canal não aceita as duas coisas juntas: o Instagram não tem legenda nem botão em foto;
 * o WhatsApp tem legenda, mas não com botão nem com lista.
 */
function parts(platform: FlowPerson['platform'], m: OutMessage): OutMessage[] {
  const { mediaUrl, mediaType, ...rest } = m;
  if (!mediaUrl) return [rest];
  // O Instagram não recebe arquivo: vai o link.
  if (platform === 'instagram' && mediaType === 'file') return [{ ...rest, text: [m.text, mediaUrl].filter((t) => t?.trim()).join('\n') }];
  const media: OutMessage = { mediaUrl, ...(mediaType ? { mediaType } : {}) };
  const taps = !!m.quickReplies?.length || !!m.buttons?.some((b) => !b.url);
  const split = platform === 'instagram' ? !!(m.text?.trim() || m.buttons?.length || taps) : taps || m.buttons?.length === 1;
  return split ? [media, rest] : [m];
}

const EXIT_WHY: Record<AgentExit, string> = {
  reservar: 'Quer reservar',
  proxima: 'Quer a próxima edição',
  urgencia: 'Urgência',
  equipe: 'A IA precisou da equipe',
};

export async function runFlow(input: {
  flow: FlowGraph;
  person: FlowPerson;
  vars: Record<string, string>;
  /** Primeiro bloco a executar; null quando a saída não leva a lugar nenhum. */
  start: FlowNode | null;
  started?: boolean;
  deps: FlowDeps;
}): Promise<FlowRunResult> {
  const { flow, person, deps } = input;
  const out: FlowRunResult = {
    wait: null, goTo: null, handoff: false, understood: false, vars: { ...input.vars }, fields: { ...person.fields },
    tagIds: [...person.tagIds], removedTagIds: [], events: [],
  };
  const remindAt = (ms: number) => new Date(afterNight(deps.now() + ms, deps.now(), person.lastInboundAt)).toISOString();
  const log = (kind: FlowEvent['kind'], nodeId?: string, detail?: string) => {
    const event: FlowEvent = { flowId: flow.id, nodeId, kind, detail };
    out.events.push(event);
    deps.onEvent?.(event);
  };
  const all = () => varsOf(person, out.fields, out.vars);
  /** Por que o agente saiu da conversa: vai junto quando a equipe é chamada, para o histórico do card. */
  let why: string | undefined;
  if (input.started) log('started');

  const inWindow = () => !!person.lastInboundAt && deps.now() - Date.parse(person.lastInboundAt) < WINDOW_MS;
  const comment = () =>
    out.vars.comentario_id && out.vars.post_id ? { commentId: out.vars.comentario_id, postId: out.vars.post_id } : null;

  /** O que o canal recusou por excesso sobe para a fila; o resto é falha deste bloco e o fluxo segue. */
  const failed = (node: FlowNode, err: unknown) => {
    if (err instanceof FlowBusy) throw err;
    log('failed', node.id, err instanceof Error ? err.message : String(err));
  };

  async function deliver(node: FlowNode, raw: OutMessage) {
    const message = raw.text ? { ...raw, text: fillText(raw.text, out.fields, person.name) } : raw;
    const c = comment();
    // Quem só comentou ainda não abriu conversa: vale uma resposta por comentário.
    const byComment = !inWindow() && c && !out.vars.direct_enviado;
    if (!inWindow() && !byComment) return void log('blocked_window', node.id);
    // Sem gastar a única resposta: a foto não vai, mas o texto ainda pode ir.
    if (byComment && message.mediaUrl) return void log('failed', node.id, 'A mídia não sai para quem só comentou: o Instagram aceita texto e botões até a pessoa responder.');
    try {
      if (byComment) {
        out.vars.direct_enviado = '1';
        await deps.privateReply(c, message);
      } else await deps.send(message);
      log('sent', node.id);
    } catch (err) {
      // Não saiu: a única resposta por comentário continua valendo.
      if (byComment && err instanceof FlowBusy) delete out.vars.direct_enviado;
      failed(node, err);
    }
  }

  /** Fora da janela só sai modelo aprovado, e para isso é preciso ter o telefone e todas as variáveis. */
  async function deliverTemplate(node: FlowNode) {
    const { template: t, phoneField } = node.data;
    if (!t?.name) return void log('failed', node.id, 'O bloco está sem modelo.');
    const phone = (phoneField ? out.fields[phoneField] : person.phone) || '';
    if (!phone) return void log('failed', node.id, 'Não há telefone para mandar o modelo.');
    const values = all();
    // O que a pessoa escreve sai pelo número oficial para o telefone que ela informou: link e texto longo não passam.
    const typed = new Set(flow.nodes.filter((n) => n.type === 'setField' && (n.data.fieldType ?? 'text') === 'text').map((n) => n.data.field));
    const params = t.params.map((p) => {
      if (p.from === 'text') return (p.value ?? '').trim();
      return p.from === 'name' ? firstName(values.nome) : (out.fields[p.value ?? ''] ?? '').replace(/\s+/g, ' ').trim();
    });
    if (params.some((p) => !p)) return void log('failed', node.id, 'Falta o valor de uma variável do modelo.');
    if (t.params.some((p, i) => p.from === 'field' && typed.has(p.value) && (hasLink(params[i]) || params[i].length > 60)))
      return void log('failed', node.id, 'A resposta da pessoa tem link ou passa de 60 letras. O modelo não foi enviado.');
    try {
      await deps.sendTemplate({ template: t, phone, params });
      log('sent', node.id);
    } catch (err) {
      failed(node, err);
    }
  }

  async function lead(node: FlowNode, data: FlowNodeData) {
    try {
      const result = await deps.makeLead({
        name: (data.nameField ? out.fields[data.nameField] : '') || '',
        phone: (data.phoneField ? out.fields[data.phoneField] : '') || '',
        answers: answersOf(flow, out.fields, data),
        node: data,
      });
      log('lead', node.id, result);
    } catch (err) {
      log('failed', node.id, err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * O que a pergunta diz no lugar dos textos dela: a retomada escrita pela IA ou uma das variações.
   * Null: os textos do bloco. Vazio: a IA achou melhor não chamar. Fica guardado para a fila não sortear nem cobrar de novo.
   */
  async function otherText(n: FlowNode, queued: boolean): Promise<string | null> {
    const key = `retomada:${n.id}`;
    if (queued) return out.vars[key] ?? null;
    delete out.vars[key];
    const d = n.data;
    let text: string | null = null;
    const brain = agentHere(flow, person.platform, out.vars);
    if (d.followMode === 'ai' && brain && deps.agent && inWindow()) {
      const memo = agentMemo(out.vars[agentKey(brain.id)]);
      try {
        const reply = await deps.agent({ base: brain.data.base ?? '', can: brain.data.can ?? {}, known: memo.notes, followUp: { guide: d.followGuide ?? '' } });
        text = reply.exit ? '' : reply.texts.join(' ');
      } catch (err) {
        // Sem a IA, saem os textos fixos: a retomada não se perde.
        log('failed', n.id, err instanceof Error ? err.message : String(err));
      }
    }
    if (text === null) {
      const variants = variantTexts(d);
      const pick = variants.length ? Math.floor(deps.random() * (variants.length + 1)) : 0;
      if (pick) text = variants[Math.min(pick, variants.length) - 1];
    }
    if (text !== null) out.vars[key] = text;
    return text;
  }

  let node = input.start;
  /** Parte do bloco que está saindo. Só o bloco que estava na fila começa do meio. */
  let part = 0;
  let queued = false;
  let pauseLeft = PAUSE_BUDGET_MS;
  /** Fluxo com o agente fala no ritmo de quem digita, também nas mensagens prontas. */
  const typed = !!agentHere(flow, person.platform);
  async function rest(wanted: number) {
    const ms = Math.min(wanted, Math.max(GAP_MS, pauseLeft));
    pauseLeft -= ms;
    if (typed) await deps.typing?.();
    await deps.sleep(ms);
  }
  const leaveQueue = () => {
    part = 0;
    queued = false;
    delete out.vars[QUEUED_AT];
    delete out.vars[QUEUED_SINCE];
  };
  // Só vale para o bloco que estava na fila: quem tocou em outro botão enquanto esperava começa limpo.
  const at = out.vars[QUEUED_AT]?.split(':');
  if (at && at[0] === node?.id) {
    part = Number(at[1]) || 0;
    queued = true;
  } else leaveQueue();
  for (let step = 0; node; step++) {
    if (step >= MAX_STEPS) {
      log('failed', node.id, 'O fluxo deu voltas demais sem esperar a pessoa.');
      return out;
    }
    const n: FlowNode = node;
    const d = n.data;
    if (!queued) log('node', n.id);
    let handle: string | undefined;

    try {
      switch (n.type) {
        case 'message':
        case 'question': {
          if (n.type === 'message' && d.via === 'template') {
            await deliverTemplate(n);
            break;
          }
          const options = (d.options ?? []).filter((o) => o.title.trim());
          const other = n.type === 'question' ? await otherText(n, queued) : null;
          const messages: FlowMessage[] = other === null ? (d.messages ?? []).filter((m) => m.text?.trim() || m.mediaUrl) : other ? [{ text: other }] : [];
          const queue: { message: OutMessage; wait: number }[] = [];
          for (const [i, { pause, ...m }] of messages.entries()) {
            const msg: OutMessage = { ...m, text: m.text ?? '' };
            if (i === messages.length - 1 && options.length) {
              const quick = d.optionStyle === 'quick' && options.every((o) => !o.url);
              if (quick) msg.quickReplies = options.map((o) => ({ title: o.title, payload: optionPayload(flow.id, n.id, o.id) }));
              else msg.buttons = options.map((o) => (o.url ? { title: o.title, url: o.url } : { title: o.title, payload: optionPayload(flow.id, n.id, o.id) }));
            }
            const wait = pause ? Math.min(MAX_PAUSE, pause) * 1000 : typed ? typingMs(msg.text ?? '') : GAP_MS;
            queue.push(...parts(person.platform, msg).map((message, j) => ({ message, wait: j ? GAP_MS : wait })));
          }
          for (let i = part; i < queue.length; i++) {
            if (i > part) await rest(queue[i].wait);
            part = i;
            await deliver(n, queue[i].message);
          }
          if (n.type === 'question' || waitsForOption(flow, n.id)) {
            delete out.vars[`retomada:${n.id}`];
            leaveQueue();
            const ms = answerDeadline(flow, n.id);
            out.wait = { nodeId: n.id, waiting: 'reply', wakeAt: ms ? remindAt(ms) : null };
            return out;
          }
          break;
        }
        case 'commentReply': {
          const c = comment();
          const texts = replyTexts(d);
          const text = texts[Math.min(texts.length - 1, Math.floor(deps.random() * texts.length))];
          // Comentário de live não aceita resposta pública: a pessoa segue direto para a mensagem no privado.
          if (c && text && !out.vars.comentario_live) {
            try {
              await deps.commentReply(c, text);
            } catch (err) {
              failed(n, err);
            }
          }
          break;
        }
        case 'whatsapp': {
          // Já está no WhatsApp: não há para onde passar.
          if (person.platform === 'whatsapp') break;
          // Qualquer falha daqui em diante é “Não chegou”, nunca “Chegou”.
          handle = TIMEOUT;
          const number = waNumber(d.waNumber);
          if (!number) {
            log('failed', n.id, 'O bloco está sem o número do WhatsApp.');
            break;
          }
          try {
            out.vars[codeKey(n.id)] ??= await deps.openBridge({ nodeId: n.id, phone: (d.phoneField && out.fields[d.phoneField]) || '' });
          } catch (err) {
            failed(n, err);
            break;
          }
          await deliver(n, { text: d.text ?? '', buttons: [{ title: d.buttonText?.trim() || 'Abrir o WhatsApp', url: waLink(number, readyText(d.waText, out.vars[codeKey(n.id)])) }] });
          delete out.vars[codeKey(n.id)];
          leaveQueue();
          out.wait = { nodeId: n.id, waiting: 'time', wakeAt: remindAt(Math.min(durationMs(d.amount, d.unit) || WINDOW_MS, WINDOW_MS)) };
          return out;
        }
        case 'delay': {
          const ms = durationMs(d.amount, d.unit);
          if (ms > INLINE_MS) {
            out.wait = { nodeId: n.id, waiting: 'time', wakeAt: new Date(deps.now() + ms).toISOString() };
            return out;
          }
          if (ms) await deps.sleep(ms);
          break;
        }
        case 'condition': {
          const list = d.conditions ?? [];
          const follows = list.some((c) => c.field === 'follows') ? await deps.follows() : null;
          const test = (c: FlowCondition) => holds(c, all(), person, out.tagIds, follows);
          handle = (d.logic === 'or' ? list.some(test) : list.every(test)) ? 'true' : 'false';
          if (handle === 'true' && list.some((c) => c.field === 'message')) out.understood = true;
          break;
        }
        case 'split': {
          const paths = (d.paths ?? []).filter((p) => p.weight > 0);
          let left = deps.random() * paths.reduce((s, p) => s + p.weight, 0);
          const pick = paths.find((p) => (left -= p.weight) < 0) ?? paths[paths.length - 1];
          handle = pick ? `path:${pick.id}` : 'none';
          break;
        }
        case 'setField': {
          const value = parseField(d.fieldType, out.vars.mensagem ?? '');
          const tries = Number(out.vars[triesKey(n.id)] ?? 0);
          if (value === null) {
            if (!queued) log('invalid', n.id);
            if (asksAgain(d) && tries < (d.retries || RETRIES)) {
              await deliver(n, { text: d.retryText! });
              out.vars[triesKey(n.id)] = String(tries + 1);
              leaveQueue();
              const ms = answerDeadline(flow, n.id);
              out.wait = { nodeId: n.id, waiting: 'reply', wakeAt: ms ? remindAt(ms) : null };
              return out;
            }
            handle = INVALID;
          }
          delete out.vars[triesKey(n.id)];
          if (value !== null && d.field) {
            out.fields[d.field] = value;
            out.understood = true;
          }
          break;
        }
        case 'tag':
          if (!d.tagId) break;
          out.tagIds = out.tagIds.filter((t) => t !== d.tagId);
          if (d.remove) out.removedTagIds.push(d.tagId);
          else out.tagIds.push(d.tagId);
          break;
        case 'lead':
          await lead(n, d);
          break;
        case 'agent': {
          const said = out.vars.mensagem ?? '';
          const memo = agentMemo(out.vars[agentKey(n.id)]);
          // Quem veio do Instagram já disse lá o que quer: o agente não pergunta de novo.
          if (!out.vars[agentKey(n.id)] && out.vars[ARRIVED]) memo.notes = Object.fromEntries(AGENT_FIELDS.map((f) => [f.note, out.fields[f.key] ?? ''])) as unknown as AgentNotes;
          // A única mensagem que quem só comentou pode receber já saiu: não adianta pedir uma resposta que não sai.
          const mute = !inWindow() && !!comment() && !!out.vars.direct_enviado;
          const stage = d.stages?.length ? await deps.stage?.() : null;
          let exit: AgentExit | null = null;
          let reply: AgentReply | null = null;
          // Urgência e pedido de pessoa não dependem da IA.
          if (isUrgent(said)) exit = 'urgencia';
          else if (wantsPerson(said)) [exit, why] = ['equipe', 'Pediu para falar com uma pessoa'];
          else if (memo.replies >= (d.maxReplies || MAX_REPLIES_DEFAULT)) [exit, why] = ['equipe', 'A IA chegou ao limite de respostas desta conversa'];
          else if (stage && !d.stages!.includes(stage)) [exit, why] = ['equipe', 'O card está em uma etapa que a IA não atende'];
          else if (!mute) {
            try {
              if (!deps.agent) throw new Error('Neste ensaio a IA não responde. Para ver as respostas dela, use o botão Testar da tela.');
              await deps.typing?.();
              reply = await deps.agent({ base: d.base ?? '', can: d.can ?? {}, known: memo.notes });
              exit = reply.exit;
              out.understood = true;
            } catch (err) {
              if (err instanceof PersonLeft) {
                out.optedOut = true;
                log('opted_out', n.id);
                return out;
              }
              log('failed', n.id, err instanceof Error ? err.message : String(err));
              [exit, why] = ['equipe', 'A IA não conseguiu responder'];
            }
          }
          if (reply) {
            const hadDay = !!memo.notes.day;
            const hadTime = !!memo.notes.time;
            for (const { note, key } of AGENT_FIELDS) {
              if (!reply.notes[note]) continue;
              memo.notes = { ...memo.notes, [note]: reply.notes[note] };
              if (d.can?.notes) out.fields[key] = reply.notes[note];
            }
            if (exit === 'reservar' && !(memo.notes.day && memo.notes.time)) {
              log('failed', n.id, 'O agente quis pedir a reserva sem dia ou horário.');
              [exit, why] = ['equipe', 'Quer reservar, mas faltou o dia ou o horário'];
            }
            if (!hadDay && memo.notes.day && d.interestStageId && (!exit || exit === 'equipe')) await lead(n, { stageId: d.interestStageId, moveExisting: true });
            // O horário dito depois do dia também vai para o card, sem mudar quem já está nele de etapa.
            else if (!hadTime && memo.notes.time && d.can?.notes && d.interestStageId && (!exit || exit === 'equipe')) await lead(n, { stageId: d.interestStageId, moveExisting: false });
          }
          if (!exit && reply) {
            // Quem só comentou recebe uma mensagem até responder: a resposta vai inteira nela.
            const texts = inWindow() ? reply.texts : [reply.texts.join('\n\n')];
            for (const [i, text] of texts.entries()) {
              if (i) await rest(typingMs(text));
              const last = i === texts.length - 1 && reply.buttons.length > 0;
              await deliver(n, { text, ...(last ? { buttons: reply.buttons.map((title, j) => ({ title, payload: optionPayload(flow.id, n.id, `r${j}`) })) } : {}) });
            }
            memo.replies++;
          }
          out.vars[agentKey(n.id)] = JSON.stringify(memo);
          if (!exit) {
            leaveQueue();
            const ms = durationMs(d.amount, d.unit);
            out.wait = { nodeId: n.id, waiting: 'reply', wakeAt: ms ? remindAt(ms) : null };
            return out;
          }
          why ??= EXIT_WHY[exit];
          handle = optionHandle(exit);
          // Saída sem ligação: ninguém fica sem resposta, a equipe assume.
          if (!nextNode(flow, n.id, handle)) {
            out.handoff = true;
            log('handoff', n.id, why);
            return out;
          }
          break;
        }
        case 'goTo':
          out.goTo = d.flowId ?? null;
          return out;
        case 'handoff':
          if (d.keepButtons) out.callTeam = true;
          else out.handoff = true;
          log('handoff', n.id, why);
          return out;
        case 'optOut':
          out.optedOut = true;
          log('opted_out', n.id);
          break;
        case 'trigger':
          break;
      }
    } catch (err) {
      if (!(err instanceof FlowBusy)) throw err;
      const since = out.vars[QUEUED_SINCE] ?? new Date(deps.now()).toISOString();
      if (deps.now() - Date.parse(since) < QUEUE_LIMIT_MS) {
        const ms = Math.min(QUEUE_WAIT_MS.max, Math.max(QUEUE_WAIT_MS.min, err.waitMs));
        Object.assign(out.vars, { [QUEUED_AT]: `${n.id}:${part}`, [QUEUED_SINCE]: since });
        out.wait = { nodeId: n.id, waiting: 'time', wakeAt: new Date(deps.now() + ms).toISOString() };
        return out;
      }
      log('failed', n.id, 'A mensagem ficou 12 horas na fila e não saiu.');
    }
    leaveQueue();
    node = nextNode(flow, n.id, handle);
  }
  log('finished');
  return out;
}

/** O nome do botão que a pessoa escolheu, para guardar “R$ 20 a 40 mil” e não “2”. */
export const optionTitle = (flow: Pick<FlowGraph, 'nodes' | 'edges'>, nodeId: string, text: string): string | null => {
  const id = pickedOption(flow, nodeId, text);
  return (id && flow.nodes.find((n) => n.id === nodeId)?.data.options?.find((o) => o.id === id)?.title) || null;
};

const PHRASE_MAX = 120;
/** A frase para a lista “O que o robô não entendeu”: curta e sem telefone, documento nem e-mail. */
export const phraseForList = (text: string): string =>
  text
    .replace(/\S+@\S+/g, '[e-mail]')
    .replace(/\+?\d[\d\s().-]{4,}\d/g, '[número]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, PHRASE_MAX);

/**
 * O que registrar da resposta de quem estava em uma pergunta. Só conta como “não entendeu” quando havia opções,
 * a frase não era nenhuma delas e o robô passou para a equipe (ou ficou parado) sem nenhum bloco aproveitar o texto.
 */
export function replyEvent(flow: FlowGraph, nodeId: string, text: string, end: { handoff: boolean; understood: boolean } | null): FlowEvent {
  const at = { flowId: flow.id, nodeId };
  const picked = optionTitle(flow, nodeId, text);
  if (picked) return { ...at, kind: 'choice', detail: picked };
  const hasOptions = !!flow.nodes.find((n) => n.id === nodeId)?.data.options?.some((o) => !o.url && o.title.trim());
  const phrase = phraseForList(text);
  const lost = !end || (end.handoff && !end.understood);
  return hasOptions && lost && phrase ? { ...at, kind: 'unknown', detail: phrase } : { ...at, kind: 'reply' };
}

/** Por onde continua quem estava esperando. `null`: a resposta não serve e a pessoa segue esperando. */
export function resumeFrom(
  flow: FlowGraph,
  wait: { nodeId: string; waiting: 'reply' | 'time'; vars?: Record<string, string> },
  reply: { text: string } | null,
): { start: FlowNode | null; timedOut: boolean } | null {
  const node = flow.nodes.find((n) => n.id === wait.nodeId);
  if (!node) return { start: null, timedOut: false };
  if (!reply) {
    // A mensagem deste bloco estava na fila: ele continua de onde parou.
    if (wait.vars?.[QUEUED_AT]?.startsWith(`${node.id}:`)) return { start: node, timedOut: false };
    // A saída normal é “Chegou”: quem passou do prazo segue pela outra.
    if (node.type === 'whatsapp') return { start: nextNode(flow, node.id, TIMEOUT), timedOut: true };
    if (wait.waiting === 'time') return { start: nextNode(flow, node.id), timedOut: false };
    const asker = node.type === 'setField' ? askerOf(flow, node.id) : node;
    return { start: asker && nextNode(flow, asker.id, TIMEOUT), timedOut: true };
  }
  if (wait.waiting === 'time') return null;
  // O robô pediu de novo: o mesmo bloco confere a resposta nova.
  if (node.type === 'setField') return { start: node, timedOut: false };
  // O agente lê cada mensagem até sair por um dos caminhos dele.
  if (node.type === 'agent') return { start: node, timedOut: false };
  if (node.type === 'message' || waitsForOption(flow, node.id)) {
    const picked = pickedOption(flow, node.id, reply.text);
    const branch = picked && nextNode(flow, node.id, optionHandle(picked));
    if (branch) return { start: branch, timedOut: false };
    // Escreveu outra coisa, ou o botão não leva a lugar nenhum: segue a saída normal, se houver; senão continua esperando.
    const other = nextNode(flow, node.id);
    return other ? { start: other, timedOut: false } : null;
  }
  return { start: nextNode(flow, node.id), timedOut: false };
}
