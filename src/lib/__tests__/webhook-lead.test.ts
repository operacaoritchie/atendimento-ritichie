import { describe, expect, it } from 'vitest';
import { leadFromWebhook } from '@/lib/webhook-lead';

const event = (over: Record<string, unknown> = {}) => ({
  event: 'message.received',
  message: {
    conversationId: 'conv1',
    platform: 'whatsapp',
    direction: 'incoming',
    text: 'Olá! Como funciona?',
    sentAt: '2026-12-22T17:44:11.000Z',
    sender: { id: '5531900000000', name: 'Ana', phoneNumber: '+5531900000000' },
  },
  conversation: { id: 'conv1', status: 'active', participantName: 'Ana', participantUsername: '+5531900000000' },
  account: { id: 'acc1', platform: 'whatsapp' },
  timestamp: '2026-12-22T17:44:12.000Z',
  ...over,
});

const adMeta = {
  referral: { source_url: 'https://ig/p/1', source_id: '1202', source_type: 'ad', ctwa_clid: 'abc' },
  ad: { adId: '1202', name: 'Anúncio 1', campaignName: 'Campanha', adSetName: 'Conjunto' },
};

describe('leadFromWebhook', () => {
  it('mensagem de anúncio: origem com os campos que a automação reconhece e a hora do clique', () => {
    expect(leadFromWebhook(event({ metadata: adMeta }))).toMatchObject({
      account_id: 'acc1',
      conversation_id: 'conv1',
      phone: '+5531900000000',
      name: 'Ana',
      last_message: 'Olá! Como funciona?',
      last_message_at: '2026-12-22T17:44:11.000Z',
      last_direction: 'incoming',
      source: {
        campaignName: 'Campanha',
        adSetName: 'Conjunto',
        adName: 'Anúncio 1',
        adId: '1202',
        sourceUrl: 'https://ig/p/1',
      },
      ctwa_captured_at: '2026-12-22T17:44:11.000Z',
    });
  });

  it('mensagem comum: sem origem e sem clique', () => {
    const lead = leadFromWebhook(event());
    expect(lead?.source).toEqual({});
    expect(lead?.ctwa_captured_at).toBeNull();
  });

  it('anúncio que a Zernio não sincronizou: vale o id do referral', () => {
    const lead = leadFromWebhook(event({ metadata: { referral: adMeta.referral } }));
    expect(lead?.source).toEqual({ adId: '1202', sourceUrl: 'https://ig/p/1' });
  });

  it('mídia sem texto: guarda o rótulo da mídia', () => {
    const e = event();
    const message = { ...e.message, text: undefined, attachments: [{ type: 'audio' }] };
    expect(leadFromWebhook({ ...e, message })?.last_message).toBe('🎤 Áudio');
  });

  it('sem sentAt usa a hora do aviso', () => {
    const e = event();
    expect(leadFromWebhook({ ...e, message: { ...e.message, sentAt: undefined } })?.last_message_at).toBe(
      '2026-12-22T17:44:12.000Z',
    );
  });

  it.each([
    ['Instagram', { message: { ...event().message, platform: 'instagram' } }],
    ['mensagem enviada', { message: { ...event().message, direction: 'outgoing' } }],
    ['conversa de serviço da Meta', { conversation: { ...event().conversation, participantName: 'WhatsApp Business' } }],
    ['conversa arquivada', { conversation: { ...event().conversation, status: 'archived' } }],
    ['sem conta', { account: { platform: 'whatsapp' } }],
    ['outro evento', { event: 'message.sent' }],
  ])('%s: não vira lead', (_label, over) => {
    expect(leadFromWebhook(event(over))).toBeNull();
  });
});
