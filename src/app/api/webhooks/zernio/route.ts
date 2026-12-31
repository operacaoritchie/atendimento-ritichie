import type { SupabaseClient } from '@supabase/supabase-js';
import { after, NextResponse } from 'next/server';
import { inboundFromWebhook } from '@/lib/flows/inbound';
import { buildPushPayload, verifyZernioSignature } from '@/lib/push';
import { handleInbound, linkBridge, runDue } from '@/lib/server/flows';
import { pushToTeam } from '@/lib/server/push-team';
import { saveLeads, sessionlessDb } from '@/lib/server/server-leads';
import { leadFromWebhook } from '@/lib/webhook-lead';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
// Os fluxos rodam depois da resposta: a Zernio desiste de esperar em 5 segundos.
// Quem escreve enquanto o robô responde espera a vez (até 90 segundos) e só então é atendido.
export const maxDuration = 300;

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
        const did = await handleInbound(db, token, inbound);
        // Com a Zernio cheia, quem espera sai pelo relógio: tentar daqui só gastaria o limite.
        if (did !== 'queued') await runDue(db, token);
      } catch (err) {
        console.error('webhook: fluxo', err instanceof Error ? err.message : err);
      }
    });
  };
  if (!payload) {
    flows();
    return NextResponse.json({ ok: true, ignored: !inbound });
  }

  // Veio do Instagram pelo botão do fluxo: a conversa entra no card que já existe, em vez de nascer outro.
  if (inbound) await linkBridge(db, token, inbound).catch((err) => console.error('webhook: card do Instagram', err));
  // Uma coisa não derruba a outra: o lead é gravado mesmo se o push falhar, e o contrário.
  const [lead, push] = await Promise.all([saveLead(db, token, event), pushToTeam(db, token, payload)]);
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
