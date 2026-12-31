import { isUrgent, wantsPerson } from '@/lib/agent/rules';
import { plain } from '@/lib/flows/fields';
import { filesOf } from '@/lib/flows/inbound';
import { STOP_WORDS } from '@/lib/flows/message';
import type { FlowInbound, FlowPerson } from '@/lib/flows/types';
import type { Said } from '@/lib/server/agent-files';
import { zernioFetch } from '@/lib/server/zernio';
import type { Message } from '@/lib/types';

/**
 * Quem conversa costuma mandar uma ideia em várias mensagens, e cada uma chega em um aviso separado, às vezes fora de
 * ordem. O Agente de IA espera a pessoa parar de escrever, junta tudo na ordem dela e responde uma vez só.
 */

/** Sem mensagem nova por este tempo, a pessoa terminou. */
const QUIET_MS = 6_000;
/** Quem não para de escrever recebe resposta mesmo assim. */
const LISTEN_MAX_MS = 20_000;
/** Depois disto não dá para refazer a resposta: o banco segura a pessoa por 90 segundos. O que chegou é respondido em seguida. */
const REDO_UNTIL_MS = 30_000;
/** O aviso pode chegar atrasado: a espera conta de quando ele chegou. */
const LAG_MAX_MS = 10_000;
/** Mensagem anterior que ainda esperava a vez. */
const BEFORE_S = 120;
const LIST_TIMEOUT_MS = 3_000;
const MAX_KEYS = 40;

/** O que o agente já leu nesta conversa: `from`, em segundos, e as mensagens dali em diante. */
export const READ = 'lidas';
interface Read {
  from: number;
  keys: string[];
}

type Heard = Pick<Said, 'at' | 'text'>;
const second = (at: string) => Math.floor((Date.parse(at) || Date.now()) / 1000);
/** O aviso e a lista da Zernio não trazem o mesmo código: a mensagem é reconhecida pela hora e pelo texto. */
const keyOf = (m: Heard) => `${second(m.at)}|${m.text.trim().slice(0, 60)}`;

function readState(raw: string | undefined): Read | null {
  try {
    const v = JSON.parse(raw ?? 'null') as Read | null;
    return v && Array.isArray(v.keys) ? v : null;
  } catch {
    return null;
  }
}
/** Dali para trás, nada mais pede resposta, a não ser `open`. */
export const readUpTo = (last: Heard, others: Heard[] = [], open?: Heard | null): string =>
  JSON.stringify({ from: second(last.at), keys: [...others, last].map(keyOf).filter((k) => !open || k !== keyOf(open)).slice(-MAX_KEYS) } satisfies Read);

const saidStop = (text: string) => STOP_WORDS.has(plain(text).replace(/[.,!?]/g, ''));
/** “Parar”, urgência e pedido de pessoa não esperam. */
const cantWait = (m: Heard) => saidStop(m.text) || isUrgent(m.text) || wantsPerson(m.text);

async function recent(person: FlowPerson): Promise<Said[]> {
  try {
    const query = new URLSearchParams({ accountId: person.accountId, limit: '30', sortOrder: 'desc' });
    const res = await zernioFetch(`/v1/inbox/conversations/${encodeURIComponent(person.conversationId)}/messages?${query}`, undefined, LIST_TIMEOUT_MS);
    const body = (res.ok ? await res.json() : null) as { messages?: Message[] } | null;
    if (!Array.isArray(body?.messages)) return [];
    return body.messages
      .filter((m) => m.direction === 'incoming' && !m.isDeleted)
      .map((m) => ({ at: m.createdAt, text: m.message ?? '', files: filesOf(m.attachments) }))
      .filter((m) => m.text.trim() || m.files.length)
      .reverse();
  } catch {
    return [];
  }
}

export interface Ear {
  /** Esta mensagem já foi lida junto com outra. */
  knows(m: Heard): boolean;
  /** Espera a pessoa terminar. Devolve a mensagem dela e as outras sem resposta, na ordem em que foram escritas. */
  listen(): Promise<Said[]>;
  /** O que chegou enquanto a IA pensava, se ainda der tempo de refazer a resposta. */
  more(): Promise<Said[]>;
  /** Para guardar com a conversa. */
  saved(): string;
}

/** `arrivedAt`: quando o aviso chegou. `skip`: mensagem que tem tratamento próprio, como a palavra-chave. */
export function openEar(person: FlowPerson, event: FlowInbound, raw: string | undefined, arrivedAt: number, skip: (text: string) => boolean): Ear {
  const lockedAt = Date.now();
  const lag = Math.min(LAG_MAX_MS, Math.max(0, arrivedAt - second(event.at) * 1000));
  const state = readState(raw) ?? { from: second(event.at), keys: [] };
  const from = Math.max(state.from, second(event.at) - BEFORE_S);
  const read = new Set(state.keys);
  const mine: Said = { at: event.at, text: event.text, files: event.files ?? [] };

  const newestOf = (list: Said[]) => Math.max(0, ...list.map((m) => second(m.at)));
  async function hear(known: Said[]): Promise<Said[]> {
    for (let listed = false; ; listed = true) {
      const newest = newestOf(known);
      if (known.length) {
        if (known.some(cantWait)) break;
        const left = Math.min(newest * 1000 + lag + QUIET_MS, lockedAt + LISTEN_MAX_MS) - Date.now();
        if (left > 0) await new Promise<void>((r) => setTimeout(r, left));
        else if (listed) break;
      }
      const found = (await recent(person)).filter((m) => second(m.at) >= from && !read.has(keyOf(m)) && !skip(m.text));
      const keys = new Set(found.map(keyOf));
      // Sem a lista, fica o que o aviso trouxe.
      known = [...found, ...known.filter((m) => !keys.has(keyOf(m)))].sort((a, b) => second(a.at) - second(b.at));
      if (newestOf(known) === newest) break;
    }
    for (const m of known) read.add(keyOf(m));
    return known;
  }

  return {
    knows: (m) => read.has(keyOf(m)),
    listen: () => hear([mine]),
    more: async () => (Date.now() - lockedAt > REDO_UNTIL_MS ? [] : hear([])),
    saved: () => JSON.stringify({ from: state.from, keys: [...read].slice(-MAX_KEYS) } satisfies Read),
  };
}

export const askedToStop = (messages: { text: string }[]): boolean => messages.some((m) => saidStop(m.text));
