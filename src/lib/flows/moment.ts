import { waitsForOption } from './run';
import { durationMs, startsByComment, TIMEOUT, type FlowEdge, type FlowNode, type FlowPlatform } from './types';

/**
 * Em que momento da conversa a pessoa está quando chega em cada bloco. É o que deixa “Mensagem no privado”
 * se adaptar sozinha: quem monta o fluxo não precisa saber a regra das 24 horas.
 *
 * comment: só comentou, vale a única resposta ao comentário. used: essa resposta já saiu e a pessoa não respondeu.
 * open: respondeu há menos de 24 horas. closed: já passaram 24 horas.
 */
export type Moment = 'comment' | 'used' | 'open' | 'closed';

const DAY_MS = 24 * 3_600_000;
const MAX_WALK = 5000;

export function momentsOf(nodes: FlowNode[], edges: FlowEdge[]): Map<string, Set<Moment>> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out = new Map<string, Set<Moment>>();
  const seen = new Set<string>();
  const queue: { id: string; at: Moment; ms: number }[] = nodes
    .filter((n) => n.type === 'trigger')
    .map((n) => ({ id: n.id, at: startsByComment(n.data.trigger) ? 'comment' : 'open', ms: 0 }));

  for (let i = 0; i < queue.length && i < MAX_WALK; i++) {
    const { id, at, ms } = queue[i];
    const n = byId.get(id);
    const key = `${id}:${at}:${ms}`;
    if (!n || seen.has(key)) continue;
    seen.add(key);
    out.set(id, (out.get(id) ?? new Set()).add(at));

    const template = n.type === 'message' && n.data.via === 'template';
    const talks = (n.type === 'message' && !template) || n.type === 'question' || n.type === 'whatsapp' || n.type === 'agent';
    // Quem chega no WhatsApp acabou de escrever: as 24 horas começam de novo.
    const waits = !template && (n.type === 'question' || n.type === 'whatsapp' || n.type === 'agent' || waitsForOption({ nodes, edges }, id));
    for (const e of edges) {
      if (e.source !== id) continue;
      if (waits && e.sourceHandle !== TIMEOUT) {
        queue.push({ id: e.target, at: 'open', ms: 0 });
        continue;
      }
      let next: Moment = talks && at === 'comment' ? 'used' : at;
      let spent = ms;
      if (next === 'open' && (n.type === 'delay' || waits)) {
        spent = Math.min(DAY_MS, ms + durationMs(n.data.amount, n.data.unit));
        if (spent >= DAY_MS) next = 'closed';
      }
      queue.push({ id: e.target, at: next, ms: next === 'open' ? spent : 0 });
    }
  }
  return out;
}

/** Blocos por onde a pessoa pode ter passado antes de chegar neste. */
export function before(edges: FlowEdge[], nodeId: string): Set<string> {
  const seen = new Set<string>();
  const queue = [nodeId];
  while (queue.length) {
    const id = queue.pop()!;
    for (const e of edges)
      if (e.target === id && !seen.has(e.source)) {
        seen.add(e.source);
        queue.push(e.source);
      }
  }
  return seen;
}

/** Em que canal a pessoa pode estar em cada bloco: depois de “Chegou”, no bloco do WhatsApp, só no WhatsApp. */
export function channelsAt(nodes: FlowNode[], edges: FlowEdge[], platformOf: (accountId?: string) => string | undefined): Map<string, Set<FlowPlatform>> {
  const out = new Map<string, Set<FlowPlatform>>();
  const queue: { id: string; at: FlowPlatform }[] = [];
  for (const n of nodes) {
    if (n.type !== 'trigger') continue;
    const p = platformOf(n.data.accountId);
    const all: FlowPlatform[] = p === 'instagram' || p === 'whatsapp' ? [p] : ['instagram', 'whatsapp'];
    for (const at of all) queue.push({ id: n.id, at });
  }
  for (let i = 0; i < queue.length; i++) {
    const { id, at } = queue[i];
    const n = nodes.find((x) => x.id === id);
    if (!n || out.get(id)?.has(at)) continue;
    out.set(id, (out.get(id) ?? new Set()).add(at));
    for (const e of edges)
      if (e.source === id) queue.push({ id: e.target, at: n.type === 'whatsapp' && e.sourceHandle !== TIMEOUT ? 'whatsapp' : at });
  }
  return out;
}
export const onlyOnWhatsapp = (at?: Set<FlowPlatform>): boolean => at?.size === 1 && at.has('whatsapp');
