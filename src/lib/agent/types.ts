import type { AgentReading } from './reading';

/** O que o bloco Agente de IA recebe e devolve. Sem dependência de tela, de servidor nem do motor. */

/** O que o agente anota sobre a pessoa. Vazio: ainda não sabe. */
export interface AgentNotes {
  area: string;
  day: string;
  time: string;
}
export const NO_NOTES: AgentNotes = { area: '', day: '', time: '' };

/** Onde cada anotação fica guardada e o nome que ela tem no card. */
export const AGENT_FIELDS: { note: keyof AgentNotes; key: string; label: string }[] = [
  { note: 'area', key: 'quer_melhorar', label: 'Quer melhorar' },
  { note: 'day', key: 'dia_preferido', label: 'Dia preferido' },
  { note: 'time', key: 'horario_preferido', label: 'Horário preferido' },
];

/** O que quem monta o fluxo liberou. O que falta aqui está bloqueado. */
export interface AgentCan {
  answers?: boolean;
  buttons?: boolean;
  notes?: boolean;
}

export type AgentExit = 'reservar' | 'proxima' | 'urgencia' | 'equipe';
export const AGENT_EXITS: { id: AgentExit; label: string }[] = [
  { id: 'reservar', label: 'Quer reservar' },
  { id: 'proxima', label: 'Só na próxima edição' },
  { id: 'urgencia', label: 'Urgência' },
  { id: 'equipe', label: 'Precisa da equipe' },
];

export interface AgentReply {
  /** Null: continua a conversa com `texts`. Preenchido: sai do bloco, e quem fala é o fluxo. */
  exit: AgentExit | null;
  /** Mensagens curtas, na ordem. */
  texts: string[];
  buttons: string[];
  notes: AgentNotes;
  /** O que ela percebeu na conversa, para o card. Só vem quando foi pedido. */
  reading?: AgentReading;
}

export interface AgentTurn {
  /** Base aprovada do bloco: a única fonte de fatos. */
  base: string;
  can: AgentCan;
  known: AgentNotes;
  /** Retomada: a pessoa parou de responder, e a IA escreve a mensagem para chamar de volta. */
  followUp?: { guide: string };
}

/** Uma fala da conversa, como o agente lê. */
export interface AgentLine {
  from: 'person' | 'robot';
  text: string;
  buttons?: string[];
}

export const MAX_REPLIES_DEFAULT = 15;
export const MAX_REPLIES_LIMIT = 30;
export const BASE_MAX = 12_000;
