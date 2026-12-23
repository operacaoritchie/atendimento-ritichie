import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Tempo em que o endereço de áudio de uma ligação continua valendo (cobre reconexões). */
const TTL_SECONDS = 2 * 60 * 60;

/** Deriva do segredo do webhook, com rótulo próprio: um valor não serve no lugar do outro. */
function mac(label: string, value: string): string | null {
  const secret = process.env.PUSH_WEBHOOK_TOKEN;
  if (!secret) return null;
  return createHmac('sha256', secret).update(`call-media:${label}:${value}`).digest('hex');
}

export interface CallSession {
  token: string;
  topic: string;
}

/** Endereço de uso único: o token vai na URL que a operadora abre; o canal só quem criou a ligação conhece. */
export function createCallSession(now = Date.now()): CallSession | null {
  const id = `${randomBytes(16).toString('hex')}.${Math.floor(now / 1000) + TTL_SECONDS}`;
  const signature = mac('token', id);
  const topic = mac('topic', id);
  return signature && topic ? { token: `${id}.${signature}`, topic: `call-${topic}` } : null;
}

/** Canal da ligação, ou null se o token for falso ou tiver vencido. */
export function topicOfToken(token: string | null, now = Date.now()): string | null {
  const match = /^([0-9a-f]{32}\.(\d{10}))\.([0-9a-f]{64})$/.exec(token ?? '');
  if (!match) return null;
  const expected = mac('token', match[1]);
  if (!expected || !timingSafeEqual(Buffer.from(expected), Buffer.from(match[3]))) return null;
  if (Number(match[2]) * 1000 < now) return null;
  const topic = mac('topic', match[1]);
  return topic ? `call-${topic}` : null;
}
