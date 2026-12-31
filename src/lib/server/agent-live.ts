import type { SupabaseClient } from '@supabase/supabase-js';
import type { AgentLine, AgentReply, AgentTurn } from '@/lib/agent/types';
import { doorNow, doorsOf, type AgentDoor } from '@/lib/flows/agent-at';
import type { FlowGraph, FlowPerson } from '@/lib/flows/types';
import { upsetPayload, type PushPayload } from '@/lib/push';
import { isUrgent, wantsPerson } from '@/lib/agent/rules';
import { askAgent, hasAgentKey } from '@/lib/server/agent';
import { onlyTyped, readFiles, type ReadFiles, type Said } from '@/lib/server/agent-files';
import { pushToTeam } from '@/lib/server/push-team';

/**
 * O Agente de IA nas conversas de verdade: no WhatsApp pela palavra-chave e, se o administrador abrir, no Instagram e
 * com quem chega no WhatsApp pelo botão. Sempre com ele ligado e dentro do limite do mês. Na dúvida (banco fora,
 * chave faltando), o agente não fala.
 */

export const usesAgent = (flow: Pick<FlowGraph, 'nodes'>): boolean => flow.nodes.some((n) => n.type === 'agent');

type May = 'ok' | 'off' | 'channel' | 'limit';
const CLOSED: Record<Exclude<May, 'ok'>, string> = {
  off: 'O Agente de IA está desligado.',
  channel: 'O Agente de IA não está liberado para este atendimento, na tela dele.',
  limit: 'O Agente de IA chegou ao limite de gasto do mês.',
};

export async function mayReply(db: SupabaseClient, token: string, person: FlowPerson, doors: AgentDoor[]): Promise<May> {
  const { data, error } = await db.rpc('agent_may_reply', { p_token: token, p_person: person.id, p_where: doors });
  if (error) console.error('agente de IA: conferência', error.message);
  return error ? 'off' : (data as May);
}

/** Com o agente desligado, no limite ou sem a porta aberta, os fluxos dele não começam: os outros atendem como sempre. */
export async function openFlows(db: SupabaseClient, token: string, person: FlowPerson, flows: FlowGraph[]): Promise<FlowGraph[]> {
  const asked = new Map<string, Promise<May>>();
  const open = await Promise.all(
    flows.map(async (f) => {
      if (!usesAgent(f)) return true;
      const doors = doorsOf(f, person.platform);
      // Agente solto no desenho, sem ninguém que chegue nele.
      if (!doors.length) return true;
      const key = doors.join();
      if (!asked.has(key)) asked.set(key, mayReply(db, token, person, doors));
      return (await asked.get(key)) === 'ok';
    }),
  );
  return flows.filter((_, i) => open[i]);
}

