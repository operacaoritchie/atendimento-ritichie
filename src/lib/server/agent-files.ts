import { filesOf } from '@/lib/flows/inbound';
import type { FlowInbound, FlowPerson, InboundFile } from '@/lib/flows/types';
import type { Message } from '@/lib/types';
import { fetchWithTimeout, zernioFetch } from '@/lib/server/zernio';

/**
 * As fotos e os PDFs que a pessoa mandou ao Agente de IA. São baixados na hora, vão para a IA e não ficam guardados.
 * Qualquer arquivo que não abra lança com o motivo, e a conversa vai para a equipe.
 */

export type AgentFile =
  | { kind: 'image'; type: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp'; data: string }
  | { kind: 'pdf'; data: string };

/** Fotos mandadas juntas chegam como mensagens separadas: espera um pouco e lê todas de uma vez. */
const GATHER_MS = 4_000;
const BEFORE_MS = 20_000;
const MAX_FILES = 5;
const MAX_BYTES = 7 * 1024 * 1024;
/** Curtos de propósito: com a IA e as pausas entre mensagens, tudo precisa caber nos 90 segundos em que o banco segura a pessoa. */
const LIST_TIMEOUT_MS = 3_000;
const DOWNLOAD_MS = 8_000;

/** O tipo vem do conteúdo, não do nome nem do que o aviso diz. */
export function readable(bytes: Uint8Array): AgentFile | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const has = (text: string, at = 0) => b.subarray(at, at + text.length).toString('latin1') === text;
  const image = (type: Extract<AgentFile, { kind: 'image' }>['type']): AgentFile => ({ kind: 'image', type, data: b.toString('base64') });
  if (has('\xff\xd8\xff')) return image('image/jpeg');
  if (has('\x89PNG')) return image('image/png');
  if (has('GIF8')) return image('image/gif');
  if (has('RIFF') && has('WEBP', 8)) return image('image/webp');
  if (has('%PDF-')) return { kind: 'pdf', data: b.toString('base64') };
  return null;
}

/** Arquivo do WhatsApp fica na Zernio e precisa da chave; a chave não vai para nenhum outro endereço. */
function open(raw: string, signal: AbortSignal): Promise<Response> {
  const url = new URL(raw, 'https://zernio.com');
  if (url.protocol !== 'https:' || !/\.[a-z]{2,}$/i.test(url.hostname)) throw new Error('endereço não permitido');
  const path = /(^|\.)zernio\.com$/.test(url.hostname) ? url.pathname.match(/^(?:\/api)?(\/v1\/whatsapp\/media\/.+)$/)?.[1] : undefined;
  return path ? zernioFetch(path + url.search, { signal }, DOWNLOAD_MS) : fetchWithTimeout(url.href, { signal, cache: 'no-store' }, DOWNLOAD_MS);
}

async function download(file: InboundFile): Promise<AgentFile> {
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    if (!file.url) throw new Error('sem endereço');
    const res = await open(file.url, AbortSignal.timeout(DOWNLOAD_MS));
    if (!res.ok || !res.body) throw new Error(`resposta ${res.status}`);
    for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += part.byteLength;
      if (size > MAX_BYTES) break;
      parts.push(part);
    }
  } catch (err) {
    // Só o motivo: o endereço leva ao arquivo da pessoa.
    console.error('agente de IA: arquivo', err instanceof Error ? err.message : 'falha');
    throw new Error('Não foi possível abrir o arquivo que a pessoa mandou.');
  }
  if (size > MAX_BYTES) throw new Error('O arquivo é grande demais para o agente ler.');
  const read = readable(Buffer.concat(parts));
  if (!read) throw new Error('O agente só lê foto e PDF, e a pessoa mandou outro tipo de arquivo.');
  return read;
}

async function recent(person: FlowPerson): Promise<Message[]> {
  try {
    const query = new URLSearchParams({ accountId: person.accountId, limit: '15', sortOrder: 'desc' });
    const res = await zernioFetch(`/v1/inbox/conversations/${encodeURIComponent(person.conversationId)}/messages?${query}`, undefined, LIST_TIMEOUT_MS);
    const body = (res.ok ? await res.json() : null) as { messages?: Message[] } | null;
    return Array.isArray(body?.messages) ? body.messages : [];
  } catch {
    return [];
  }
}

/** Os arquivos desta mensagem e os que vieram junto com ela. `until`: até que hora já foram lidos. */
export async function gatherFiles(person: FlowPerson, event: Pick<FlowInbound, 'files' | 'at'>, readUntil: string | undefined): Promise<{ files: AgentFile[]; until: string }> {
  await new Promise<void>((r) => setTimeout(r, GATHER_MS));
  const at = Date.parse(event.at);
  const from = Math.max(at - BEFORE_MS, Date.parse(readUntil ?? '') || 0);
  const found = (await recent(person))
    .filter((m) => m.direction === 'incoming')
    .map((m) => ({ at: Date.parse(m.createdAt), silent: !m.message?.trim(), files: filesOf(m.attachments) }))
    // Arquivo com legenda, fora este, é respondido na vez dele.
    .filter((m) => m.files.length > 0 && (m.at === at || (m.silent && m.at > from)))
    .reverse();
  if (!found.some((m) => m.at === at)) found.push({ at, silent: true, files: event.files ?? [] });
  const files = await Promise.all(found.flatMap((m) => m.files).slice(0, MAX_FILES).map(download));
  // A hora do aviso e a da lista podem diferir um pouco: a mesma foto não conta duas vezes.
  return { files: files.filter((f, i) => files.findIndex((g) => g.data === f.data) === i), until: new Date(Math.max(...found.map((m) => m.at))).toISOString() };
}
