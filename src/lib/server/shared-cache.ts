import { getCache } from '@vercel/functions';

/**
 * Guarda por alguns minutos o que quase nunca muda na Zernio. A Vercel roda vários servidores ao mesmo tempo:
 * guardar só na memória fazia cada um ler tudo de novo. A memória fica como reserva curta, para o cache
 * dividido fora do ar não virar uma chamada à Zernio por consulta de tela.
 */
const MEMORY_MS = 60_000;
const memory = new Map<string, { value: unknown; until: number }>();
const reading = new Map<string, Promise<unknown>>();
const shared = () => getCache({ namespace: 'zernio' });

/**
 * Devolve o que está guardado ou lê com `load`. Resposta nula não é guardada. `fresh` lê de novo e troca.
 * Pedidos ao mesmo tempo dividem uma leitura; se ela falhar, cada um tenta por si e recebe o próprio erro.
 */
export async function remember<T>(
  key: string,
  ttlSeconds: number,
  load: () => Promise<T | null>,
  opts?: { fresh?: boolean },
): Promise<T | null> {
  if (opts?.fresh) return read(key, ttlSeconds, load);
  const local = memory.get(key);
  if (local && local.until > Date.now()) return local.value as T;

  const current = reading.get(key);
  if (current) {
    const value = await current.catch(() => null);
    return value === null ? read(key, ttlSeconds, load) : (value as T);
  }
  const started = lookUp(key, ttlSeconds, load).finally(() => reading.delete(key));
  reading.set(key, started);
  return started;
}

async function lookUp<T>(key: string, ttlSeconds: number, load: () => Promise<T | null>): Promise<T | null> {
  const hit = await shared().get(key).catch(() => null);
  if (hit === null || hit === undefined) return read(key, ttlSeconds, load);
  keep(key, ttlSeconds, hit);
  return hit as T;
}

async function read<T>(key: string, ttlSeconds: number, load: () => Promise<T | null>): Promise<T | null> {
  const value = await load();
  if (value === null) return null;
  keep(key, ttlSeconds, value);
  await shared().set(key, value, { ttl: ttlSeconds, name: key }).catch(() => {});
  return value;
}

function keep(key: string, ttlSeconds: number, value: unknown) {
  memory.set(key, { value, until: Date.now() + Math.min(MEMORY_MS, ttlSeconds * 1000) });
}

export async function forget(key: string): Promise<void> {
  memory.delete(key);
  await shared().delete(key).catch(() => {});
}
