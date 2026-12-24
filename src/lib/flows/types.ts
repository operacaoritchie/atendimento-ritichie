/** Formato de um fluxo e do que o motor lê e devolve. Sem dependência de tela nem de servidor. */

export type FlowPlatform = 'instagram' | 'whatsapp';

export type NodeType =
  | 'trigger'
  | 'message'
  | 'question'
  | 'commentReply'
  | 'delay'
  | 'condition'
  | 'split'
  | 'setField'
  | 'tag'
  | 'lead'
  | 'http'
  | 'goTo'
  | 'handoff'
  | 'optOut';

export type MatchType = 'contains' | 'exact' | 'startsWith';
export type TriggerKind = 'comment' | 'live' | 'keyword' | 'first' | 'any';
export type TimeUnit = 'seconds' | 'minutes' | 'hours' | 'days';
export type FieldType = 'text' | 'phone' | 'email' | 'number' | 'cpf';
export type ConditionOp = 'equals' | 'notEquals' | 'contains' | 'exists' | 'notExists' | 'gt' | 'lt';

export interface FlowOption {
  id: string;
  title: string;
  /** Preenchido: abre o link. Vazio: segue a saída deste botão. */
  url?: string;
}

export interface FlowMessage {
  text?: string;
  mediaUrl?: string;
  mediaType?: 'image' | 'video' | 'audio';
}

export interface FlowCondition {
  /** message, name, platform, tag ou field:<campo>. */
  field: string;
  op: ConditionOp;
  value: string;
}

/** Todos os campos possíveis de um bloco; cada tipo usa os seus. */
export interface FlowNodeData {
  label?: string;
  // trigger
  trigger?: TriggerKind;
  accountId?: string;
  keywords?: { value: string; match: MatchType }[];
  // message, question
  messages?: FlowMessage[];
  options?: FlowOption[];
  optionStyle?: 'buttons' | 'quick';
  // commentReply, http body
  text?: string;
  // question (prazo para responder), delay
  amount?: number;
  unit?: TimeUnit;
  // condition
  logic?: 'and' | 'or';
  conditions?: FlowCondition[];
  // split
  paths?: { id: string; name: string; weight: number }[];
  // setField
  field?: string;
  fieldLabel?: string;
  fieldType?: FieldType;
  value?: string;
  // tag
  tagId?: string;
  remove?: boolean;
  // lead
  stageId?: string;
  ownerId?: string;
  tagIds?: string[];
  nameField?: string;
  phoneField?: string;
  moveExisting?: boolean;
  // http
  method?: 'GET' | 'POST';
  url?: string;
  saveAs?: string;
  // goTo
  flowId?: string;
}

export interface FlowNode {
  id: string;
  type: NodeType;
  position: { x: number; y: number };
  data: FlowNodeData;
}

export interface FlowEdge {
  id: string;
  source: string;
  target: string;
  /** Saída do bloco. Sem nada: a saída normal. */
  sourceHandle?: string | null;
}

export interface FlowGraph {
  id: string;
  name: string;
  version: number;
  nodes: FlowNode[];
  edges: FlowEdge[];
}

export interface FlowPerson {
  id: string;
  accountId: string;
  conversationId: string;
  platform: FlowPlatform;
  username: string | null;
  name: string | null;
  phone: string | null;
  fields: Record<string, string>;
  tagIds: string[];
  lastInboundAt: string | null;
  optedOut: boolean;
  paused: boolean;
}

/** Mensagem ou comentário que chegou. */
export interface FlowInbound {
  eventId: string | null;
  kind: 'message' | 'comment' | 'live';
  accountId: string;
  conversationId: string;
  platform: FlowPlatform;
  username: string | null;
  name: string | null;
  phone: string | null;
  text: string;
  /** Código do botão tocado. */
  payload: string | null;
  at: string;
  commentId?: string;
  postId?: string;
}

export interface FlowEvent {
  flowId: string;
  nodeId?: string;
  kind:
    | 'started'
    | 'node'
    | 'sent'
    | 'failed'
    | 'blocked_window'
    | 'invalid'
    | 'lead'
    | 'timeout'
    | 'handoff'
    | 'opted_out'
    | 'finished';
  detail?: string;
}

/** Saídas que só valem em um resultado específico. */
export const TIMEOUT = 'timeout';
export const INVALID = 'invalid';
export const optionHandle = (id: string) => `opt:${id}`;

export const TYPE_LABEL: Record<NodeType, string> = {
  trigger: 'Começa quando',
  message: 'Mensagem',
  question: 'Pergunta',
  commentReply: 'Responder comentário',
  delay: 'Esperar',
  condition: 'Condição',
  split: 'Teste A/B',
  setField: 'Guardar resposta',
  tag: 'Etiqueta',
  lead: 'Lead no Zerncrm',
  http: 'Chamar outro sistema',
  goTo: 'Ir para outro fluxo',
  handoff: 'Chamar atendente',
  optOut: 'Parar de receber',
};

const UNIT_MS: Record<TimeUnit, number> = { seconds: 1000, minutes: 60_000, hours: 3_600_000, days: 86_400_000 };
export const durationMs = (amount: number | undefined, unit: TimeUnit | undefined): number =>
  Math.max(0, Number(amount) || 0) * UNIT_MS[unit ?? 'minutes'];
