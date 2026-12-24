import { timingSafeEqual } from 'node:crypto';
import { runDue } from '@/lib/server/flows';
import { sessionlessDb } from '@/lib/server/server-leads';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/** Compara sem revelar, pelo tempo, quantas letras acertaram. */
function secretMatches(given: string, secret: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Relógio dos fluxos: o banco chama a cada minuto e quem estava esperando segue em frente.
 * Sem sessão: a prova é o segredo no cabeçalho.
 */
export async function POST(req: Request) {
  const secret = process.env.FLOWS_TICK_SECRET;
  const token = process.env.PUSH_WEBHOOK_TOKEN;
  const db = sessionlessDb();
  if (!secret || !token || !db) return Response.json({ error: 'Relógio não configurado.' }, { status: 503 });
  if (!secretMatches(req.headers.get('authorization') ?? '', `Bearer ${secret}`)) {
    return Response.json({ error: 'Não autorizado.' }, { status: 401 });
  }
  try {
    return Response.json({ ok: true, ran: await runDue(db, token) });
  } catch (err) {
    console.error('flows-tick', err instanceof Error ? err.message : err);
    return Response.json({ error: 'Não foi possível rodar os fluxos.' }, { status: 500 });
  }
}
