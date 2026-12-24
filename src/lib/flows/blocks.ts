import { INVALID, TIMEOUT, TYPE_LABEL, type FlowEdge, type FlowNode, type FlowNodeData, type NodeType } from './types';
import { outputsOf } from './validate';

/** O que a tela precisa saber de cada bloco: cor, ajuda, resumo, tamanho e valores iniciais. */

export const BLOCK_COLOR: Record<NodeType, string> = {
  trigger: '#2f6f4f',
  message: '#2c5f8a',
  question: '#2c5f8a',
  commentReply: '#2c5f8a',
  delay: '#6b4f9e',
  condition: '#6b4f9e',
  split: '#6b4f9e',
  goTo: '#6b4f9e',
  setField: '#6b6455',
  tag: '#6b6455',
  http: '#6b6455',
  handoff: '#97321a',
  optOut: '#97321a',
  lead: '#b8893a',
};

export const BLOCK_HELP: Record<NodeType, string> = {
  trigger: 'O que faz o fluxo começar: uma palavra em comentário, na live ou na mensagem.',
  message: 'Envia texto, mídia e botões pelo canal em que a pessoa está.',
  question: 'Envia a pergunta e espera a pessoa responder.',
  commentReply: 'Responde em público, embaixo do comentário da pessoa.',
  delay: 'Segura o fluxo por minutos, horas ou dias.',
  condition: 'Separa o caminho conforme a resposta, uma etiqueta ou um campo guardado.',
  split: 'Divide as pessoas em caminhos diferentes para comparar.',
  goTo: 'Continua em outro fluxo que esteja no ar.',
  setField: 'Guarda a última resposta da pessoa. Se for telefone ou e-mail, confere o formato.',
  tag: 'Coloca ou tira uma etiqueta.',
  http: 'Manda os dados para outro sistema e pode guardar a resposta.',
  handoff: 'Para o robô nesta conversa por 24 horas e deixa com a equipe.',
  optOut: 'A pessoa deixa de receber mensagens automáticas.',
  lead: 'Cria o card no funil escolhido ou atualiza o card que já existe.',
};

/** Blocos do dia a dia primeiro; o resto fica em "Mais blocos". */
export const PALETTE: NodeType[] = ['message', 'question', 'setField', 'condition', 'delay', 'tag', 'handoff', 'lead'];
export const MORE_BLOCKS: NodeType[] = ['commentReply', 'split', 'goTo', 'http', 'optOut'];

const DEFAULTS: Partial<Record<NodeType, FlowNodeData>> = {
  trigger: { trigger: 'keyword', keywords: [] },
  message: { messages: [{ text: '' }] },
  question: { messages: [{ text: '' }] },
  delay: { amount: 1, unit: 'hours' },
  condition: { logic: 'and', conditions: [{ field: 'message', op: 'contains', value: '' }] },
  split: { paths: [{ id: 'a', name: 'A', weight: 50 }, { id: 'b', name: 'B', weight: 50 }] },
  setField: { fieldType: 'text' },
  lead: { tagIds: [] },
  http: { method: 'POST' },
};

/** O que a lista de blocos põe no arraste para o quadro reconhecer. */
export const DRAG_TYPE = 'application/x-zerncrm-bloco';

export const newId = (): string => Math.random().toString(36).slice(2, 10);

export const newBlock = (type: NodeType, position: { x: number; y: number }, data?: FlowNodeData): FlowNode => ({
  id: newId(),
  type,
  position,
  data: { ...structuredClone(DEFAULTS[type] ?? {}), ...data },
});

export const newEdge = (source: string, target: string, sourceHandle?: string | null): FlowEdge => ({
  id: newId(),
  source,
  target,
  sourceHandle: sourceHandle ?? null,
});

/** Liga dois blocos. Cada saída leva a um lugar só: a ligação nova substitui a antiga. */
export function connect(edges: FlowEdge[], source: string, target: string | null, handle?: string | null): FlowEdge[] {
  const rest = edges.filter((e) => e.source !== source || (e.sourceHandle || null) !== (handle || null));
  return target ? [...rest, newEdge(source, target, handle)] : rest;
}

/** Tira ligações de blocos ou saídas que não existem mais (botão apagado, por exemplo). */
export function cleanEdges(nodes: FlowNode[], edges: FlowEdge[]): FlowEdge[] {
  const outs = new Map(nodes.map((n) => [n.id, new Set(outputsOf(n).map((o) => o.handle ?? ''))]));
  return edges.filter((e) => outs.has(e.target) && outs.get(e.source)?.has(e.sourceHandle ?? ''));
}

// ── Tamanho e saídas, iguais no cartão e nas linhas ──

export const BLOCK_W = 200;
export const HEAD_H = 84;
export const OUT_H = 26;

