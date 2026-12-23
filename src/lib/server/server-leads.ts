import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { supabaseEnv } from '@/lib/supabase/env';
import type { ServerLead } from '@/lib/webhook-lead';

export type SaveLeadResult = 'updated' | 'unchanged' | 'missing' | 'merged' | 'created' | 'skipped';

/** Cliente sem sessão: as funções que ele chama conferem o segredo no banco. */
export function sessionlessDb(): SupabaseClient | null {
  const env = supabaseEnv();
  if (!env) return null;
  return createClient(env.url, env.key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/**
 * Cria ou atualiza leads pelo servidor, sem depender de quem está com a tela aberta.
 * `touchOnly` só atualiza os que já existem e diz quais faltam. Lança se o banco recusar.
 */
export async function saveLeads(
  db: SupabaseClient,
  token: string,
  leads: ServerLead[],
  opts?: { touchOnly?: boolean },
): Promise<Map<string, SaveLeadResult>> {
  if (leads.length === 0) return new Map();
  const { data, error } = await db.rpc('server_save_leads', {
    p_token: token,
    p_leads: leads,
    p_touch_only: opts?.touchOnly ?? false,
  });
  if (error) throw new Error(error.message);
  return new Map(
    ((data ?? []) as { conversation_id: string; result: SaveLeadResult }[]).map((r) => [r.conversation_id, r.result]),
  );
}
