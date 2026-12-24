import { parseField, plain } from './fields';
import { nextNode, optionPayload } from './match';
import {
  durationMs,
  INVALID,
  optionHandle,
  TIMEOUT,
  type FlowCondition,
  type FlowEvent,
  type FlowGraph,
  type FlowMessage,
  type FlowNode,
  type FlowNodeData,
  type FlowPerson,
} from './types';

/**
 * Motor dos fluxos. Anda de bloco em bloco até terminar ou precisar esperar, e devolve o que mudou.
 * Não sabe de banco nem de rede: quem chama diz como enviar. O botão "Testar" usa este mesmo motor.
 */

export interface OutMessage extends FlowMessage {
  buttons?: { title: string; url?: string; payload?: string }[];
  quickReplies?: { title: string; payload: string }[];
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
  makeLead(data: { name: string; phone: string; node: FlowNodeData }): Promise<string>;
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
  optedOut?: boolean;
  vars: Record<string, string>;
  fields: Record<string, string>;
  tagIds: string[];
  removedTagIds: string[];
  events: FlowEvent[];
}

const MAX_STEPS = 60;
const WINDOW_MS = 24 * 3_600_000;
/** Espera curta roda na hora; a longa vai para o relógio, que confere de minuto em minuto. */
const INLINE_MS = 20_000;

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

