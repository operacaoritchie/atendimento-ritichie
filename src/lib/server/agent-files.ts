import { filesOf } from '@/lib/flows/inbound';
import type { FlowInbound, FlowPerson, InboundFile } from '@/lib/flows/types';
import type { Message } from '@/lib/types';
import { NoTranscription, transcribe } from '@/lib/server/transcribe';
import { fetchWithTimeout, zernioFetch } from '@/lib/server/zernio';

/**
 * As fotos, os PDFs e os áudios que a pessoa mandou ao Agente de IA. São baixados na hora e não ficam guardados.
 * Foto e PDF vão para a IA; áudio vira texto antes. Qualquer arquivo que não abra leva a conversa para a equipe.
 */

export type AgentFile =
  | { kind: 'image'; type: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp'; data: string }
  | { kind: 'pdf'; data: string };
/** `seconds` é 0 quando o formato não diz a duração. */
interface AudioFile {
  kind: 'audio';
  type: string;
  data: string;
  seconds: number;
}

/** Fotos mandadas juntas chegam como mensagens separadas: espera um pouco e lê todas de uma vez. */
const GATHER_MS = 4_000;
const BEFORE_MS = 20_000;
const MAX_FILES = 5;
const MAX_BYTES = 7 * 1024 * 1024;
/** Curtos de propósito: com a IA e as pausas entre mensagens, tudo precisa caber nos 90 segundos em que o banco segura a pessoa. */
const LIST_TIMEOUT_MS = 3_000;
const DOWNLOAD_MS = 8_000;
/** Tudo junto: a espera, a lista, os arquivos e a transcrição. */
const READ_MS = 18_000;
const AUDIO_MAX_SECONDS = 180;
/** Para o formato que não diz a duração: 3 minutos de MP3 comum. */
const AUDIO_MAX_BYTES = 3 * 1024 * 1024;

/** O tipo vem do conteúdo, não do nome nem do que o aviso diz. */
export function readable(bytes: Uint8Array, sentAs = ''): AgentFile | AudioFile | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const has = (text: string, at = 0) => b.subarray(at, at + text.length).toString('latin1') === text;
  const image = (type: Extract<AgentFile, { kind: 'image' }>['type']): AgentFile => ({ kind: 'image', type, data: b.toString('base64') });
  if (has('\xff\xd8\xff')) return image('image/jpeg');
  if (has('\x89PNG')) return image('image/png');
  if (has('GIF8')) return image('image/gif');
  if (has('RIFF') && has('WEBP', 8)) return image('image/webp');
  if (has('%PDF-')) return { kind: 'pdf', data: b.toString('base64') };
  const audio = (type: string, seconds = 0): AudioFile => ({ kind: 'audio', type, data: b.toString('base64'), seconds });
  if (has('OggS')) {
    // Áudio gravado no WhatsApp: a última página diz quantas amostras já passaram, a 48 mil por segundo.
    const last = b.lastIndexOf('OggS');
    return audio('audio/ogg', last + 14 <= b.length ? Math.max(0, Number(b.readBigInt64LE(last + 6)) / 48_000) : 0);
  }
  if (sentAs === 'audio') {
    if (has('ID3') || (b[0] === 0xff && (b[1] & 0xe6) === 0xe2)) return audio('audio/mpeg');
    if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return audio('audio/aac');
    if (has('ftyp', 4)) return audio('audio/mp4');
    if (has('#!AMR')) return audio('audio/amr');
  }
  return null;
}

/** Arquivo do WhatsApp fica na Zernio e precisa da chave; a chave não vai para nenhum outro endereço. */
function open(raw: string, signal: AbortSignal): Promise<Response> {
  const url = new URL(raw, 'https://zernio.com');
  if (url.protocol !== 'https:' || !/\.[a-z]{2,}$/i.test(url.hostname)) throw new Error('endereço não permitido');
  const path = /(^|\.)zernio\.com$/.test(url.hostname) ? url.pathname.match(/^(?:\/api)?(\/v1\/whatsapp\/media\/.+)$/)?.[1] : undefined;
  return path ? zernioFetch(path + url.search, { signal }, DOWNLOAD_MS) : fetchWithTimeout(url.href, { signal, cache: 'no-store' }, DOWNLOAD_MS);
}

