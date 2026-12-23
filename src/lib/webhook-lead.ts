import { parseLeadForm } from '@/lib/lead-form';
import { buildPushPayload } from '@/lib/push';

/** Conversa de serviço da própria Meta: não é cliente. */
export const SYSTEM_PARTICIPANTS: ReadonlySet<string> = new Set(['WhatsApp Business']);

/** Lead como a função `server_save_leads` do banco recebe. */
export interface ServerLead {
  account_id: string;
  conversation_id: string;
  phone: string | null;
  name: string | null;
  last_message: string | null;
  last_message_at: string;
  last_direction?: 'incoming' | 'outgoing';
  picture_url?: string | null;
  source?: Record<string, unknown>;
  form_answers?: Record<string, string>;
  ctwa_captured_at?: string | null;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

function iso(v: unknown): string | null {
  const t = Date.parse(str(v));
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/**
 * Lead a partir do aviso `message.received` da Zernio (só mensagem recebida de WhatsApp; o resto é null).
 * O anúncio vem no próprio aviso (`metadata.ad` e `metadata.referral`), com os mesmos campos de origem que a
 * sincronização das conversas grava: é por eles que a automação reconhece "WhatsApp de anúncio".
 */
export function leadFromWebhook(event: unknown): ServerLead | null {
  const push = buildPushPayload(event);
  if (!push) return null;
  const root = obj(event);
  const message = obj(root.message);
  const conversation = obj(root.conversation);
  const account = obj(root.account);
  const sender = obj(message.sender);
  // Sem o canal escrito não dá para afirmar que é WhatsApp: notificação pode sair, lead não.
  if ((str(message.platform) || str(account.platform)) !== 'whatsapp') return null;

  const accountId = str(account.id) || str(account._id);
  const conversationId = str(message.conversationId) || str(conversation.id);
  const at = iso(message.sentAt) ?? iso(root.timestamp);
  if (!accountId || !conversationId || !at) return null;
  if (str(conversation.status) === 'archived') return null;

  const name = str(conversation.participantName).trim() || str(sender.name).trim();
  if (SYSTEM_PARTICIPANTS.has(name)) return null;
  const digits = (str(conversation.participantUsername) || str(sender.phoneNumber) || str(sender.id)).replace(/\D/g, '');

  const meta = obj(root.metadata);
  const ad = obj(meta.ad);
  const referral = obj(meta.referral);
  const source = Object.fromEntries(
    Object.entries({
      campaignName: str(ad.campaignName),
      adSetName: str(ad.adSetName),
      adName: str(ad.name),
      adId: str(ad.adId) || str(referral.source_id),
      sourceUrl: str(referral.source_url),
    }).filter(([, v]) => v !== ''),
  );
  const text = str(message.text);

  return {
    account_id: accountId,
    conversation_id: conversationId,
    phone: digits.length >= 8 ? `+${digits}` : null,
    name: name || null,
    last_message: (text.trim() ? text : push.body).slice(0, 500),
    last_message_at: at,
    last_direction: 'incoming',
    picture_url: str(conversation.participantPicture) || null,
    source,
    form_answers: parseLeadForm(text) ?? {},
    ctwa_captured_at: str(referral.ctwa_clid) ? at : null,
  };
}
