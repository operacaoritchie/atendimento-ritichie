import { filesOf } from '@/lib/flows/inbound';
import type { FlowGraph, FlowInbound, FlowPlatform } from '@/lib/flows/types';
import type { AgentLine } from '@/lib/agent/types';
import type { Message } from '@/lib/types';
import { readTalk, TALK } from '@/lib/server/agent-live';
import { zernioFetch } from '@/lib/server/zernio';

/** A equipe devolveu ao robô uma conversa que era do Agente de IA: o que foi dito enquanto ele esteve fora. */

export interface LastSession {
  id: string;
  /** `done`: o agente passou para a equipe. `cancelled`: a equipe respondeu no meio. */
  status: 'done' | 'cancelled';
  nodeId: string | null;
  platform?: FlowPlatform;
  vars: Record<string, string>;
  startedAt: string;
  endedAt: string;
  flow: FlowGraph;
}

const DAY_MS = 24 * 3_600_000;
const LIST_TIMEOUT_MS = 8_000;
/** Aparece na conversa que o agente lê, para ele saber que a vez é dele de novo. */
const BACK: AgentLine = { from: 'robot', text: '[a equipe devolveu a conversa para você]' };
const SENT: Record<string, string> = { image: '[mandou uma foto]', sticker: '[mandou uma foto]', audio: '[mandou um áudio]', video: '[mandou um vídeo]' };

/** As últimas mensagens, da mais antiga para a mais nova. Lança quando não dá para ler. */
export async function readConversation(accountId: string, conversationId: string): Promise<Message[]> {
  const query = new URLSearchParams({ accountId, limit: '50', sortOrder: 'desc' });
  const res = await zernioFetch(`/v1/inbox/conversations/${encodeURIComponent(conversationId)}/messages?${query}`, undefined, LIST_TIMEOUT_MS);
  if (!res.ok) throw new Error(`mensagens da conversa: ${res.status}`);
  const { messages } = (await res.json()) as { messages?: Message[] };
  return (messages ?? []).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

const lineOf = (m: Message, byTeam: boolean): AgentLine => {
  const text = [...(m.attachments ?? []).map((a) => SENT[a.type] ?? '[mandou um documento]'), m.message?.trim()].filter(Boolean).join(' ');
  return { from: m.direction === 'incoming' ? 'person' : 'robot', text: byTeam ? `[equipe] ${text}` : text };
};

/** O que o agente precisa saber para continuar, e o que a pessoa escreveu e ninguém respondeu. */
export function pickUp(messages: Message[], last: LastSession): { talk: AgentLine[]; left: AgentLine[]; teamLast: boolean; pending: Pick<FlowInbound, 'text' | 'files' | 'media' | 'at'> | null } {
  const at = (m: Message) => Date.parse(m.createdAt);
  const started = Date.parse(last.startedAt);
  // Daqui em diante o robô estava quieto: o que saiu foi a equipe que escreveu.
  const quiet = last.status === 'cancelled' ? started : Date.parse(last.endedAt);
  const since = messages.filter((m) => at(m) > started && !m.isDeleted && (m.message?.trim() || m.attachments?.length));
  const answered = since.findLastIndex((m) => m.direction === 'outgoing');
  // Depois de 24 horas o WhatsApp não deixa responder: o agente espera a pessoa escrever.
  const open = since.filter((m, i) => i > answered && at(m) > quiet && Date.now() - at(m) < DAY_MS);
  const talk = [...readTalk(last.vars[TALK]), ...since.filter((m) => !open.includes(m)).map((m) => lineOf(m, m.direction === 'outgoing' && at(m) > quiet)), BACK];
  const left = open.map((m) => lineOf(m, false));
  const newest = since.at(-1);
  /** A equipe falou por último: a vez é da pessoa. */
  const teamLast = newest?.direction === 'outgoing' && at(newest) > quiet;
  if (!open.length) return { talk, left, teamLast, pending: null };
  const text = open.map((m) => m.message?.trim()).filter(Boolean).join('\n');
  const files = open.flatMap((m) => filesOf(m.attachments));
  return { talk, left, teamLast, pending: { text, at: open.at(-1)!.createdAt, ...(files.length ? { files } : {}), ...(text ? {} : { media: true as const }) } };
}
