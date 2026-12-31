import { z } from 'zod';
import { BASE_MAX } from '@/lib/agent/types';
import { getAccess, type Access } from '@/lib/server/access';
import { usd } from '@/lib/agent/settings';
import { GUIDE_MAX } from '@/lib/flows/types';
import { askAgent, hasAgentKey } from '@/lib/server/agent';
import { logRow } from '@/lib/server/agent-live';

export const maxDuration = 60;

const short = z.string().max(80);
const input = z.object({
  base: z.string().trim().min(1).max(BASE_MAX),
  can: z.object({ answers: z.boolean().optional(), buttons: z.boolean().optional(), notes: z.boolean().optional() }),
  known: z.object({ area: short, day: short, time: short }),
  flowId: z.string().uuid().optional(),
  followUp: z.object({ guide: z.string().max(GUIDE_MAX) }).optional(),
  lines: z.array(z.object({ from: z.enum(['person', 'robot']), text: z.string().max(4000), buttons: z.array(short).max(13).optional() })).min(1).max(80),
});

async function admin(): Promise<Response | Access> {
  const access = await getAccess();
  if (access instanceof Response) return access;
  return access.member.role === 'admin' ? access : Response.json({ error: 'Só administradores usam o Agente de IA.' }, { status: 403 });
}

/** A chave da IA está no servidor? Só diz sim ou não. */
export async function GET() {
  const access = await admin();
  return access instanceof Response ? access : Response.json({ key: hasAgentKey() });
}

/** Uma resposta do Agente de IA para o botão Testar. Não envia nada: só registra o custo, que conta no limite do mês. Só administrador, como os fluxos. */
export async function POST(req: Request) {
  const access = await admin();
  if (access instanceof Response) return access;
  if (!hasAgentKey()) return Response.json({ error: 'Falta cadastrar a chave da IA no servidor.' }, { status: 503 });
  const body = input.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: 'O teste mandou dados que o agente não aceita.' }, { status: 400 });
  const { flowId, ...q } = body.data;
  const { data, error } = await access.db.rpc('agent_status');
  const now = data as { spent: number; limit: number } | null;
  if (error || !now) return Response.json({ error: 'Não foi possível conferir o limite do mês.' }, { status: 503 });
  if (now.spent >= now.limit) return Response.json({ error: `O agente chegou ao limite do mês (${usd(now.limit)}).` }, { status: 409 });
  // No teste a leitura vem sempre, para conferir se a IA acerta antes de ligar.
  const answer = await askAgent({ ...q, reads: !q.followUp });
  const log = await access.db.rpc('agent_log_test', { p_data: { flowId, ...logRow(answer.reply, answer.error, answer.usd) } });
  if (log.error) console.error('agente de IA: registro do teste', log.error.message);
  return Response.json(answer);
}
