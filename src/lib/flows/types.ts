import type { AgentCan } from '@/lib/agent/types';

/** Formato de um fluxo e do que o motor lê e devolve. Sem dependência de tela nem de servidor. */

export type FlowPlatform = 'instagram' | 'whatsapp';

export type NodeType =
  | 'trigger'
  | 'agent'
  | 'message'
  | 'question'
  | 'commentReply'
  | 'whatsapp'
  | 'delay'
  | 'condition'
  | 'split'
  | 'setField'
  | 'tag'
  | 'lead'
  | 'goTo'
  | 'handoff'
  | 'optOut';

export type MatchType = 'contains' | 'exact' | 'startsWith';
export type TriggerKind = 'comment' | 'live' | 'ad' | 'keyword' | 'first' | 'any';
/** Começos em que a pessoa só comentou: até responder, ela recebe uma mensagem. */
export const startsByComment = (kind?: TriggerKind): boolean => kind === 'comment' || kind === 'live';

/** Começos que olham as palavras escolhidas. Os outros valem para o que a pessoa escrever. */
export const usesWords = (kind?: TriggerKind): boolean => kind !== 'ad' && kind !== 'first' && kind !== 'any';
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
  /** file: PDF. */
  mediaType?: 'image' | 'video' | 'audio' | 'file';
  /** Segundos de espera antes desta mensagem. A primeira do bloco não espera. */
  pause?: number;
}

export const MAX_PAUSE = 10;
/** Quantas vezes o robô pede de novo quando ninguém escolheu. */
export const RETRIES = 2;
export const MAX_RETRIES = 5;

export interface FlowCondition {
  /** message, name, platform, tag, follows (segue a conta no Instagram) ou field:<campo>. */
  field: string;
  op: ConditionOp;
  value: string;
}

/** Publicação marcada no começo do fluxo. A legenda e o link servem só para reconhecer. */
export interface FlowPost {
  id: string;
  caption?: string;
  url?: string;
}

/** Publicação na lista para marcar. */
export interface InstagramPost {
  id: string;
  caption: string;
  url: string;
  image: string;
  at: string;
}

/** Quantas respostas públicas diferentes o bloco Responder comentário aceita. */
export const MAX_REPLIES = 3;

/** De onde sai o valor de cada variável do modelo do WhatsApp. */
export interface TemplateParam {
  from: 'name' | 'field' | 'text';
  /** Código do campo (field) ou o texto fixo (text). */
  value?: string;
}

/** Modelo aprovado escolhido no bloco. O texto fica junto só para a prévia e o teste. */
export interface FlowTemplate {
  accountId: string;
  name: string;
  language: string;
  body: string;
  params: TemplateParam[];
}