function holds(c: FlowCondition, all: Record<string, string>, person: FlowPerson, tagIds: string[]): boolean {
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

const wordsOf = (text: string) => plain(text).split(/[^a-z0-9]+/).filter(Boolean);

/**
 * Botão que a pessoa escolheu, tocando ou escrevendo: o título, o número, parte do título ("sim" para "Quero sim")
 * ou o título no meio da frase. Na dúvida entre dois botões, nenhum.
 */
export function chosenOption(data: FlowNodeData, text: string): string | null {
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
  return close.length === 1 ? close[0].id : null;
}

/** O bloco de mensagem espera a pessoa quando tem botão de resposta e alguma saída ligada, seja a do botão ou “Outra resposta”. */
export const waitsForOption = (flow: Pick<FlowGraph, 'nodes' | 'edges'>, nodeId: string): boolean =>
  !!flow.nodes.find((n) => n.id === nodeId)?.data.options?.some((o) => !o.url && o.title.trim()) && flow.edges.some((e) => e.source === nodeId);

/**
 * Mídia sai sozinha quando o canal não aceita as duas coisas juntas: o Instagram não tem legenda nem botão em foto;
 * o WhatsApp tem legenda, mas não com botão.
 */
function parts(platform: FlowPerson['platform'], m: OutMessage): OutMessage[] {
  const { mediaUrl, mediaType, ...rest } = m;
  if (!mediaUrl) return [rest];
  const media: OutMessage = { mediaUrl, ...(mediaType ? { mediaType } : {}) };
  const taps = !!m.quickReplies?.length || !!m.buttons?.some((b) => !b.url);
  const split = platform === 'instagram' ? !!(m.text?.trim() || m.buttons?.length || taps) : taps;
  return split ? [media, rest] : [m];
}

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
    wait: null, goTo: null, handoff: false, vars: { ...input.vars }, fields: { ...person.fields },
    tagIds: [...person.tagIds], removedTagIds: [], events: [],
  };
  const log = (kind: FlowEvent['kind'], nodeId?: string, detail?: string) => {
    const event: FlowEvent = { flowId: flow.id, nodeId, kind, detail };
    out.events.push(event);
    deps.onEvent?.(event);
  };
  const all = () => varsOf(person, out.fields, out.vars);
  if (input.started) log('started');

  const inWindow = () => !!person.lastInboundAt && deps.now() - Date.parse(person.lastInboundAt) < WINDOW_MS;
  const comment = () =>
    out.vars.comentario_id && out.vars.post_id ? { commentId: out.vars.comentario_id, postId: out.vars.post_id } : null;

  async function deliver(node: FlowNode, message: OutMessage) {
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
      log('failed', node.id, err instanceof Error ? err.message : String(err));
    }
  }

  let node = input.start;
  for (let step = 0; node; step++) {
    if (step >= MAX_STEPS) {
      log('failed', node.id, 'O fluxo deu voltas demais sem esperar a pessoa.');
      return out;
    }
    const n: FlowNode = node;
    const d = n.data;
    log('node', n.id);
    let handle: string | undefined;

    switch (n.type) {
      case 'message':
      case 'question': {
        const options = (d.options ?? []).filter((o) => o.title.trim());
        const messages = (d.messages ?? []).filter((m) => m.text?.trim() || m.mediaUrl);
        const queue: OutMessage[] = [];
        for (const [i, m] of messages.entries()) {
          const msg: OutMessage = { ...m, text: m.text ?? '' };
          if (i === messages.length - 1 && options.length) {
            const quick = d.optionStyle === 'quick' && options.every((o) => !o.url);
            if (quick) msg.quickReplies = options.map((o) => ({ title: o.title, payload: optionPayload(flow.id, n.id, o.id) }));
            else msg.buttons = options.map((o) => (o.url ? { title: o.title, url: o.url } : { title: o.title, payload: optionPayload(flow.id, n.id, o.id) }));
          }
          queue.push(...parts(person.platform, msg));
        }
        for (const [i, msg] of queue.entries()) {
          if (i) await deps.sleep(700);
          await deliver(n, msg);
        }
        if (n.type === 'question' || waitsForOption(flow, n.id)) {
          const ms = n.type === 'question' ? durationMs(d.amount, d.unit) : 0;
          out.wait = { nodeId: n.id, waiting: 'reply', wakeAt: ms ? new Date(deps.now() + ms).toISOString() : null };
          return out;
        }
        break;
      }
      case 'commentReply': {
        const c = comment();
        const text = (d.text ?? '').trim();
        if (c && text) {
          try {
            await deps.commentReply(c, text);
          } catch (err) {
            log('failed', n.id, err instanceof Error ? err.message : String(err));
          }
        }
        break;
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
        const test = (c: FlowCondition) => holds(c, all(), person, out.tagIds);
        handle = (d.logic === 'or' ? list.some(test) : list.every(test)) ? 'true' : 'false';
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
        if (value === null) {
          log('invalid', n.id);
          handle = INVALID;
        } else if (d.field) out.fields[d.field] = value;
        break;
      }
      case 'tag':
        if (!d.tagId) break;
        out.tagIds = out.tagIds.filter((t) => t !== d.tagId);
        if (d.remove) out.removedTagIds.push(d.tagId);
        else out.tagIds.push(d.tagId);
        break;
      case 'lead':
        try {
          const result = await deps.makeLead({
            name: (d.nameField ? out.fields[d.nameField] : '') || '',
            phone: (d.phoneField ? out.fields[d.phoneField] : '') || '',
            node: d,
          });
          log('lead', n.id, result);
        } catch (err) {
          log('failed', n.id, err instanceof Error ? err.message : String(err));
        }
        break;
      case 'goTo':
        out.goTo = d.flowId ?? null;
        return out;
      case 'handoff':
        out.handoff = true;
        log('handoff', n.id);
        return out;
      case 'optOut':
        out.optedOut = true;
        log('opted_out', n.id);
        break;
      case 'trigger':
        break;
    }
    node = nextNode(flow, n.id, handle);
  }
  log('finished');
  return out;
}

/** Por onde continua quem estava esperando. `null`: a resposta não serve e a pessoa segue esperando. */
export function resumeFrom(
  flow: FlowGraph,
  wait: { nodeId: string; waiting: 'reply' | 'time' },
  reply: { text: string } | null,
): { start: FlowNode | null; timedOut: boolean } | null {
  const node = flow.nodes.find((n) => n.id === wait.nodeId);
  if (!node) return { start: null, timedOut: false };
  if (!reply) {
    return wait.waiting === 'time'
      ? { start: nextNode(flow, node.id), timedOut: false }
      : { start: nextNode(flow, node.id, TIMEOUT), timedOut: true };
  }
  if (wait.waiting === 'time') return null;
  if (node.type === 'message' || waitsForOption(flow, node.id)) {
    const picked = chosenOption(node.data, reply.text);
    const branch = picked && nextNode(flow, node.id, optionHandle(picked));
    if (branch) return { start: branch, timedOut: false };
    // Escreveu outra coisa, ou o botão não leva a lugar nenhum: segue a saída normal, se houver; senão continua esperando.
    const other = nextNode(flow, node.id);
    return other ? { start: other, timedOut: false } : null;
  }
  return { start: nextNode(flow, node.id), timedOut: false };
}
