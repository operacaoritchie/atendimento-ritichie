import { NextResponse } from 'next/server';
import { getAccess } from '@/lib/server/access';
import { createCallSession } from '@/lib/server/call-session';

/** Prepara uma ligação atendida no navegador. Em teste: só administrador. */
export async function POST(req: Request) {
  const access = await getAccess();
  if (access instanceof Response) return access;
  if (access.member.role !== 'admin') {
    return NextResponse.json({ error: 'Só administradores podem usar o teste de ligação.' }, { status: 403 });
  }
  const session = createCallSession();
  if (!session) return NextResponse.json({ error: 'PUSH_WEBHOOK_TOKEN não configurado.' }, { status: 503 });
  const host = new URL(req.url).host;
  return NextResponse.json({
    topic: session.topic,
    mediaUrl: `wss://${host}/api/webhooks/call-media?t=${session.token}`,
  });
}