/** Todos os campos possíveis de um bloco; cada tipo usa os seus. */
export interface FlowNodeData {
  label?: string;
  // trigger
  trigger?: TriggerKind;
  accountId?: string;
  keywords?: { value: string; match: MatchType }[];
  /** Mensagem ou comentário com uma destas palavras não começa o fluxo. */
  exclude?: string[];
  /** Só no começo por comentário. Sem nada: qualquer publicação. */
  posts?: FlowPost[];
  /** Só no começo por anúncio: parte do nome, ou o código, da campanha, do conjunto ou do anúncio. Sem nada: qualquer anúncio. */
  ads?: string[];
  /** O mesmo, marcado na lista da conta: campanhas (todos os anúncios dela, inclusive os que vierem depois) e anúncios. */
  adList?: { id: string; name: string }[];
  /** A equipe pode iniciar este fluxo pela conversa. Basta um dos começos ter a marca. */
  manual?: boolean;
  // message, question
  /** Sem nada: mensagem no privado, que se adapta à janela de 24 horas. */
  via?: 'template';
  template?: FlowTemplate;
  messages?: FlowMessage[];
  options?: FlowOption[];
  optionStyle?: 'buttons' | 'quick';
  // commentReply
  text?: string;
  /** Outras formas de dizer o mesmo: uma é sorteada para cada pessoa. */
  moreTexts?: string[];
  // question usada como retomada (follow-up)
  /** Outras formas de dizer a pergunta: o texto do bloco ou uma destas é sorteado para cada pessoa. */
  variants?: string[];
  /** `ai`: a IA escreve a retomada a partir da conversa. Os textos do bloco ficam de reserva. */
  followMode?: 'ai';
  /** O que a clínica quer que a IA leve em conta ao retomar. */
  followGuide?: string;
  // whatsapp (o texto da mensagem no Instagram fica em text)
  buttonText?: string;
  /** Número que recebe a pessoa. Precisa ser o que está conectado ao CRM. */
  waNumber?: string;
  /** Texto pronto que a pessoa manda. O código entra sozinho no fim. */
  waText?: string;
  // agent
  /** Base aprovada: preços, datas, regras. O agente só responde o que está aqui. */
  base?: string;
  /** Quantas vezes o agente responde à mesma pessoa antes de passar para a equipe. */
  maxReplies?: number;
  can?: AgentCan;
  /** Etapas em que o agente responde. Sem nada: em todas. */
  stages?: string[];
  /** Etapa para onde o card vai quando a pessoa escolhe o dia. Sem nada: o card não muda. */
  interestStageId?: string;
  // question, whatsapp e agent (prazo), delay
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
  /** O que dizer quando a resposta não é do formato. Vazio: sai direto por “Não é válido”. */
  retryText?: string;
  retries?: number;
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
  // handoff
  /** Avisa a equipe sem parar o robô: quem toca em um botão continua o fluxo até alguém responder. */
  keepButtons?: boolean;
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
export interface InboundFile {
  type: string;
  url: string;
}

export interface FlowInbound {
  eventId: string | null;
  kind: 'message' | 'comment';
  accountId: string;
  conversationId: string;
  platform: FlowPlatform;
  username: string | null;
  name: string | null;
  phone: string | null;
  text: string;
  /** Código do botão tocado. */
  payload: string | null;
  /** Primeira mensagem depois de tocar em um anúncio: códigos e nomes do anúncio, do conjunto e da campanha. */
  ad?: { ids: string[]; names: string[] };
  /** Menção em story ou publicação compartilhada, sem texto: não é resposta a uma pergunta. */
  shared?: true;
  /** Só áudio, foto, vídeo ou arquivo, sem texto. */
  media?: true;
  /** Fotos, documentos e áudios desta mensagem, com ou sem texto junto. Quem lê é o Agente de IA. */
  files?: InboundFile[];
  at: string;
  /** Comentário feito durante uma transmissão ao vivo: a resposta no privado só sai enquanto ela está no ar. */
  live?: true;
  commentId?: string;
  postId?: string;
  /** Todos os códigos da publicação comentada, inclusive o do post original quando o comentário é no anúncio dele. */
  postIds?: string[];
}

/** Campanha de mensagem da conta, para marcar no começo do fluxo. */
export interface AdCampaign {
  id: string;
  name: string;
  active: boolean;
  ads: { id: string; name: string; set: string; active: boolean }[];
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
    | 'finished'
    /** A pessoa respondeu: escolheu uma opção (o nome vai em detail), escreveu algo que o fluxo aproveitou, ou escreveu algo que ele não entendeu. */
    | 'choice'
    | 'reply'
    | 'unknown';
  detail?: string;
}

/** As respostas públicas preenchidas, na ordem. */
/** Quantas variações a pergunta aceita, além do texto dela. */
export const MAX_VARIANTS = 4;
export const GUIDE_MAX = 1000;
export const variantTexts = (d: Pick<FlowNodeData, 'variants'>): string[] => (d.variants ?? []).map((t) => t.trim()).filter(Boolean);

export const replyTexts = (d: Pick<FlowNodeData, 'text' | 'moreTexts'>): string[] => [d.text ?? '', ...(d.moreTexts ?? [])].map((t) => t.trim()).filter(Boolean);

/** Saídas que só valem em um resultado específico. */
export const TIMEOUT = 'timeout';
export const INVALID = 'invalid';
export const optionHandle = (id: string) => `opt:${id}`;

export const TYPE_LABEL: Record<NodeType, string> = {
  trigger: 'Começa quando',
  agent: 'Agente de IA',
  message: 'Mensagem',
  question: 'Pergunta',
  commentReply: 'Responder comentário',
  whatsapp: 'Continuar no WhatsApp',
  delay: 'Esperar',
  condition: 'Condição',
  split: 'Teste A/B',
  setField: 'Guardar resposta',
  tag: 'Etiqueta',
  lead: 'Lead no Zerncrm',
  goTo: 'Ir para outro fluxo',
  handoff: 'Chamar atendente',
  optOut: 'Parar de receber',
};

const UNIT_MS: Record<TimeUnit, number> = { seconds: 1000, minutes: 60_000, hours: 3_600_000, days: 86_400_000 };
export const durationMs = (amount: number | undefined, unit: TimeUnit | undefined): number =>
  Math.max(0, Number(amount) || 0) * UNIT_MS[unit ?? 'minutes'];
