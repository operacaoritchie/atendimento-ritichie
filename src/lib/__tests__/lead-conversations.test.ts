import { describe, expect, it } from 'vitest';
import { conversationsOfLead, dealsOfConversation, leadOfConversation } from '@/lib/lead-conversations';

const at = (d: number) => ({ stage_id: 's', created_at: `2026-12-${d}T10:00:00Z` });
const lead = { id: 'l1', person_id: 'p1', ...at(10), account_id: 'IG', conversation_id: '177', platform: 'instagram' };
const form = { id: 'l2', person_id: 'p2', ...at(11), account_id: 'WA', conversation_id: 'form:9', platform: 'whatsapp' };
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
  it('com dois negócios, a conversa mostra o aberto mais novo e, sem aberto, o mais novo', () => {
    const deal = { ...lead, id: 'l3', conversation_id: 'deal:l3', stage_id: 'aberta', created_at: '2026-12-20T10:00:00Z' };
    const both = [...links, { account_id: 'IG', conversation_id: '177', platform: 'instagram', lead_id: 'l3' }];
    expect(dealsOfConversation([lead, deal], both, 'IG', '177')).toHaveLength(2);
    expect(leadOfConversation([lead, deal], both, 'IG', '177', () => true)?.id).toBe('l3');
    expect(leadOfConversation([lead, deal], both, 'IG', '177', (s) => s === 's')?.id).toBe('l1');
    expect(leadOfConversation([lead, deal], both, 'IG', '177', () => false)?.id).toBe('l3');
    expect(conversationsOfLead(deal, both)).toEqual([{ accountId: 'IG', conversationId: '177', platform: 'instagram' }]);
  });
});
