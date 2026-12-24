import { describe, expect, it } from 'vitest';
import { readFlowItem, signFlowRequest, verifyFlowSignature } from '@/lib/flow-leads';

const NOW = Date.parse('2026-12-24T12:00:00Z');
const SECRET = 'segredo-de-teste';
const body = JSON.stringify({ a: 1 });

describe('assinatura entre o Zernflow e o CRM', () => {
  const ts = String(NOW);
  const sig = signFlowRequest(SECRET, ts, body);

  it('aceita o que foi assinado com o mesmo segredo', () => {
    expect(verifyFlowSignature(body, ts, sig, SECRET, NOW + 1000)).toBe(true);
  });
  // O mesmo valor está no teste do Zernflow (lib/crm-lead.test.ts): se um lado mudar a conta, o teste quebra.
  it('usa a mesma conta do Zernflow', () => {
    expect(signFlowRequest('segredo', '1700000000000', '{}')).toBe('da741699d06456ee8d64774914d2ad87f8ca27ff4265de74eddda8555cb016e0');
  });
  it.each([
    ['corpo mexido', () => verifyFlowSignature(`${body} `, ts, sig, SECRET, NOW)],
    ['horário mexido', () => verifyFlowSignature(body, String(NOW + 1), sig, SECRET, NOW)],
    ['outro segredo', () => verifyFlowSignature(body, ts, sig, 'outro', NOW)],
    ['vencida (mais de 5 minutos)', () => verifyFlowSignature(body, ts, sig, SECRET, NOW + 5 * 60_000 + 1)],
    ['do futuro', () => verifyFlowSignature(body, ts, sig, SECRET, NOW - 5 * 60_000 - 1)],
    ['sem assinatura', () => verifyFlowSignature(body, ts, null, SECRET, NOW)],
    ['sem horário', () => verifyFlowSignature(body, null, sig, SECRET, NOW)],
    ['horário que não é número', () => verifyFlowSignature(body, 'ontem', sig, SECRET, NOW)],
    ['segredo vazio', () => verifyFlowSignature(body, ts, signFlowRequest('', ts, body), '', NOW)],
  ])('recusa: %s', (_l, run) => expect(run()).toBe(false));
});

describe('leitura do aviso', () => {
  const raw = {
    deliveryId: 's1:n1', flowId: 'f1', flowName: 'CURSO', contactId: 'c1', accountId: 'acc', platform: 'instagram',
    personId: '177', username: '@ana', name: ' Ana ', phone: '(31) 97777-0002', capturedAt: '2026-12-10T12:00:00Z',
  };

  it('passa os campos para o banco, com o telefone no formato das conversas', () => {
    expect(readFlowItem(raw)).toEqual({
      delivery_id: 's1:n1', flow_id: 'f1', flow_name: 'CURSO', contact_id: 'c1', account_id: 'acc', platform: 'instagram',
      person_id: '177', username: 'ana', name: 'Ana', phone: '+5531977770002', captured_at: '2026-12-10T12:00:00.000Z',
    });
  });
  it.each([['55 31 97777-0002'], ['+5531977770002'], ['3197777-0002']])('%s vira o mesmo número', (phone) => {
    expect(readFlowItem({ ...raw, phone })?.phone).toBe('+5531977770002');
  });
  it('telefone inválido segue vazio: o banco registra como inválido', () => {
    expect(readFlowItem({ ...raw, phone: '123' })?.phone).toBeNull();
    expect(readFlowItem({ ...raw, phone: undefined })?.phone).toBeNull();
  });
  it('sem data válida usa nulo (o banco usa a hora de agora)', () => {
    expect(readFlowItem({ ...raw, capturedAt: 'x' })?.captured_at).toBeNull();
  });
  it('canal desconhecido, sem fluxo ou sem código do aviso: recusa', () => {
    expect(readFlowItem({ ...raw, platform: 'telegram' })).toBeNull();
    expect(readFlowItem({ ...raw, flowId: '' })).toBeNull();
    expect(readFlowItem({ ...raw, deliveryId: undefined })).toBeNull();
    expect(readFlowItem(null)).toBeNull();
    expect(readFlowItem([])).toBeNull();
  });
  it('corta texto longo', () => {
    expect(readFlowItem({ ...raw, name: 'x'.repeat(999) })?.name).toHaveLength(200);
  });
});
