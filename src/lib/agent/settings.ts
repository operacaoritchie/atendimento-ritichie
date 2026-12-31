import { type AgentLine, type AgentReply, type AgentTurn } from './types';

export const usd = (v: number): string => `US$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: v > 0 && v < 0.1 ? 3 : 2 })}`;

/** O agente do botão Testar. Lança com o motivo quando não há resposta: o fluxo segue por “Precisa da equipe”. O limite do mês é conferido no servidor. */
export async function askInTest(turn: AgentTurn, lines: AgentLine[], flowId?: string): Promise<{ reply: AgentReply; usd: number }> {
  if (!turn.base.trim()) throw new Error('A base aprovada do agente está vazia.');
  let res: Response;
  try {
    res = await fetch('/api/flows/agent', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ base: turn.base, can: turn.can, known: turn.known, followUp: turn.followUp, flowId, lines: lines.slice(-80) }) });
  } catch {
    throw new Error('Sem conexão com o servidor.');
  }
  const body = (await res.json().catch(() => null)) as { reply?: AgentReply | null; error?: string; usd?: number } | null;
  const cost = body?.usd ?? 0;
  if (!res.ok || !body?.reply) throw new AgentFailed(body?.error ?? 'O agente não respondeu.', cost);
  return { reply: body.reply, usd: cost };
}

/** Falha que ainda assim custou. */
export class AgentFailed extends Error {
  constructor(
    message: string,
    readonly usd: number,
  ) {
    super(message);
  }
}
