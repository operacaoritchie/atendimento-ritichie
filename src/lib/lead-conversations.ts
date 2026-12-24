import { isFormCard } from '@/lib/form-leads';

/** Segunda conversa de um lead: a mesma pessoa no Direct e no WhatsApp, em um card só. */
export interface LeadConversationLink {
  account_id: string;
  conversation_id: string;
  platform: string;
  lead_id: string;
}

export interface LeadConversation {
  accountId: string;
  conversationId: string;
  platform: string;
}

type LeadRef = { id: string; account_id: string; conversation_id: string; platform: string };

/** Conversas que dá para abrir a partir do card (o card só de formulário não tem a principal). */
export function conversationsOfLead(lead: LeadRef, links: LeadConversationLink[]): LeadConversation[] {
  const own = isFormCard(lead.conversation_id) ? [] : [lead];
  return [...own, ...links.filter((l) => l.lead_id === lead.id)].map((c) => ({
    accountId: c.account_id,
    conversationId: c.conversation_id,
    platform: c.platform,
  }));
}

export function leadOfConversation<T extends LeadRef>(
  leads: T[],
  links: LeadConversationLink[],
  accountId: string,
  conversationId: string,
): T | null {
  const own = leads.find((l) => l.account_id === accountId && l.conversation_id === conversationId);
  if (own) return own;
  const link = links.find((l) => l.account_id === accountId && l.conversation_id === conversationId);
  return link ? (leads.find((l) => l.id === link.lead_id) ?? null) : null;
}
