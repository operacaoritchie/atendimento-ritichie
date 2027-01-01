import { plain } from './fields';
import { TIMEOUT, INVALID, startsByComment, usesWords, type FlowEdge, type FlowGraph, type FlowInbound, type FlowNode, type FlowNodeData, type TriggerKind } from './types';

/** Escolhe por onde um aviso entra: botão tocado, clique em anúncio, palavra-chave, primeira mensagem ou qualquer mensagem. */

export interface FlowEntry {
  flow: FlowGraph;
  nodeId: string;
  handle?: string;
}

const PAYLOAD = /^zf:([0-9a-f-]{36}):([\w-]{1,60}):([\w-]{1,40})$/i;
/** O código do botão diz de qual fluxo, bloco e botão ele é: funciona mesmo tocado dias depois. */
export const optionPayload = (flowId: string, nodeId: string, optionId: string) => `zf:${flowId}:${nodeId}:${optionId}`;

export function readPayload(payload: string | null): { flowId: string; nodeId: string; optionId: string } | null {
  const m = payload ? PAYLOAD.exec(payload) : null;
  return m && { flowId: m[1], nodeId: m[2], optionId: m[3] };
}

export function keywordHit(data: FlowNodeData, text: string): boolean {
  const said = plain(text);
  if (!said) return false;
  return (data.keywords ?? []).some((k) => {
    const word = plain(k.value);
    if (!word) return false;
    if (k.match === 'exact') return said === word;
    if (k.match === 'startsWith') return said.startsWith(word);
    // "sim" não pode casar com "simples": palavra inteira quando ela é feita só de letras e números.
    return /^[a-z0-9 ]+$/.test(word) ? ` ${said.replace(/[^a-z0-9]+/g, ' ')} `.includes(` ${word} `) : said.includes(word);
  });
}

/** Uma das palavras que não devem ativar este começo está na mensagem. */
const isExcluded = (data: FlowNodeData, text: string): boolean =>
  !!data.exclude?.length && keywordHit({ keywords: data.exclude.map((value) => ({ value, match: 'contains' })) }, text);

/** O anúncio tocado é um dos escolhidos: o código inteiro, ou parte do nome. */
const adHit = (data: FlowNodeData, ad: NonNullable<FlowInbound['ad']>): boolean =>
  !!data.adList?.some((a) => ad.ids.includes(a.id)) ||
  !!data.ads?.some((v) => {
    const want = plain(v);
    return !!want && (ad.ids.includes(v.trim()) || ad.names.some((name) => plain(name).includes(want)));
  });

/** O começo vale só para alguns anúncios, e não para qualquer um. */
const choosesAds = (data: FlowNodeData): boolean => !!data.ads || !!data.adList;

const kindsFor = (e: FlowInbound, first: boolean): TriggerKind[] =>
  // Live e post não se misturam: um fluxo de post não dispara em toda live, nem o contrário.
  e.kind === 'comment' ? [e.live ? 'live' : 'comment'] : [...(e.ad ? (['ad'] as const) : []), 'keyword', ...(first ? (['first'] as const) : []), 'any'];

export function findEntry(flows: FlowGraph[], event: FlowInbound, first: boolean): FlowEntry | null {
  const tapped = event.kind === 'message' ? readPayload(event.payload) : null;
  if (tapped) {
    const flow = flows.find((f) => f.id === tapped.flowId);
    if (flow?.nodes.some((n) => n.id === tapped.nodeId)) {
      return { flow, nodeId: tapped.nodeId, handle: `opt:${tapped.optionId}` };
    }
  }
  const onPost = (n: FlowNode) => n.data.posts?.some((p) => event.postIds?.includes(p.id) || p.id === event.postId);
  // Fluxo feito para aquele post ou anúncio ganha do que vale para todos.
  const rounds = kindsFor(event, first).flatMap((kind) => (kind === 'comment' || kind === 'ad' ? [true, false] : [false]).map((chosen) => ({ kind, chosen })));
  for (const { kind, chosen } of rounds) {
    for (const flow of flows) {
      const node = flow.nodes.find(
        (n) =>
          n.type === 'trigger' &&
          (kind !== 'comment' || (chosen ? onPost(n) : !n.data.posts)) &&
          (kind !== 'ad' || (chosen ? adHit(n.data, event.ad!) : !choosesAds(n.data))) &&
          (n.data.trigger ?? 'keyword') === kind &&
          (!n.data.accountId || n.data.accountId === event.accountId) &&
          !isExcluded(n.data, event.text) &&
          // Comentário sem palavra escolhida responde a qualquer comentário.
          (!usesWords(kind) || (kind !== 'keyword' && !n.data.keywords?.length) || keywordHit(n.data, event.text)),
      );
      if (node) return { flow, nodeId: node.id };
    }
  }
  return null;
}

