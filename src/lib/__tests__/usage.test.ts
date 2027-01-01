import { describe, expect, it } from 'vitest';
import {
  friendlyUsageError,
  kindOfSendBody,
  ledgerRowsFromMessages,
  templateOfSendBody,
  overage,
  perLeadAverage,
  projectMonth,
  totalSent,
  usageLevel,
  usagePct,
  type UsageMonth,
  type UsageSettings,
} from '../usage';

const settings: UsageSettings = {
  has_card: false,
  monthly_allowance: 10_000,
  warn_pct: 75,
  critical_pct: 90,
  overage_usd_per_message: 0.0001,
};

const month = (over: Partial<UsageMonth> = {}): UsageMonth => ({
  month: '2026-12-01',
  sent: 0,
  received: 0,
  leads_messaged: 0,
  adjust: 0,
  adjust_note: null,
  by_day: [],
  recording_since: null,
  synced_at: null,
  settings,
  ...over,
});

describe('usage level and totals', () => {
  it('adds the manual adjustment and never goes below zero', () => {
    expect(totalSent(month({ sent: 100, adjust: 50 }))).toBe(150);
    expect(totalSent(month({ sent: 10, adjust: -50 }))).toBe(0);
  });

  it('warns at 75%, turns critical at 90% and is over at the limit', () => {
    expect(usageLevel(7_499, settings)).toBe('ok');
    expect(usageLevel(7_500, settings)).toBe('warn');
    expect(usageLevel(8_999, settings)).toBe('warn');
    expect(usageLevel(9_000, settings)).toBe('critical');
    expect(usageLevel(9_999, settings)).toBe('critical');
    expect(usageLevel(10_000, settings)).toBe('over');
    expect(usagePct(2_500, 10_000)).toBe(25);
  });

  it('prices only what is above the allowance', () => {
    expect(overage(9_000, settings)).toEqual({ messages: 0, usd: 0 });
    const over = overage(40_000, settings);
    expect(over.messages).toBe(30_000);
    expect(over.usd).toBeCloseTo(3, 6);
  });

  it('averages sent messages per lead', () => {
    expect(perLeadAverage(month())).toBeNull();
    expect(perLeadAverage(month({ sent: 400, leads_messaged: 10 }))).toBe(40);
  });
});

describe('projectMonth', () => {
  it('projects from the daily average since the month started', () => {
    const u = month({ sent: 1_000 });
    // 10 dias decorridos de 31: 100 por dia, faltam 21 dias.
    expect(projectMonth(u, new Date('2026-12-11T00:00:00Z'))).toBe(1_000 + 100 * 21);
  });

  it('uses the day the recording began when it started mid-month', () => {
    const u = month({ sent: 200, recording_since: '2026-12-19T00:00:00Z' });
    // 2 dias de registro, 100 por dia, faltam 11 dias.
    expect(projectMonth(u, new Date('2026-12-21T00:00:00Z'))).toBe(200 + 100 * 11);
  });

  it('does not blow up in the first hours of data', () => {
    const u = month({ sent: 30, recording_since: '2026-12-20T10:00:00Z' });
    const p = projectMonth(u, new Date('2026-12-20T10:30:00Z'));
    expect(p).toBeLessThan(30 + 30 * 12);
  });

  it('returns the total once the month is over', () => {
    expect(projectMonth(month({ sent: 500, adjust: 20 }), new Date('2027-01-05T00:00:00Z'))).toBe(520);
  });
});

describe('kindOfSendBody', () => {
  it('classifies what the CRM sends', () => {
    expect(kindOfSendBody({ accountId: 'a', message: 'oi' })).toBe('text');
    expect(kindOfSendBody({ template: { elements: [] } })).toBe('template');
    expect(kindOfSendBody({ interactive: { type: 'list' } })).toBe('interactive');
    expect(kindOfSendBody({ buttons: [{}] })).toBe('interactive');
    expect(kindOfSendBody({ attachmentUrl: 'https://x/y.png' })).toBe('media');
    expect(kindOfSendBody({ location: {} })).toBe('other');
    expect(kindOfSendBody(null)).toBe('text');
  });
});

describe('templateOfSendBody', () => {
  it('reads the template name the CRM is sending', () => {
    expect(templateOfSendBody({ template: { type: 'generic', elements: [{ name: 'modelo_exemplo', language: 'pt_BR' }] } })).toBe('modelo_exemplo');
    expect(templateOfSendBody({ template: { elements: [] } })).toBeNull();
    expect(templateOfSendBody({ message: 'oi' })).toBeNull();
    expect(templateOfSendBody(null)).toBeNull();
  });
});

describe('ledgerRowsFromMessages', () => {
  const since = new Date('2026-12-01T00:00:00Z');
  const base = { accountId: 'acc', direction: 'outgoing', createdAt: '2026-12-10T10:00:00Z' };

  it('keeps both directions and drops failed sends, old messages and messages without id', () => {
    const rows = ledgerRowsFromMessages(
      [
        { ...base, id: 'w1' },
        { ...base, id: 'w2', direction: 'incoming' },
        { ...base, id: 'w3', deliveryStatus: 'failed' },
        { ...base, id: 'w4', createdAt: '2026-11-30T23:59:00Z' },
        { ...base, id: '' },
        { ...base, id: 'w6', direction: 'system' },
      ],
      'conv1',
      since,
    );
    expect(rows.map((r) => r.message_id)).toEqual(['w1', 'w2']);
    expect(rows[0]).toMatchObject({ conversation_id: 'conv1', direction: 'outgoing', source: 'sync' });
  });

  it('marks media and keeps how an outgoing message was sent', () => {
    const [row] = ledgerRowsFromMessages(
      [{ ...base, id: 'w1', attachments: [{}], sentVia: 'api' }],
      'conv1',
      since,
    );
    expect(row.kind).toBe('media');
    expect(row.sent_via).toBe('api');
  });

  it('a template sent from outside is a broadcast: keeps only its name', () => {
    const rows = ledgerRowsFromMessages(
      [
        { ...base, id: 'w1', sentVia: 'human', metadata: { templateName: ' modelo_exemplo ', body: 'segredo' } },
        { ...base, id: 'w2', sentVia: 'human', metadata: {} },
        { ...base, id: 'w3', direction: 'incoming', metadata: { templateName: 'modelo_exemplo' } },
      ],
      'conv1',
      since,
    );
    expect(rows.map((r) => [r.kind, r.template])).toEqual([['template', 'modelo_exemplo'], ['text', null], ['text', null]]);
    expect(JSON.stringify(rows)).not.toContain('segredo');
  });

  it('never stores the text of the message', () => {
    const [row] = ledgerRowsFromMessages(
      [{ ...base, id: 'w1', message: 'segredo' } as never],
      'conv1',
      since,
    );
    expect(JSON.stringify(row)).not.toContain('segredo');
  });
});

describe('friendlyUsageError', () => {
  it('explains the Zernio limit and payment refusals in Portuguese', () => {
    expect(friendlyUsageError(403, 'message_allowance_exceeded')).toMatch(/limite mensal/);
    expect(friendlyUsageError(402, 'insufficient_balance')).toMatch(/saldo|pagamento/);
    expect(friendlyUsageError(402, 'PAYMENT_REQUIRED')).toMatch(/pagamento/);
    expect(friendlyUsageError(400, '131056')).toBeNull();
    expect(friendlyUsageError(500, undefined)).toBeNull();
  });
});