/** A pessoa escreveu a palavra de novo: solta a pausa de quando a equipe foi chamada. */
export async function restartTest(db: SupabaseClient, token: string, person: FlowPerson, flow: FlowGraph): Promise<void> {
  const { error } = await db.rpc('agent_test_restart', { p_token: token, p_person: person.id, p_where: doorsOf(flow, person.platform) });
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

/** Lê o que a pessoa mandou, se o agente puder falar com ela. O áudio tem linha própria no registro, só com a duração e o custo. */
export async function readForAgent(db: SupabaseClient, token: string, person: FlowPerson, flow: FlowGraph, messages: Said[]): Promise<ReadFiles> {
  if (!messages.some((m) => m.files.length)) return onlyTyped(messages);
  const may = await mayReply(db, token, person, [doorNow(flow, person.platform)]);
  if (may !== 'ok') return { ...onlyTyped(messages), error: CLOSED[may] ?? CLOSED.off };
  const read = await readFiles(messages);
  if (!read.audio && !read.unheard) return read;
  const seconds = Math.round(read.audio?.seconds ?? 0);
  const row = { action: read.unheard ? 'falha' : 'audio', reply: read.unheard || !seconds ? null : `Áudio de ${seconds} ${seconds === 1 ? 'segundo' : 'segundos'}.`, error: read.unheard ?? null, usd: read.audio?.usd ?? 0 };
  return (await record(db, token, person, flow.id, row)) ? read : { ...read, error: 'Não foi possível registrar o áudio.' };
}

/** O que a pessoa escreveu enquanto a IA pensava. */
export interface AgentHears {
  read?: ReadFiles;
  /** Até quando a IA pode pensar, para as mensagens ainda saírem com a pessoa presa. */
  until?: number;
  /** Lê o que chegou depois, para refazer a resposta que ainda não saiu. Lança `PersonLeft` quando ela pediu para sair. */
  more?: () => Promise<string | null>;
}

/** A leitura para o card está ligada? Sem resposta do banco, vale como desligada: a conversa segue como sempre. */
async function wantsReading(db: SupabaseClient, token: string): Promise<boolean> {
  const { data, error } = await db.rpc('agent_reads', { p_token: token });
  return !error && data === true;
}

/** Guarda a leitura no card. Na primeira irritação, avisa a equipe, a menos que a conversa já esteja indo para ela. Falha aqui não muda a resposta. */
async function keepReading(db: SupabaseClient, token: string, person: FlowPerson, reply: AgentReply): Promise<void> {
  if (!reply.reading) return;
  try {
    const { data: upset, error } = await db.rpc('agent_read', { p_token: token, p_person: person.id, p_data: reply.reading });
    if (error) throw new Error(error.message);
    if (upset === true && reply.exit !== 'equipe' && reply.exit !== 'urgencia') await pushToTeam(db, token, upsetPayload(person), person.platform);
  } catch (err) {
    console.error('agente de IA: leitura do card', err instanceof Error ? err.message : 'falha inesperada');
  }
}

/** Uma resposta do agente, com registro e custo. Lança com o motivo quando não há resposta: o fluxo passa para a equipe. */
export async function liveAgent(db: SupabaseClient, token: string, person: FlowPerson, flow: FlowGraph, turn: AgentTurn, lines: AgentLine[], hears: AgentHears = {}): Promise<AgentReply> {
  // Na retomada a pessoa não disse nada de novo: não há o que ler.
  const [may, reads] = await Promise.all([mayReply(db, token, person, [doorNow(flow, person.platform)]), turn.followUp ? false : wantsReading(db, token)]);
  if (may !== 'ok') throw new Error(CLOSED[may] ?? CLOSED.off);
  if (!hasAgentKey()) throw new Error('Falta cadastrar a chave da IA no servidor.');
  if (!turn.base.trim()) throw new Error('A base aprovada do agente está vazia.');
  const ask = async () =>
    // Arquivo que não abre também entra no registro, sem custo: é por lá que se vê o motivo.
    hears.read?.error
      ? { reply: null, error: hears.read.error, usd: 0 }
      : askAgent({ ...turn, lines: lines.slice(-TALK_MAX), files: hears.read?.files, ...(reads ? { reads } : {}), ...(hears.until ? { ms: hears.until - Date.now() } : {}) });
  const log = async (row: ReturnType<typeof logRow>) => {
    // Sem registro o gasto não seria contado: a resposta não sai.
    if (!(await record(db, token, person, flow.id, row))) throw new Error('Não foi possível registrar a resposta do agente.');
  };
  let { reply, error, usd } = await ask();
  // A resposta que não vai sair também custou.
  const drop = () => log({ action: 'juntou', reply: null, error: null, usd });
  const later = reply && (await hears.more?.().catch(async (err: unknown) => {
    await drop().catch(() => {});
    throw err;
  }));
  if (later) {
    await drop();
    lines.push({ from: 'person', text: later });
    // Urgência e pedido de pessoa continuam sem passar pela IA.
    const exit = isUrgent(later) ? 'urgencia' : wantsPerson(later) ? 'equipe' : null;
    if (exit) return { exit, texts: [], buttons: [], notes: turn.known };
    ({ reply, error, usd } = await ask());
  }
  await log(logRow(reply, error, usd));
  if (!reply) throw new Error(error ?? 'A IA não respondeu agora.');
  await keepReading(db, token, person, reply);
  return reply;
}

export const logRow = (reply: AgentReply | null, error: string | undefined, usd: number) => ({
  action: reply ? (reply.exit ?? 'responder') : 'falha',
  reply: reply?.texts.join('\n') || null,
  error: error ?? null,
  usd,
});
