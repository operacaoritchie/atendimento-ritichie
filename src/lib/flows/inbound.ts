import type { FlowInbound, FlowPlatform } from './types';

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const now = () => new Date().toISOString();
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/**
 * Aviso da Zernio (mensagem recebida ou comentário) no formato do motor. Null para o que não interessa:
 * mensagem nossa, canal sem suporte, ou alguém que é a própria conta (evita o robô falar sozinho).
 */
export function inboundFromWebhook(event: unknown): FlowInbound | null {
  const root = obj(event);
  const account = obj(root.account);
  const accountId = str(account.id) || str(account._id);
  if (!accountId) return null;
  const own = str(account.username).replace(/^@/, '').toLowerCase();
  const eventId = str(root.id) || null;

  if (root.event === 'comment.received') {
    const c = obj(root.comment);
    const author = obj(c.author);
    const id = str(author.id);
    const username = str(author.username).replace(/^@/, '');
    if ((str(c.platform) || str(account.platform)) !== 'instagram' || !id || !str(c.id)) return null;
    // Comentário de transmissão ao vivo não começa fluxo.
    if (c.isLive === true || (own && username.toLowerCase() === own)) return null;
    return {
      eventId: `comment:${str(c.id)}`,
      kind: 'comment',
      accountId,
      conversationId: id,
      platform: 'instagram',
      username: username || null,
      name: str(author.name) || null,
      phone: null,
      text: str(c.text),
      payload: null,
      at: str(c.createdAt) || str(root.timestamp) || now(),
      commentId: str(c.id),
      // Publicação feita fora da Zernio não tem código dela: vale o da plataforma.
      postId: str(c.postId) || str(c.platformPostId),
    };
  }

  if (root.event !== 'message.received') return null;
  const m = obj(root.message);
  const sender = obj(m.sender);
  const conversation = obj(root.conversation);
  const platform = (str(m.platform) || str(account.platform)) as FlowPlatform;
  if (platform !== 'instagram' && platform !== 'whatsapp') return null;
  const direction = str(m.direction);
  if (direction && direction !== 'incoming' && direction !== 'inbound') return null;
  const username = str(sender.username).replace(/^@/, '');
  if (own && username.toLowerCase() === own) return null;
  // No CRM a conversa do Instagram é o código da pessoa; no WhatsApp é o código da conversa.
  const conversationId = platform === 'instagram' ? str(sender.id) : str(m.conversationId) || str(conversation.id);
  if (!conversationId) return null;
  const digits = (str(sender.phoneNumber) || str(sender.id)).replace(/\D/g, '');
  const meta = obj(root.metadata);
  return {
    eventId: eventId ?? (str(m.id) ? `message:${str(m.id)}` : null),
    kind: 'message',
    accountId,
    conversationId,
    platform,
    username: platform === 'instagram' ? username || null : null,
    name: str(sender.name) || str(conversation.participantName) || null,
    phone: platform === 'whatsapp' && digits.length >= 8 ? `+${digits}` : null,
    text: str(m.text),
    payload: str(meta.quickReplyPayload) || str(meta.postbackPayload) || str(meta.callbackData) || null,
    at: str(m.sentAt) || str(root.timestamp) || now(),
  };
}
