import { createHmac, timingSafeEqual } from 'node:crypto';
import { localizePreview } from './format';

/** Regras puras das notificações push: assinatura do webhook da Zernio e texto da notificação. */

export interface PushPayload {
  title: string;
  body: string;
  /** Mesma conversa substitui a notificação anterior em vez de empilhar. */
  tag: string;
  /** Para onde o toque na notificação leva. */
  url: string;
  /** Teste: aparece mesmo com o CRM aberto na frente. */
  force?: boolean;
}

const BODY_MAX = 120;
const ID_24 = /^[0-9a-f]{24}$/i;

/** Confere a assinatura v1: HMAC-SHA256 (hex) do corpo cru com o segredo do webhook. */
export function verifyZernioSignature(rawBody: string, header: string | null | undefined, secret: string): boolean {
  if (!header || !secret) return false;
  const given = header.trim().replace(/^sha256=/i, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(given)) return false;
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest();
  return timingSafeEqual(expected, Buffer.from(given, 'hex'));
}

export function truncate(text: string, max = BODY_MAX): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

const MEDIA_LABEL: Record<string, string> = {
  image: '📷 Foto',
  video: '🎥 Vídeo',
  audio: '🎤 Áudio',
  voice: '🎤 Áudio',
  document: '📄 Documento',
  file: '📄 Arquivo',
  sticker: 'Figurinha',
  location: '📍 Localização',
};

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

/** Nome para o título: nome do contato, senão o telefone com "+", senão um texto neutro. */
export function senderTitle(sender: Record<string, unknown>): string {
  const name = str(sender.name).trim() || str(sender.username).trim();
  if (name) return name;
  const id = str(sender.id).replace(/\D/g, '');
  return id.length >= 8 ? `+${id}` : 'Nova mensagem';
}

function mediaBody(message: Record<string, unknown>): string {
  const first = Array.isArray(message.attachments) ? obj(message.attachments[0]) : {};
  const type = (str(first.type) || str(message.type) || str(message.messageType)).toLowerCase();
  return MEDIA_LABEL[type] ?? (type ? '📎 Anexo' : 'Nova mensagem');
}

/** Telefone (só dígitos) de quem mandou a mensagem, ou '' se o aviso não trouxer. */
export function senderPhone(event: unknown): string {
  const sender = obj(obj(obj(event).message).sender);
  return (str(sender.id) || str(sender.username)).replace(/\D/g, '');
}

/** Endereço da conversa no CRM (`/?conversation=<conta>:<conversa>`). Sem conta conhecida, abre o início. */
export function conversationUrl(accountId: string, conversationId: string): string {
  if (!ID_24.test(accountId) || !conversationId) return '/';
  return `/?conversation=${encodeURIComponent(`${accountId}:${conversationId}`)}`;
}

/**
 * Transforma o aviso `message.received` da Zernio em notificação.
 * Devolve null para o que não é mensagem recebida de WhatsApp.
 */
export function buildPushPayload(event: unknown): PushPayload | null {
  const root = obj(event);
  if (str(root.event) !== 'message.received') return null;
  const message = obj(root.message);
  const platform = str(message.platform) || str(obj(root.account).platform);
  if (platform && platform !== 'whatsapp') return null;
  const direction = str(message.direction);
  if (direction && direction !== 'incoming') return null;

  const conversationId = str(message.conversationId) || str(obj(root.conversation).id);
  const account = obj(root.account);
  const accountId = str(account.id) || str(account._id);
  const text = str(message.text);

  return {
    title: senderTitle(obj(message.sender)),
    body: text.trim() ? truncate(localizePreview(text)) : mediaBody(message),
    tag: conversationId ? `conv:${conversationId}` : 'zerncrm',
    url: conversationUrl(accountId, conversationId),
  };
}
