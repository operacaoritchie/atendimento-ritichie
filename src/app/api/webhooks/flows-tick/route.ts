import { runDue } from '@/lib/server/flows';
import { sessionlessDb } from '@/lib/server/server-leads';
import { zernioFetch } from '@/lib/server/zernio';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

type Db = NonNullable<ReturnType<typeof sessionlessDb>>;

/** O segredo mora no cofre do banco. Aqui só se pergunta se o que chegou confere. */
async function tickAllowed(db: Db, authorization: string | null): Promise<boolean> {
  const given = /^Bearer ([0-9A-Za-z_-]{32,200})$/.exec(authorization ?? '')?.[1];
  if (!given) return false;
  const { data, error } = await db.rpc('flow_tick_ok', { p_secret: given });
  if (error) throw new Error(error.message);
  return data === true;
}

/** Cinco idas seguidas ao banco e à Zernio, para saber de qual das duas o servidor está perto. */
async function measure(db: Db) {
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
    db_ms: await timed(() => db.rpc('flow_tick_ok', { p_secret: '' })),
    zernio_ms: await timed(async () => (await zernioFetch('/v1/accounts')).text()),
  };
}

/**
 * Relógio dos fluxos: o banco chama a cada minuto e quem estava esperando segue em frente.
 * Sem sessão: a prova é o segredo no cabeçalho. Com `{"medir": true}` só mede a distância até o banco e a Zernio.
 */
export async function POST(req: Request) {
  const token = process.env.PUSH_WEBHOOK_TOKEN;
  const db = sessionlessDb();
  if (!token || !db) return Response.json({ error: 'Relógio não configurado.' }, { status: 503 });
  try {
    if (!(await tickAllowed(db, req.headers.get('authorization')))) {
      return Response.json({ error: 'Não autorizado.' }, { status: 401 });
    }
    const body = (await req.json().catch(() => null)) as { medir?: unknown } | null;
    if (body?.medir === true) return Response.json(await measure(db));
    return Response.json({ ok: true, ran: await runDue(db, token) });
  } catch (err) {
    console.error('flows-tick', err instanceof Error ? err.message : err);
    return Response.json({ error: 'Não foi possível rodar os fluxos.' }, { status: 500 });
  }
}
