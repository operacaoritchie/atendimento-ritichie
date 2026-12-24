import { createHmac, timingSafeEqual } from 'node:crypto';
import { normalizePhone } from '@/lib/form-leads';

/** Avisos entre o Zernflow e o CRM: assinatura das chamadas e leitura do que chega (regras puras). */

export const FLOW_TIMESTAMP_HEADER = 'x-zernflow-timestamp';
export const FLOW_SIGNATURE_HEADER = 'x-zernflow-signature';
const MAX_AGE_MS = 5 * 60_000;

/** HMAC-SHA256 de `horário.corpo`: o horário entra na conta para um aviso antigo não poder ser reenviado. */
export function signFlowRequest(secret: string, timestamp: string, body: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`, 'utf8').digest('hex');
}

export function verifyFlowSignature(
  body: string,
  timestamp: string | null | undefined,
  signature: string | null | undefined,
  secret: string,
  now: number,
): boolean {
  if (!secret || !timestamp || !signature || !/^\d{13}$/.test(timestamp) || !/^[0-9a-f]{64}$/.test(signature)) return false;
  if (Math.abs(now - Number(timestamp)) > MAX_AGE_MS) return false;
  return timingSafeEqual(Buffer.from(signFlowRequest(secret, timestamp, body), 'hex'), Buffer.from(signature, 'hex'));
}

/** Uma pessoa que passou pelo bloco, como as funções `flow_lead_*` do banco recebem. */
export interface FlowItem {
  delivery_id: string;
  flow_id: string;
  flow_name: string;
  contact_id: string;
  account_id: string;
  platform: 'instagram' | 'whatsapp';
  person_id: string;
  username: string | null;
  name: string | null;
  /** Nulo quando o que a pessoa escreveu não é um telefone: o banco registra como inválido. */
  phone: string | null;
  captured_at: string | null;
}

function text(v: unknown, max = 200): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

/** Nulo quando não dá para saber de que fluxo é ou quando o canal não é do CRM. */
export function readFlowItem(raw: unknown): FlowItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const platform = text(r.platform);
  const deliveryId = text(r.deliveryId);
  const flowId = text(r.flowId, 100);
  if (!deliveryId || !flowId || (platform !== 'instagram' && platform !== 'whatsapp')) return null;
  const at = Date.parse(text(r.capturedAt));
  return {
    delivery_id: deliveryId,
    flow_id: flowId,
    flow_name: text(r.flowName),
    contact_id: text(r.contactId),
    account_id: text(r.accountId),
    platform,
    person_id: text(r.personId),
    username: text(r.username).replace(/^@/, '') || null,
    name: text(r.name) || null,
    phone: normalizePhone(r.phone),
    captured_at: Number.isNaN(at) ? null : new Date(at).toISOString(),
  };
}