/**
 * A equipe iniciou o fluxo pela conversa: por qual começo ele entra. Quem veio de um anúncio que o fluxo aceita
 * entra pelo anúncio, para a origem sair certa. Começo por comentário não serve: não há comentário para responder.
 */
export function manualEntry(flow: FlowGraph, accountId: string, ad?: FlowInbound['ad']): FlowNode | null {
  // Só os fluxos que o administrador liberou para a equipe.
  if (!flow.nodes.some((n) => n.type === 'trigger' && n.data.manual)) return null;
  const starts = flow.nodes.filter((n) => n.type === 'trigger' && !startsByComment(n.data.trigger) && (!n.data.accountId || n.data.accountId === accountId));
  const byAd = ad && (starts.find((n) => n.data.trigger === 'ad' && adHit(n.data, ad)) ?? starts.find((n) => n.data.trigger === 'ad' && !choosesAds(n.data)));
  return byAd || starts.find((n) => n.data.trigger !== 'ad') || starts[0] || null;
}

/**
 * O fluxo que ficou no lugar de um que saiu do ar: o que começa com as mesmas palavras ou com os mesmos anúncios.
 * `starts`: como o antigo começava. Sem coincidência, `null`: não se adivinha qual fluxo responde.
 */
export function replacementOf(flows: FlowGraph[], starts: FlowNodeData[], accountId: string): FlowEntry | null {
  const here = (d: FlowNodeData) => !d.accountId || d.accountId === accountId;
  const words = (d: FlowNodeData) => (usesWords(d.trigger ?? 'keyword') ? (d.keywords ?? []) : []);
  const same = (now: FlowNodeData, old: FlowNodeData): boolean => {
    if (now.trigger === 'ad') {
      if (old.trigger !== 'ad') return false;
      if (!choosesAds(now) || !choosesAds(old)) return choosesAds(now) === choosesAds(old);
      return adHit(now, { ids: (old.adList ?? []).map((a) => a.id), names: old.ads ?? [] });
    }
    return words(old).some((k) => keywordHit(now, k.value) && !isExcluded(now, k.value)) || words(now).some((k) => keywordHit(old, k.value));
  };
  for (const flow of flows) {
    const node = flow.nodes.find((n) => n.type === 'trigger' && ['keyword', 'ad'].includes(n.data.trigger ?? 'keyword') && here(n.data) && starts.some((old) => here(old) && same(n.data, old)));
    if (node) return { flow, nodeId: node.id };
  }
  return null;
}

/** Começou por escolha da pessoa: escreveu a palavra ou tocou no anúncio (e não por "primeira" ou "qualquer mensagem"). */
export const startsByWord = (e: FlowEntry): boolean => {
  const node = e.flow.nodes.find((n) => n.id === e.nodeId);
  return node?.type === 'trigger' && ['keyword', 'ad'].includes(node.data.trigger ?? 'keyword');
};

/** Próximo bloco. A saída normal é a que não é de botão, prazo nem erro. */
export function nextNode(flow: Pick<FlowGraph, 'nodes' | 'edges'>, nodeId: string, handle?: string): FlowNode | null {
  const edge = flow.edges.find((e: FlowEdge) => {
    if (e.source !== nodeId) return false;
    const h = e.sourceHandle || undefined;
    return handle ? h === handle : !h || (h !== TIMEOUT && h !== INVALID && !h.startsWith('opt:'));
  });
  return (edge && flow.nodes.find((n) => n.id === edge.target)) ?? null;
}

/** Botão que o agente mandou volta para o próprio agente. */
const agentOf = (e: FlowEntry): FlowNode | undefined => e.flow.nodes.find((n) => n.id === e.nodeId && n.type === 'agent');
/** Por onde segue quem tocou em um botão: a saída dele ou, se ela não leva a lugar nenhum, “Outra resposta”. */
export const entryStart = (e: FlowEntry): FlowNode | null => agentOf(e) ?? nextNode(e.flow, e.nodeId, e.handle) ?? (e.handle ? nextNode(e.flow, e.nodeId) : null);
