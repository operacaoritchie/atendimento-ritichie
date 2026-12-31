import { TIMEOUT, type FlowEdge, type FlowGraph, type FlowNode, type FlowPlatform } from './types';

/**
 * Onde o Agente de IA conversa em um fluxo. A posição dele decide: antes de “Continuar no WhatsApp”, no canal em que
 * o fluxo começou; depois de “Chegou”, no WhatsApp, com quem veio do Instagram.
 */

type Graph = Pick<FlowGraph, 'nodes' | 'edges'>;
/** direct: no canal em que o fluxo começou. arrival: depois que a pessoa chegou no WhatsApp. */
export type AgentPlace = 'direct' | 'arrival';
/** As portas da tela do agente. A do WhatsApp fica aberta sempre que ele está ligado. */
export type AgentDoor = 'whatsapp' | 'instagram' | 'arrival';

/** O que o agente já fez com esta pessoa fica guardado com a conversa, neste nome. */
export const agentKey = (nodeId: string): string => `agente:${nodeId}`;

/** Como se chega a cada bloco, a partir de um começo ou de todos. */
export function placesOf(nodes: FlowNode[], edges: FlowEdge[], start?: FlowNode): Map<string, Set<AgentPlace>> {
  const out = new Map<string, Set<AgentPlace>>();
  const queue: { id: string; at: AgentPlace }[] = (start ? [start] : nodes.filter((n) => n.type === 'trigger')).map((n) => ({ id: n.id, at: 'direct' }));
  for (let i = 0; i < queue.length; i++) {
    const { id, at } = queue[i];
    const n = nodes.find((x) => x.id === id);
    if (!n || out.get(id)?.has(at)) continue;
    out.set(id, (out.get(id) ?? new Set()).add(at));
    for (const e of edges) if (e.source === id) queue.push({ id: e.target, at: n.type === 'whatsapp' && e.sourceHandle !== TIMEOUT ? 'arrival' : at });
  }
  return out;
}

const agentsAt = (flow: Graph, place: AgentPlace): FlowNode[] => {
  const places = placesOf(flow.nodes, flow.edges);
  return flow.nodes.filter((n) => n.type === 'agent' && places.get(n.id)?.has(place));
};

/**
 * O agente que conversa com quem está neste canal. Nenhum: aqui o fluxo é só de blocos prontos, e responde na hora.
 * Em um fluxo que passa do Instagram para o WhatsApp, o agente do Instagram não atende no WhatsApp.
 */
export function agentHere(flow: Graph, platform: FlowPlatform, vars: Record<string, string> = {}): FlowNode | undefined {
  if (!flow.nodes.some((n) => n.type === 'agent')) return undefined;
  const crosses = flow.nodes.some((n) => n.type === 'whatsapp');
  const list = agentsAt(flow, platform === 'whatsapp' && crosses ? 'arrival' : 'direct');
  return list.find((n) => vars[agentKey(n.id)]) ?? list[0];
}

/** Todas as portas de que este fluxo precisa para começar neste canal. */
export function doorsOf(flow: Graph, platform: FlowPlatform): AgentDoor[] {
  return [...(agentsAt(flow, 'direct').length ? [platform] : []), ...(agentsAt(flow, 'arrival').length ? (['arrival'] as const) : [])];
}

/** A porta por onde o agente fala agora com esta pessoa. */
export const doorNow = (flow: Graph, platform: FlowPlatform): AgentDoor =>
  platform === 'whatsapp' && flow.nodes.some((n) => n.type === 'whatsapp') ? 'arrival' : platform;

/** Só quem recebeu a palavra começa este fluxo: nenhum outro começo, e nenhuma palavra que valha no meio de uma frase. */
export const onlyExactWord = (nodes: FlowNode[]): boolean =>
  nodes.filter((n) => n.type === 'trigger').every((n) => (n.data.trigger ?? 'keyword') === 'keyword' && !n.data.keywords?.some((k) => k.match !== 'exact'));
