import type { SupabaseClient } from '@supabase/supabase-js';
import { after, NextResponse } from 'next/server';
import { inboundFromWebhook } from '@/lib/flows/inbound';
import { buildPushPayload, verifyZernioSignature, type PushPayload } from '@/lib/push';
import { handleInbound, runDue } from '@/lib/server/flows';
import { pushConfigured, sendPush, type PushTarget } from '@/lib/server/push';
import { saveLeads, sessionlessDb } from '@/lib/server/server-leads';
import { leadFromWebhook } from '@/lib/webhook-lead';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
// Os fluxos rodam depois da resposta: a Zernio desiste de esperar em 5 segundos.
export const maxDuration = 60;

/**
 * Receptor dos avisos da Zernio. Sem sessão de usuário: a prova de que veio da Zernio é a assinatura
 * do corpo (X-Zernio-Signature). Mensagem recebida de WhatsApp:
 *  - cria o lead (ou atualiza a última mensagem) na hora, com ou sem alguém com o CRM aberto;
 *  - passa pelos fluxos (menu Flows), que também ouvem o Direct e os comentários do Instagram;
 *  - vira notificação para os aparelhos cadastrados; os que o serviço de push disser que morreram são apagados.
 */
export async function POST(req: Request) {
  const secret = process.env.ZERNIO_WEBHOOK_SECRET;
  const token = process.env.PUSH_WEBHOOK_TOKEN;
  const db = sessionlessDb();
  if (!secret || !token || !db) {
    return NextResponse.json({ error: 'Webhook não configurado.' }, { status: 503 });
  }

  const raw = await req.text();
  if (!verifyZernioSignature(raw, req.headers.get('x-zernio-signature'), secret)) {
    return NextResponse.json({ error: 'Assinatura inválida.' }, { status: 401 });
  }

  let event: unknown;
  try {
    event = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: 'Corpo inválido.' }, { status: 400 });
  }

  const inbound = inboundFromWebhook(event);
  const payload = buildPushPayload(event);
  // O lead do WhatsApp nasce antes: o bloco "Lead no Zerncrm" precisa encontrar o card.
  const flows = () => {
    if (!inbound) return;
    after(async () => {
      try {
        await handleInbound(db, token, inbound);
        await runDue(db, token, 5);
      } catch (err) {
        console.error('webhook: fluxo', err instanceof Error ? err.message : err);
      }
    });
  };
  if (!payload) {
    flows();
    return NextResponse.json({ ok: true, ignored: !inbound });
  }

  // Uma coisa não derruba a outra: o lead é gravado mesmo se o push falhar, e o contrário.
  const [lead, push] = await Promise.all([saveLead(db, token, event), notify(db, token, payload)]);
  flows();
  if (!push) return NextResponse.json({ error: 'Não foi possível ler os aparelhos.', lead }, { status: 500 });
  return NextResponse.json({ ok: true, lead, ...push });
}

/** Falhou? A sincronização das conversas cria o lead depois; aqui só fica registrado no log. */
async function saveLead(db: SupabaseClient, token: string, event: unknown): Promise<string> {
  const lead = leadFromWebhook(event);
  if (!lead) return 'ignored';
  try {
    return (await saveLeads(db, token, [lead])).get(lead.conversation_id) ?? 'skipped';
  } catch (err) {
    console.error('webhook: lead não gravado', err instanceof Error ? err.message : err);
    return 'error';
  }
}

async function notify(
  db: SupabaseClient,
  token: string,
  payload: PushPayload,
): Promise<{ sent: number; removed: number; failed: number } | null> {
  const none = { sent: 0, removed: 0, failed: 0 };
  if (!pushConfigured()) return none;
  // Mensagem recebida é atividade nova: quem foi excluído e escreveu de novo volta ao CRM, então avisa.
  const { data, error } = await db.rpc('push_webhook_targets', { p_token: token });
  if (error) return null;
  const targets = (data ?? []) as PushTarget[];
  if (!targets.length) return none;
  const result = await sendPush(targets, payload);
  if (result.gone.length) {
    await db.rpc('push_webhook_prune', { p_token: token, p_endpoints: result.gone });
  }
  return { sent: result.sent, removed: result.gone.length, failed: result.failed };
}
