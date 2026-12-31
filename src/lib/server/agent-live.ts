import type { SupabaseClient } from '@supabase/supabase-js';
import type { AgentLine, AgentReply, AgentTurn } from '@/lib/agent/types';
import type { FlowGraph, FlowInbound, FlowPerson } from '@/lib/flows/types';
import type { PushPayload } from '@/lib/push';
import { askAgent, hasAgentKey } from '@/lib/server/agent';
import { readFiles, type ReadFiles } from '@/lib/server/agent-files';
import { pushToTeam } from '@/lib/server/push-team';

/**
 * O Agente de IA nas conversas de verdade. Quem escreve a palavra-chave fala com ele, no WhatsApp, com o agente
 * ligado e dentro do limite do mês. Na dúvida (banco fora, chave faltando), o agente não fala.
 */

export const usesAgent = (flow: Pick<FlowGraph, 'nodes'>): boolean => flow.nodes.some((n) => n.type === 'agent');

type May = 'ok' | 'off' | 'channel' | 'limit';
const CLOSED: Record<Exclude<May, 'ok'>, string> = {
  off: 'O Agente de IA está desligado.',
  channel: 'O Agente de IA só responde no WhatsApp.',
  limit: 'O Agente de IA chegou ao limite de gasto do mês.',
};

export async function mayReply(db: SupabaseClient, token: string, person: FlowPerson): Promise<May> {
  const { data, error } = await db.rpc('agent_may_reply', { p_token: token, p_person: person.id });
  if (error) console.error('agente de IA: conferência', error.message);
  return error ? 'off' : (data as May);
}

/** Com o agente desligado ou no limite, os fluxos dele não existem: os outros fluxos atendem como sempre. */
export async function openFlows(db: SupabaseClient, token: string, person: FlowPerson, flows: FlowGraph[]): Promise<FlowGraph[]> {
  if (!flows.some(usesAgent) || (await mayReply(db, token, person)) === 'ok') return flows;
  return flows.filter((f) => !usesAgent(f));
}

/** A pessoa escreveu a palavra de novo: solta a pausa de quando a equipe foi chamada. */
export async function restartTest(db: SupabaseClient, token: string, person: FlowPerson): Promise<void> {
  const { error } = await db.rpc('agent_test_restart', { p_token: token, p_person: person.id });
  if (error) throw new Error(`agent_test_restart: ${error.message}`);
}

/** O que foi dito, guardado com a conversa enquanto o fluxo do agente está aberto. */
export const TALK = 'conversa';
const TALK_MAX = 40;
export function readTalk(raw: string | undefined): AgentLine[] {
  try {
    const v: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(v) ? (v as AgentLine[]) : [];
  } catch {
    return [];
  }
}
export const writeTalk = (lines: AgentLine[]): string => JSON.stringify(lines.slice(-TALK_MAX).map((l) => ({ ...l, text: l.text.slice(0, 1000) })));

export const LIMIT_PUSH: PushPayload = {
  title: 'Agente de IA desligado',
  body: 'O gasto chegou ao limite do mês. As conversas dele passam para a equipe.',
  tag: 'agente-limite',
  url: '/flows/agente',
  force: true,
};

/** Grava no registro e, se este gasto chegou ao limite, avisa a equipe do desligamento. Falso: não gravou. */
async function record(db: SupabaseClient, token: string, person: FlowPerson, flowId: string, row: { action: string; reply: string | null; error: string | null; usd: number }): Promise<boolean> {
  const { data: stopped, error } = await db.rpc('agent_log', { p_token: token, p_person: person.id, p_flow: flowId, p_data: row });
  if (error) return false;
  if (stopped) await pushToTeam(db, token, LIMIT_PUSH).catch((err) => console.error('agente de IA: aviso do limite', err));
  return true;
}

/** Lê os arquivos da pessoa, se o agente puder falar com ela. O áudio tem linha própria no registro, só com a duração e o custo. */
export async function readForAgent(db: SupabaseClient, token: string, person: FlowPerson, flowId: string, event: Pick<FlowInbound, 'files' | 'at' | 'text'>, readUntil: string | undefined): Promise<ReadFiles> {
  const may = await mayReply(db, token, person);
  if (may !== 'ok') return { files: [], text: '', said: event.text, until: event.at, audio: null, error: CLOSED[may] ?? CLOSED.off };
  const read = await readFiles(person, event, readUntil);
  if (!read.audio && !read.unheard) return read;
  const seconds = Math.round(read.audio?.seconds ?? 0);
  const row = { action: read.unheard ? 'falha' : 'audio', reply: read.unheard || !seconds ? null : `Áudio de ${seconds} ${seconds === 1 ? 'segundo' : 'segundos'}.`, error: read.unheard ?? null, usd: read.audio?.usd ?? 0 };
  return (await record(db, token, person, flowId, row)) ? read : { ...read, error: 'Não foi possível registrar o áudio.' };
}

/** Uma resposta do agente, com registro e custo. Lança com o motivo quando não há resposta: o fluxo passa para a equipe. */
export async function liveAgent(db: SupabaseClient, token: string, person: FlowPerson, flowId: string, turn: AgentTurn, lines: AgentLine[], read?: Pick<ReadFiles, 'files' | 'error'>): Promise<AgentReply> {
  const may = await mayReply(db, token, person);
  if (may !== 'ok') throw new Error(CLOSED[may] ?? CLOSED.off);
  if (!hasAgentKey()) throw new Error('Falta cadastrar a chave da IA no servidor.');
  if (!turn.base.trim()) throw new Error('A base aprovada do agente está vazia.');
  // Arquivo que não abre também entra no registro, sem custo: é por lá que se vê o motivo.
  const { reply, error, usd } = read?.error
    ? { reply: null, error: read.error, usd: 0 }
    : await askAgent({ ...turn, lines: lines.slice(-TALK_MAX), files: read?.files });
  // Sem registro o gasto não seria contado: a resposta não sai.
  if (!(await record(db, token, person, flowId, logRow(reply, error, usd)))) throw new Error('Não foi possível registrar a resposta do agente.');
  if (!reply) throw new Error(error ?? 'A IA não respondeu agora.');
  return reply;
}

export const logRow = (reply: AgentReply | null, error: string | undefined, usd: number) => ({
  action: reply ? (reply.exit ?? 'responder') : 'falha',
  reply: reply?.texts.join('\n') || null,
  error: error ?? null,
  usd,
});
