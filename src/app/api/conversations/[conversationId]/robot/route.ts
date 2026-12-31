import { after } from 'next/server';
import { guardConversation } from '@/lib/server/access';
import { returnToRobot } from '@/lib/server/flows';
import { sessionlessDb } from '@/lib/server/server-leads';
import { createClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
// O agente responde depois do clique, com pausas entre as mensagens.
export const maxDuration = 120;

type Ctx = { params: Promise<{ conversationId: string }> };

/** "Devolver ao robô": tira a pausa. Se a pessoa estava com o Agente de IA, ele continua de onde parou. */
export async function POST(req: Request, ctx: Ctx) {
  const { conversationId } = await ctx.params;
  const denied = await guardConversation(conversationId, 'read', req);
  if (denied) return denied;
  const { accountId } = ((await req.json().catch(() => null)) ?? {}) as { accountId?: unknown };
  if (typeof accountId !== 'string' || !accountId) return Response.json({ error: 'Falta a conta da conversa.' }, { status: 400 });
  try {
    const { agent, answer, followUp } = await returnToRobot(await createClient(), sessionlessDb(), process.env.PUSH_WEBHOOK_TOKEN, { accountId, conversationId }, true);
    if (agent === 'busy') return Response.json({ error: 'O robô está atendendo esta pessoa agora. Tente de novo em instantes.' }, { status: 409 });
    if (answer) after(() => answer().catch((err) => console.error('devolver ao robô: resposta', err instanceof Error ? err.message : err)));
    return Response.json({ agent, followUp: !!followUp });
  } catch (err) {
    console.error('devolver ao robô', err instanceof Error ? err.message : err);
    return Response.json({ error: 'Não foi possível devolver a conversa agora. Tente de novo.' }, { status: 502 });
  }
}
