import { currentDeal, hasConversation } from '@/lib/person';

/** Outra conversa da pessoa de um negócio: o Direct e o WhatsApp, ou a que está no outro negócio dela. */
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

type LeadRef = { id: string; person_id: string; stage_id: string; created_at: string; account_id: string; conversation_id: string; platform: string };

/** Conversas que dá para abrir a partir do card (o de formulário e o segundo negócio não têm a principal). */
export function conversationsOfLead(
  lead: Pick<LeadRef, 'id' | 'account_id' | 'conversation_id' | 'platform'>,
  links: LeadConversationLink[],
): LeadConversation[] {
  const own = hasConversation(lead.conversation_id) ? [lead] : [];
  return [...own, ...links.filter((l) => l.lead_id === lead.id)].map((c) => ({
    accountId: c.account_id,
    conversationId: c.conversation_id,
    platform: c.platform,
  }));
}

/** Os negócios da pessoa desta conversa. */
export function dealsOfConversation<T extends LeadRef>(
  leads: T[],
  links: LeadConversationLink[],
  accountId: string,
  conversationId: string,
): T[] {
  const ids = new Set(
    links.filter((l) => l.account_id === accountId && l.conversation_id === conversationId).map((l) => l.lead_id),
  );
  return leads.filter((l) => ids.has(l.id) || (l.account_id === accountId && l.conversation_id === conversationId));
}

/** O negócio que a tela da conversa mostra. */
export function leadOfConversation<T extends LeadRef>(
  leads: T[],
  links: LeadConversationLink[],
  accountId: string,
  conversationId: string,
  isOpen: (stageId: string) => boolean = () => true,
): T | null {
  return currentDeal(dealsOfConversation(leads, links, accountId, conversationId), isOpen, conversationId);
}
