import { type AgentLine, type AgentReply, type AgentTurn } from './types';

/**
 * Configuração do agente na fase de teste: fica só neste navegador. O gasto conta por mês e, no limite, o agente para.
 */
export interface AgentSettings {
  /** US$ por mês. */
  limit: number;
  spent: { month: string; usd: number; replies: number };
}

const KEY = 'zerncrm:agente-teste';
const monthOf = (now: Date) => now.toISOString().slice(0, 7);
const LIMIT_DEFAULT = 10;

export function loadAgent(now = new Date()): AgentSettings {
  let v: Partial<AgentSettings> = {};
  try {
    v = (JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}) as Partial<AgentSettings>;
  } catch {
    // Dado estragado ou navegador sem memória: começa do zero.
  }
  const month = monthOf(now);
  const spent = v.spent?.month === month ? v.spent : { month, usd: 0, replies: 0 };
  return {
    limit: typeof v.limit === 'number' && v.limit >= 0 ? v.limit : LIMIT_DEFAULT,
    spent: { month, usd: Number(spent.usd) || 0, replies: Number(spent.replies) || 0 },
  };
}

/** Devolve falso se o navegador não deixou guardar. */
export function saveAgent(patch: Partial<AgentSettings>): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...loadAgent(), ...patch }));
    return true;
  } catch {
    return false;
  }
}

export const usd = (v: number): string => `US$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: v > 0 && v < 0.1 ? 3 : 2 })}`;

/** O agente do botão Testar. Lança com o motivo quando não há resposta: o fluxo segue por “Precisa da equipe”. */
export async function askInTest(turn: AgentTurn, lines: AgentLine[]): Promise<{ reply: AgentReply; usd: number }> {
  const s = loadAgent();
  if (!turn.base.trim()) throw new Error('A base aprovada do agente está vazia.');
  if (s.spent.usd >= s.limit) throw new Error(`O agente chegou ao limite do mês (${usd(s.limit)}).`);
  let res: Response;
  try {
    res = await fetch('/api/flows/agent', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ base: turn.base, can: turn.can, known: turn.known, lines: lines.slice(-80) }) });
  } catch {
    throw new Error('Sem conexão com o servidor.');
  }
  const body = (await res.json().catch(() => null)) as { reply?: AgentReply | null; error?: string; usd?: number } | null;
  const cost = body?.usd ?? 0;
  if (cost) {
    const now = loadAgent().spent;
    saveAgent({ spent: { ...now, usd: now.usd + cost, replies: now.replies + 1 } });
  }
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
