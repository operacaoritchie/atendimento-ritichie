import type { Conversation, Message } from './types';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Midnight-local for calendar-day comparisons. */
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

const calendarDayDiff = (from: Date, to: Date) =>
  Math.round((startOfDay(to).getTime() - startOfDay(from).getTime()) / DAY_MS);

export function formatRelativeTime(iso: string, now: Date = new Date()): string {
  const then = new Date(iso);
  const diffMs = now.getTime() - then.getTime();

  if (diffMs < MINUTE_MS) return 'agora';
  if (diffMs < HOUR_MS) return `${Math.round(diffMs / MINUTE_MS)}m`;
  if (diffMs < DAY_MS) return `${Math.round(diffMs / HOUR_MS)}h`;

  const dayDiff = calendarDayDiff(then, now);
  if (dayDiff === 1) return 'ontem';
  if (dayDiff < 7) return `${dayDiff}d`;
  return then.toLocaleDateString('pt-BR', { month: 'short', day: 'numeric' });
}

const PREVIEW_PLACEHOLDERS: Record<string, string> = {
  image: '📷 Foto',
  photo: '📷 Foto',
  video: '🎥 Vídeo',
  audio: '🎤 Áudio',
  voice: '🎤 Mensagem de voz',
  document: '📎 Documento',
  file: '📎 Arquivo',
  sticker: 'Figurinha',
  location: '📍 Localização',
  contacts: 'Contato',
};

/**
 * Avisos em inglês que chegam no lugar do texto (conteúdo que a API oficial não entrega
 * e respostas ao pedido de ligação). Devolve null para texto comum.
 */
export function systemNotice(
  text: string | null | undefined,
  unsupportedType?: unknown,
): { short: string; long: string } | null {
  const raw = (text ?? '').trim();
  if (/^\[unsupported message\]$/i.test(raw)) {
    return unsupportedType === 'edit'
      ? {
          short: '✏️ Mensagem editada',
          long: '✏️ O cliente editou uma mensagem. O WhatsApp não envia o texto novo. Se precisar, pergunte o que mudou.',
        }
      : {
          short: '⚠️ Mensagem que não dá para exibir',
          long: '⚠️ Esta mensagem não pode ser exibida aqui. Peça para enviar de novo em texto.',
        };
  }
  const call = /^\[call permission (accepted|rejected|declined)(?:, *(permanent|temporary))?\]$/i.exec(raw);
  if (!call) return null;
  const notice =
    call[1].toLowerCase() !== 'accepted'
      ? '📞 Cliente não autorizou ligações'
      : `📞 Cliente autorizou ligações${call[2]?.toLowerCase() === 'temporary' ? ' por um tempo' : ''}`;
  return { short: notice, long: notice };
}

/** A Zernio manda "[image]" quando a mensagem não tem texto; mostramos em português. */
export function localizePreview(text: string | null | undefined): string {
  const notice = systemNotice(text);
  if (notice) return notice.short;
  const raw = (text ?? '').trim();
  const match = /^\[([a-z_]+)\]$/i.exec(raw);
  if (!match) return text ?? '';
  return PREVIEW_PLACEHOLDERS[match[1].toLowerCase()] ?? text ?? '';
}

export function messagePreviewText(m: Pick<Message, 'message' | 'attachments'>): string {
  const text = (m.message ?? '').trim();
  if (text) return systemNotice(text)?.short ?? text;
  const first = m.attachments?.[0];
  if (first) {
    if (first.type === 'audio') return '🎤 Mensagem de voz';
    if (first.type === 'image') return '📷 Foto';
    if (first.type === 'video') return '🎥 Vídeo';
    return '📎 Anexo';
  }
  return 'Mensagem';
}

/**
 * Best-effort phone formatter: '+' + digits, space after a 2-digit country
 * code guess, then groups of 3. NANP numbers (11 digits starting with 1) get
 * the conventional +1 XXX XXX XXXX. Deterministic, no external lib.
 * '+34666777888' -> '+34 666 777 888', '+14155552671' -> '+1 415 555 2671'
 */
export function formatPhonePretty(input: string): string {
  const digits = (input || '').replace(/\D/g, '');
  if (!digits) return input;
  // NANP: country code is the single digit '1', then 3-3-4 grouping.
  if (digits.length === 11 && digits.startsWith('1')) {
    return `+1 ${digits.slice(1, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}`;
  }
  // Brasil: +55 DD 9XXXX-XXXX (celular) ou +55 DD XXXX-XXXX (fixo ou celular antigo).
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
    const area = digits.slice(2, 4);
    const local = digits.slice(4);
    const cut = local.length - 4;
    return `+55 ${area} ${local.slice(0, cut)}-${local.slice(cut)}`;
  }
  const cc = digits.slice(0, 2);
  const rest = digits.slice(2);
  const groups = rest.match(/.{1,3}/g) ?? [];
  return ['+' + cc, ...groups].join(' ').trim();
}

export function dateSeparatorLabel(date: Date, now: Date = new Date()): string {
  const dayDiff = calendarDayDiff(date, now);
  if (dayDiff === 0) return 'Hoje';
  if (dayDiff === 1) return 'Ontem';
  const differentYear = date.getFullYear() !== now.getFullYear();
  return date.toLocaleDateString('pt-BR', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(differentYear ? { year: 'numeric' } : {}),
  });
}

/** Best display name for a conversation row / thread header. */
export function conversationDisplayName(conv: Conversation): string {
  if (conv.participantName) return conv.participantName;
  if (conv.participantUsername) return conv.participantUsername;
  if (conv.platform === 'whatsapp' && conv.participantId) {
    return formatPhonePretty(`+${conv.participantId}`);
  }
  return 'Conversa';
}

export function initials(name?: string): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const first = words[0][0];
  const last = words.length > 1 ? words[words.length - 1][0] : '';
  return (first + last).toUpperCase();
}

/** Stable avatar colors, one per person, so the same contact always looks the same. */
export function avatarStyle(seed?: string | null): { backgroundColor: string; color: string } {
  const text = (seed ?? '').trim().toLowerCase();
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  const hue = text ? hash % 360 : 220;
  return { backgroundColor: `hsl(${hue} 45% 40%)`, color: '#fff' };
}
