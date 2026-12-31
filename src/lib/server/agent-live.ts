import type { SupabaseClient } from '@supabase/supabase-js';
import type { AgentLine, AgentReply, AgentTurn } from '@/lib/agent/types';
import type { FlowGraph, FlowPerson } from '@/lib/flows/types';
import type { PushPayload } from '@/lib/push';
import { askAgent, hasAgentKey } from '@/lib/server/agent';
import { pushToTeam } from '@/lib/server/push-team';

/**
 * O Agente de IA nas conversas de verdade. Em modo teste: o banco só libera números autorizados, com o agente
 * ligado e dentro do limite do mês. Na dúvida (banco fora, chave faltando), o agente não fala.
 */

export const usesAgent = (flow: Pick<FlowGraph, 'nodes'>): boolean => flow.nodes.some((n) => n.type === 'agent');

type May = 'ok' | 'off' | 'number' | 'limit';
const CLOSED: Record<Exclude<May, 'ok'>, string> = {
  off: 'O Agente de IA está desligado.',
  number: 'Este número não está autorizado no modo teste do Agente de IA.',
  limit: 'O Agente de IA chegou ao limite de gasto do mês.',
};

async function mayReply(db: SupabaseClient, token: string, person: FlowPerson): Promise<May> {
  const { data, error } = await db.rpc('agent_may_reply', { p_token: token, p_person: person.id });
  if (error) console.error('agente de IA: conferência', error.message);
  return error ? 'off' : (data as May);
}

/** Para quem não pode falar com o agente, os fluxos dele não existem: os outros fluxos atendem como sempre. */
export async function openFlows(db: SupabaseClient, token: string, person: FlowPerson, flows: FlowGraph[]): Promise<FlowGraph[]> {
  if (!flows.some(usesAgent) || (await mayReply(db, token, person)) === 'ok') return flows;
  return flows.filter((f) => !usesAgent(f));
}

/** Quem está testando escreveu a palavra de novo: solta a pausa de quando a equipe foi chamada. */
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

/** Uma resposta do agente, com registro e custo. Lança com o motivo quando não há resposta: o fluxo passa para a equipe. */
export async function liveAgent(db: SupabaseClient, token: string, person: FlowPerson, flowId: string, turn: AgentTurn, lines: AgentLine[]): Promise<AgentReply> {
  const may = await mayReply(db, token, person);
  if (may !== 'ok') throw new Error(CLOSED[may] ?? CLOSED.off);
  if (!hasAgentKey()) throw new Error('Falta cadastrar a chave da IA no servidor.');
  if (!turn.base.trim()) throw new Error('A base aprovada do agente está vazia.');
  const { reply, error, usd } = await askAgent({ ...turn, lines: lines.slice(-TALK_MAX) });
  const { data: stopped, error: lost } = await db.rpc('agent_log', { p_token: token, p_person: person.id, p_flow: flowId, p_data: logRow(reply, error, usd) });
  // Sem registro o gasto não seria contado: a resposta não sai.
  if (lost) throw new Error('Não foi possível registrar a resposta do agente.');
  if (stopped) await pushToTeam(db, token, LIMIT_PUSH).catch((err) => console.error('agente de IA: aviso do limite', err));
  if (!reply) throw new Error(error ?? 'A IA não respondeu agora.');
  return reply;
}

export const logRow = (reply: AgentReply | null, error: string | undefined, usd: number) => ({
  action: reply ? (reply.exit ?? 'responder') : 'falha',
  reply: reply?.texts.join('\n') || null,
  error: error ?? null,
  usd,
});
