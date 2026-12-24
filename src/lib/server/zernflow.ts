import { FLOW_SIGNATURE_HEADER, FLOW_TIMESTAMP_HEADER, signFlowRequest } from '@/lib/flow-leads';

const TIMEOUT_MS = 20_000;

export function zernflowConfigured(): boolean {
  return !!(process.env.ZERNFLOW_URL && process.env.ZERNFLOW_WEBHOOK_SECRET);
}

/** Leitura assinada no Zernflow (`path` com a consulta). Lança se ele não responder certo. */
export async function zernflowGet<T>(path: string): Promise<T> {
  const timestamp = String(Date.now());
  const res = await fetch(`${process.env.ZERNFLOW_URL!.replace(/\/+$/, '')}${path}`, {
    headers: {
      [FLOW_TIMESTAMP_HEADER]: timestamp,
      [FLOW_SIGNATURE_HEADER]: signFlowRequest(process.env.ZERNFLOW_WEBHOOK_SECRET!, timestamp, path),
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Zernflow respondeu ${res.status}`);
  return (await res.json()) as T;
}
