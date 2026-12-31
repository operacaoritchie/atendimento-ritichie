import type { FlowInbound, FlowPlatform, InboundFile } from './types';

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const now = () => new Date().toISOString();
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

const FILES = new Set(['image', 'sticker', 'document', 'file', 'audio']);
/** Foto, figurinha, documento e áudio de uma mensagem. Vídeo e publicação compartilhada ficam de fora. */
export const filesOf = (attachments: unknown): InboundFile[] =>
  (Array.isArray(attachments) ? attachments.map(obj) : []).filter((f) => FILES.has(str(f.type))).map((f) => ({ type: str(f.type), url: str(f.url) }));

const SHARES = new Set(['share', 'story_mention', 'ig_post', 'ig_reel', 'ig_story', 'reel']);

/**
 * O anúncio em que a pessoa tocou. Só a mensagem que abre a conversa traz o `referral`: ele prova o clique.
 * No Instagram o código vem em `ad_id`; no WhatsApp, em `source_id` (que também pode ser de um post comum).
 */
function clickedAd(meta: Record<string, unknown>): FlowInbound['ad'] {
  const referral = obj(meta.referral);
  const id = str(referral.ad_id) || (str(referral.source_type) === 'ad' ? str(referral.source_id) : '');
  if (!id) return undefined;
  const ad = obj(meta.ad);
  const filled = (list: unknown[]) => [...new Set(list.map(str).filter(Boolean))];
  return {
    ids: filled([id, ad.adSetId, ad.campaignId]),
    // Anúncio que a Zernio ainda não leu vem sem `ad`: sobra o título que a Meta manda.
    names: filled([ad.name, ad.adSetName, ad.campaignName, obj(referral.ads_context_data).ad_title]),
  };
}

/** O mesmo anúncio, lido da conversa em vez do aviso: serve para quem já tinha escrito antes. */
export function adOfConversation(conversation: unknown): FlowInbound['ad'] {
  const c = obj(conversation);
  const kept = obj(c.metadata);
  const ad = obj(c.adAttribution);
  return clickedAd({ referral: { ad_id: str(ad.adId) || str(kept.meta_ad_id), ads_context_data: { ad_title: kept.meta_ad_title } }, ad });
}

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
    if (own && username.toLowerCase() === own) return null;
    return {
      eventId: `comment:${str(c.id)}`,
      kind: 'comment',
      ...(c.isLive === true ? { live: true as const } : {}),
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
      postIds: [str(c.postId), str(c.platformPostId), str(obj(c.ad).originalMediaId)].filter(Boolean),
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
  // interactiveId: botão ou item da lista tocado no WhatsApp.
  const payload = str(meta.quickReplyPayload) || str(meta.postbackPayload) || str(meta.interactiveId) || str(meta.callbackData) || null;
  const silent = !str(m.text).trim() && !payload;
  // O Instagram às vezes manda um aviso sem conteúdo nenhum logo depois da resposta: não é a pessoa falando.
  if (silent && meta.noRenderableContent === true) return null;
  const ad = clickedAd(meta);
  const files = Array.isArray(m.attachments) ? m.attachments.map(obj) : [];
  const readable = filesOf(m.attachments);
  const shared = silent && files.length > 0 && files.every((f) => SHARES.has(str(f.type)) || SHARES.has(str(f.originalType)));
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
    payload,
    ...(ad ? { ad } : {}),
    ...(shared ? { shared } : silent && files.length > 0 ? { media: true } : {}),
    ...(readable.length > 0 && !shared ? { files: readable } : {}),
    at: str(m.sentAt) || str(root.timestamp) || now(),
  };
}
