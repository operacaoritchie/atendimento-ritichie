import { timingSafeEqual } from 'node:crypto';
import { runDue } from '@/lib/server/flows';
import { sessionlessDb } from '@/lib/server/server-leads';
import { zernioFetch } from '@/lib/server/zernio';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/** Compara sem revelar, pelo tempo, quantas letras acertaram. */
function secretMatches(given: string, secret: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Cinco idas seguidas ao banco e à Zernio, para saber de qual das duas o servidor está perto. */
async function measure(db: NonNullable<ReturnType<typeof sessionlessDb>>) {
  const timed = async (work: () => PromiseLike<unknown>) => {
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      await work();
      times.push(Math.round(performance.now() - start));
    }
    return times;
  };
  return {
    region: process.env.VERCEL_REGION ?? null,
    db_ms: await timed(() => db.from('brand_settings').select('id')),
    zernio_ms: await timed(async () => (await zernioFetch('/v1/accounts')).text()),
  };
}

/**
 * Relógio dos fluxos: o banco chama a cada minuto e quem estava esperando segue em frente.
 * Sem sessão: a prova é o segredo no cabeçalho. Com `{"medir": true}` só mede a distância até o banco e a Zernio.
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
    const body = (await req.json().catch(() => null)) as { medir?: unknown } | null;
    if (body?.medir === true) return Response.json(await measure(db));
    return Response.json({ ok: true, ran: await runDue(db, token) });
  } catch (err) {
    console.error('flows-tick', err instanceof Error ? err.message : err);
    return Response.json({ error: 'Não foi possível rodar os fluxos.' }, { status: 500 });
  }
}
