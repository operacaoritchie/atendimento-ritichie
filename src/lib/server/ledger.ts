import type { SupabaseClient } from '@supabase/supabase-js';
import type { LedgerKind, LedgerRow } from '@/lib/usage';

/**
 * Registra no livro-caixa uma mensagem que o CRM acabou de enviar com sucesso e, se for a
 * primeira resposta ao lead, marca `first_reply_at` para o relógio da janela grátis andar já.
 * Nunca lança: falha aqui não pode derrubar um envio que já saiu.
 */
export async function recordSent(
  supabase: SupabaseClient,
  msg: {
    messageId: string;
    accountId: string | null;
    conversationId: string;
    kind: LedgerKind;
    template?: string | null;
  },
): Promise<void> {
  const at = new Date().toISOString();
  try {
    const row: LedgerRow = {
      message_id: msg.messageId,
      account_id: msg.accountId,
      conversation_id: msg.conversationId,
      direction: 'outgoing',
      kind: msg.kind,
      occurred_at: at,
      source: 'crm',
      sent_via: 'api',
      template: msg.template ?? null,
    };
    await supabase.from('message_ledger').upsert(row, { onConflict: 'message_id', ignoreDuplicates: true });

    let q = supabase
      .from('leads')
      .update({ first_reply_at: at })
      .eq('conversation_id', msg.conversationId)
      .is('first_reply_at', null)
      .not('first_inbound_at', 'is', null);
    if (msg.accountId) q = q.eq('account_id', msg.accountId);
    await q;
  } catch {
    // O contador se corrige na próxima sincronização.
  }
}
