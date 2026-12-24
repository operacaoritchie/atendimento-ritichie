import { FLOW_SIGNATURE_HEADER, FLOW_TIMESTAMP_HEADER, readFlowItem, verifyFlowSignature } from '@/lib/flow-leads';
import { sessionlessDb } from '@/lib/server/server-leads';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Quem passou pelo bloco "Lead no Zerncrm" de um fluxo do Zernflow. Sem sessão: a prova é a assinatura.
 * O banco decide se cria o card, junta a um que já existe ou deixa aguardando o destino do fluxo.
 * Qualquer resposta diferente de 200 faz o Zernflow tentar de novo.
 */
export async function POST(req: Request) {
  const secret = process.env.ZERNFLOW_WEBHOOK_SECRET;
  const token = process.env.PUSH_WEBHOOK_TOKEN;
  const db = sessionlessDb();
  if (!secret || !token || !db) return Response.json({ error: 'Webhook não configurado.' }, { status: 503 });

  const raw = await req.text();
  const signed = verifyFlowSignature(
    raw,
    req.headers.get(FLOW_TIMESTAMP_HEADER),
    req.headers.get(FLOW_SIGNATURE_HEADER),
    secret,
    Date.now(),
  );
  if (!signed) return Response.json({ error: 'Assinatura inválida.' }, { status: 401 });

  let body: unknown = null;
  try {
    body = JSON.parse(raw);
  } catch {
    // Cai no 400 abaixo.
  }
  const item = readFlowItem(body);
  if (!item) return Response.json({ error: 'Corpo inválido.' }, { status: 400 });

  const { data, error } = await db.rpc('flow_lead_receive', { p_token: token, p_item: item });
  if (error) {
    // No WhatsApp o card nasce por outro aviso, que pode ainda estar a caminho.
    if (error.code === 'P0002') return Response.json({ error: 'O card ainda não existe.' }, { status: 503 });
    console.error('zernflow: aviso não gravado', error.code, error.message);
    return Response.json({ error: 'Não foi possível gravar.' }, { status: 500 });
  }
  return Response.json({ ok: true, result: data });
}
