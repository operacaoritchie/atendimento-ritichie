import { z } from 'zod';
import { BASE_MAX } from '@/lib/agent/types';
import { getAccess } from '@/lib/server/access';
import { askAgent, hasAgentKey } from '@/lib/server/agent';

export const maxDuration = 60;

const short = z.string().max(80);
const input = z.object({
  base: z.string().trim().min(1).max(BASE_MAX),
  can: z.object({ answers: z.boolean().optional(), buttons: z.boolean().optional(), notes: z.boolean().optional() }),
  known: z.object({ area: short, day: short, time: short }),
  lines: z.array(z.object({ from: z.enum(['person', 'robot']), text: z.string().max(4000), buttons: z.array(short).max(13).optional() })).min(1).max(80),
});

async function admin(): Promise<Response | null> {
  const access = await getAccess();
  if (access instanceof Response) return access;
  return access.member.role === 'admin' ? null : Response.json({ error: 'Só administradores usam o Agente de IA.' }, { status: 403 });
}

/** A chave da IA está no servidor? Só diz sim ou não. */
export async function GET() {
  return (await admin()) ?? Response.json({ key: hasAgentKey() });
}

/** Uma resposta do Agente de IA para o botão Testar. Não envia nada e não grava nada. Só administrador, como os fluxos. */
export async function POST(req: Request) {
  const denied = await admin();
  if (denied) return denied;
  if (!hasAgentKey()) return Response.json({ error: 'Falta cadastrar a chave da IA no servidor.' }, { status: 503 });
  const body = input.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: 'O teste mandou dados que o agente não aceita.' }, { status: 400 });
  return Response.json(await askAgent(body.data));
}