async function download(file: InboundFile, deadline: AbortSignal): Promise<AgentFile | AudioFile> {
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    if (!file.url) throw new Error('sem endereço');
    const res = await open(file.url, AbortSignal.any([deadline, AbortSignal.timeout(DOWNLOAD_MS)]));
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
  const read = readable(Buffer.concat(parts), file.type);
  if (!read) throw new Error('O agente só lê foto, PDF e áudio, e a pessoa mandou outro tipo de arquivo.');
  if (read.kind === 'audio' && (read.seconds ? read.seconds > AUDIO_MAX_SECONDS : size > AUDIO_MAX_BYTES)) throw new Error('O áudio tem mais de 3 minutos.');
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

/** Os arquivos desta mensagem e os que vieram junto com ela. `until`: até que hora já foram vistos. */
async function gather(person: FlowPerson, event: Pick<FlowInbound, 'files' | 'at'>, readUntil: string | undefined): Promise<{ files: InboundFile[]; until: string }> {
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
  return { files: found.flatMap((m) => m.files).slice(0, MAX_FILES), until: new Date(Math.max(...found.map((m) => m.at))).toISOString() };
}

export interface ReadFiles {
  /** Foto e PDF, para a IA ver. */
  files: AgentFile[];
  /** O que foi dito nos áudios. */
  text: string;
  /** Como tudo entra na conversa que o agente lê. */
  said: string;
  until: string;
  /** Duração somada dos áudios, e o custo de passar para texto. */
  audio: { seconds: number; usd: number } | null;
  /** Não deu para ouvir: a pessoa pode escrever. */
  unheard?: string;
  /** Não deu para ler: a equipe assume. */
  error?: string;
}

const SAID = { image: '[mandou uma foto]', pdf: '[mandou um documento]' };

/** Lê o que a pessoa mandou. Nunca lança: o motivo vem em `unheard` ou em `error`. */
export async function readFiles(person: FlowPerson, event: Pick<FlowInbound, 'files' | 'at' | 'text'>, readUntil: string | undefined): Promise<ReadFiles> {
  const deadline = AbortSignal.timeout(READ_MS);
  const got = await gather(person, event, readUntil);
  const out: ReadFiles = { files: [], text: '', said: event.text, until: got.until, audio: null };
  try {
    const all = await Promise.all(got.files.map((f) => download(f, deadline)));
    // A hora do aviso e a da lista podem diferir um pouco: o mesmo arquivo não conta duas vezes.
    const unique = all.filter((f, i) => all.findIndex((g) => g.data === f.data) === i);
    out.files = unique.filter((f): f is AgentFile => f.kind !== 'audio');
    const audios = unique.filter((f): f is AudioFile => f.kind === 'audio');
    const heard = await Promise.allSettled(audios.map((a) => transcribe(a, deadline)));
    const texts = heard.flatMap((h) => (h.status === 'fulfilled' ? [h.value] : []));
    // O que já foi transcrito foi cobrado, mesmo quando outro áudio falha.
    if (texts.length) out.audio = { seconds: audios.reduce((sum, a) => sum + a.seconds, 0), usd: texts.reduce((sum, t) => sum + t.usd, 0) };
    const failed = heard.find((h): h is PromiseRejectedResult => h.status === 'rejected')?.reason as Error | undefined;
    if (failed instanceof NoTranscription) out.unheard = failed.message;
    else if (failed) out.error = failed.message;
    else if (audios.length && texts.some((t) => !t.text)) out.unheard = 'Não deu para entender o áudio.';
    out.text = texts.map((t) => t.text).filter(Boolean).join('\n');
    out.said = [...out.files.map((f) => SAID[f.kind]), ...texts.filter((t) => t.text).map((t) => `[áudio] ${t.text}`), out.unheard && '[áudio que não deu para ouvir]', event.text].filter(Boolean).join(' ');
  } catch (err) {
    out.error = err instanceof Error ? err.message : 'Não foi possível abrir o arquivo que a pessoa mandou.';
  }
  return out;
}
