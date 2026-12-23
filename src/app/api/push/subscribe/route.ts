import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/** Guarda este aparelho para receber notificações, na conta de quem está logado (mesmo que antes fosse de outra). */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as {
    endpoint?: unknown;
    keys?: { p256dh?: unknown; auth?: unknown };
  } | null;
  const endpoint = body?.endpoint;
  const p256dh = body?.keys?.p256dh;
  const auth = body?.keys?.auth;
  if (
    typeof endpoint !== 'string' ||
    typeof p256dh !== 'string' ||
    typeof auth !== 'string' ||
    !endpoint.startsWith('https://')
  ) {
    return NextResponse.json({ error: 'Assinatura inválida.' }, { status: 400 });
  }

  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return NextResponse.json({ error: 'Sessão expirada.' }, { status: 401 });

  const ua = (req.headers.get('user-agent') ?? '').slice(0, 300) || null;
  const { error } = await supabase.rpc('push_save_device', {
    p_endpoint: endpoint,
    p_p256dh: p256dh,
    p_auth: auth,
    p_user_agent: ua,
  });
  if (error) return NextResponse.json({ error: 'Não foi possível guardar este aparelho.' }, { status: 500 });
  return NextResponse.json({ ok: true });
}
