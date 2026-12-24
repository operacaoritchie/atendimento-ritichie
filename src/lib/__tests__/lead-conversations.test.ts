import { describe, expect, it } from 'vitest';
import { conversationsOfLead, leadOfConversation } from '@/lib/lead-conversations';

const lead = { id: 'l1', account_id: 'IG', conversation_id: '177', platform: 'instagram' };
const form = { id: 'l2', account_id: 'WA', conversation_id: 'form:9', platform: 'whatsapp' };
const links = [
  { account_id: 'WA', conversation_id: 'w1', platform: 'whatsapp', lead_id: 'l1' },
  { account_id: 'IG', conversation_id: '188', platform: 'instagram', lead_id: 'l2' },
];

describe('lead com duas conversas', () => {
  it('lista a principal e a segunda', () => {
    expect(conversationsOfLead(lead, links)).toEqual([
      { accountId: 'IG', conversationId: '177', platform: 'instagram' },
      { accountId: 'WA', conversationId: 'w1', platform: 'whatsapp' },
    ]);
  });
  it('card só de formulário mostra só a conversa de verdade', () => {
    expect(conversationsOfLead(form, links)).toEqual([{ accountId: 'IG', conversationId: '188', platform: 'instagram' }]);
    expect(conversationsOfLead(form, [])).toEqual([]);
  });
  it('acha o lead por qualquer uma das duas', () => {
    expect(leadOfConversation([form, lead], links, 'IG', '177')?.id).toBe('l1');
    expect(leadOfConversation([form, lead], links, 'WA', 'w1')?.id).toBe('l1');
    expect(leadOfConversation([form, lead], links, 'IG', 'w1')).toBeNull();
  });
});