export const hasRows = (n: FlowNode): boolean => outputsOf(n).some((o) => o.label);
export const blockHeight = (n: FlowNode): number => HEAD_H + (hasRows(n) ? outputsOf(n).length * OUT_H + 6 : 0);
export function outputY(n: FlowNode, handle?: string | null): number {
  if (!hasRows(n)) return HEAD_H / 2;
  const i = Math.max(0, outputsOf(n).findIndex((o) => (o.handle ?? '') === (handle ?? '')));
  return HEAD_H + i * OUT_H + OUT_H / 2;
}

/** Último bloco do caminho principal: a saída normal ou, se não houver, o primeiro botão ligado. */
export function lastInLine(nodes: FlowNode[], edges: FlowEdge[]): FlowNode | undefined {
  let at = nodes.find((n) => n.type === 'trigger');
  const seen = new Set<string>();
  while (at && !seen.has(at.id)) {
    seen.add(at.id);
    const outs = edges.filter((e) => e.source === at!.id && e.sourceHandle !== TIMEOUT && e.sourceHandle !== INVALID);
    const edge = outs.find((e) => !e.sourceHandle) ?? outs[0];
    const next = edge && nodes.find((n) => n.id === edge.target);
    if (!next) break;
    at = next;
  }
  return at;
}

/** Lugar livre perto de onde o bloco deveria entrar. */
export function freeSpot(nodes: FlowNode[], want: { x: number; y: number }): { x: number; y: number } {
  const spot = { ...want };
  const hit = () =>
    nodes.find((n) => Math.abs(n.position.x - spot.x) < BLOCK_W + 10 && spot.y < n.position.y + blockHeight(n) + 10 && spot.y + HEAD_H + 10 > n.position.y);
  for (let i = 0, n = hit(); n && i < 200; i++, n = hit()) spot.y = n.position.y + blockHeight(n) + 40;
  return spot;
}

// ── Resumo de uma linha no cartão ──

export interface Names {
  stage: (id?: string) => string | undefined;
  tag: (id?: string) => string | undefined;
  flow: (id?: string) => string | undefined;
  account: (id?: string) => string | undefined;
}

const UNIT: Record<string, [string, string]> = {
  seconds: ['segundo', 'segundos'],
  minutes: ['minuto', 'minutos'],
  hours: ['hora', 'horas'],
  days: ['dia', 'dias'],
};
export const durationLabel = (amount?: number, unit?: string): string => {
  const [one, many] = UNIT[unit ?? 'minutes'];
  return `${amount ?? 0} ${amount === 1 ? one : many}`;
};

const words = (d: FlowNodeData) => (d.keywords ?? []).map((k) => k.value.trim()).filter(Boolean).join(', ');

export function blockTitle(n: FlowNode): string {
  if (n.data.label?.trim()) return n.data.label.trim();
  if (n.type !== 'trigger') return TYPE_LABEL[n.type];
  const w = words(n.data);
  switch (n.data.trigger ?? 'keyword') {
    case 'comment':
      return w ? `Comentou ${w}` : 'Comentou qualquer coisa';
    case 'live':
      return w ? `Escreveu ${w} na live` : 'Comentou na live';
    case 'first':
      return 'Primeira mensagem';
    case 'any':
      return 'Qualquer mensagem';
    default:
      return w ? `Escreveu ${w}` : 'Escreveu a palavra';
  }
}

export function blockSummary(n: FlowNode, names: Names): string {
  const d = n.data;
  switch (n.type) {
    case 'trigger':
      return d.accountId ? (names.account(d.accountId) ?? 'Conta não encontrada') : 'Qualquer conta';
    case 'message':
    case 'question': {
      const first = d.messages?.find((m) => m.text?.trim() || m.mediaUrl);
      return first ? first.text?.trim() || 'Mídia' : 'Escreva o texto';
    }
    case 'commentReply':
      return d.text?.trim() || 'Escreva a resposta';
    case 'delay':
      return durationLabel(d.amount, d.unit);
    case 'condition':
      return `${d.conditions?.length ?? 0} ${d.conditions?.length === 1 ? 'regra' : 'regras'}`;
    case 'split':
      return (d.paths ?? []).map((p) => `${p.weight}%`).join(' / ');
    case 'setField':
      return d.fieldLabel || d.field || 'Escolha o campo';
    case 'tag':
      return `${d.remove ? 'Tira' : 'Coloca'}: ${names.tag(d.tagId) ?? 'escolha a etiqueta'}`;
    case 'lead':
      return names.stage(d.stageId) ?? 'Escolha o funil';
    case 'http':
      return d.url?.trim() || 'Escreva o endereço';
    case 'goTo':
      return names.flow(d.flowId) ?? 'Escolha o fluxo';
    case 'handoff':
      return 'Robô para por 24 horas';
    case 'optOut':
      return 'Até escrever VOLTAR';
  }
}
