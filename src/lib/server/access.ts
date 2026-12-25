import { canSeeChannel, canSend, seesAllChannels, seesAllLeads } from '@/lib/crm-access';
import type { TeamMember } from '@/lib/crm-types';
import { fetchMessageAccounts } from '@/lib/server/settings';
import { createClient } from '@/lib/supabase/server';

type Db = Awaited<ReturnType<typeof createClient>>;

export interface Access {
  db: Db;
  member: TeamMember;
}

function deny(status: number, error: string): Response {
  return Response.json({ error }, { status });
}

/** Quem está chamando a rota (sessão do Supabase) e a linha dele na equipe. Só pessoas aprovadas passam. */
export async function getAccess(): Promise<Access | Response> {
  const db = await createClient();
  // O id sai do token, conferido aqui mesmo. Com ele, a sessão e a linha da equipe são lidas ao mesmo tempo,
  // e não uma depois da outra. A sessão continua sendo conferida: quem foi desconectado não passa.
  const { data: token } = await db.auth.getClaims();
  const id = token?.claims?.sub;
  if (!id) return deny(401, 'Sessão expirada. Entre de novo.');
  const [{ data: userData }, { data }] = await Promise.all([
    db.auth.getUser(),
    db.from('team_members').select('*').eq('user_id', id).maybeSingle(),
  ]);
  if (userData.user?.id !== id) return deny(401, 'Sessão expirada. Entre de novo.');
  const member = data as TeamMember | null;
  if (!member || !member.approved) return deny(403, 'Seu acesso ainda não foi aprovado.');
  return { db, member };
}

/**
 * Confere o que a pessoa pode fazer com uma conversa. `send` exige a permissão de enviar mensagens;
 * quem só vê os próprios leads só chega nas conversas dos leads em que é o responsável.
 * Devolve uma resposta de erro para ser retornada, ou null quando está liberado.
 */
export async function guardConversation(
  conversationId: string | null,
  need: 'read' | 'send',
  req?: Request,
): Promise<Response | null> {
  const access = await getAccess();
  if (access instanceof Response) return access;
  const { db, member } = access;
  if (need === 'send' && !canSend(member)) {
    return deny(403, 'Você não tem permissão para enviar mensagens.');
  }
  // Quem não vê todos os canais só mexe em conversa de um canal liberado. A conversa não diz o canal,
  // a conta dela diz: sem conta informada, não dá para provar que o canal é liberado.
  if (!seesAllChannels(member)) {
    const accountId = req ? await accountIdOf(req) : null;
    const platform = accountId ? await platformOfAccount(accountId) : null;
    if (!canSeeChannel(member, platform)) return deny(403, 'Você não tem acesso a este canal.');
  }
  if (conversationId && !seesAllLeads(member)) {
    // A regra de leads do banco já esconde os de outros responsáveis.
    const { data } = await db.from('leads').select('id').eq('conversation_id', conversationId).limit(1);
    if (!data?.length) {
      // Pode ser a segunda conversa do lead (Direct + WhatsApp): vale a mesma regra do banco.
      const { data: link } = await db.from('lead_conversations').select('lead_id').eq('conversation_id', conversationId).limit(1);
      if (!link?.length) return deny(403, 'Esta conversa pertence a outro responsável.');
    }
  }
  return null;
}

/** Só enviar (sem conversa específica): nova conversa, ligação, bloqueio. */
export async function guardSend(req?: Request): Promise<Response | null> {
  return guardConversation(null, 'send', req);
}

/** Ids de conversa que a pessoa pode ver, ou null se ela vê todas. */
export async function visibleConversationIds(): Promise<Set<string> | null | Response> {
  const access = await getAccess();
  if (access instanceof Response) return access;
  if (seesAllLeads(access.member)) return null;
  const [own, links] = await Promise.all([
    access.db.from('leads').select('conversation_id').limit(5000),
    access.db.from('lead_conversations').select('conversation_id').limit(5000),
  ]);
  return new Set([...(own.data ?? []), ...(links.data ?? [])].map((r: { conversation_id: string }) => r.conversation_id));
}

/** Conta (accountId) que a chamada informa: na URL, no JSON ou no formulário. */
export async function accountIdOf(req: Request): Promise<string | null> {
  const fromUrl = new URL(req.url).searchParams.get('accountId');
  if (fromUrl) return fromUrl;
  try {
    const type = req.headers.get('content-type') ?? '';
    if (type.includes('application/json')) {
      const body = (await req.clone().json()) as { accountId?: unknown } | null;
      return typeof body?.accountId === 'string' ? body.accountId : null;
    }
    if (type.includes('multipart/form-data')) {
      const value = (await req.clone().formData()).get('accountId');
      return typeof value === 'string' ? value : null;
    }
  } catch {
    // Corpo ilegível: sem conta, sem prova de canal.
  }
  return null;
}

/** Canal de uma conta conectada (WhatsApp ou Instagram), ou nulo se a conta não é do CRM. */
export async function platformOfAccount(accountId: string): Promise<string | null> {
  const result = await fetchMessageAccounts();
  if (result instanceof Response) return null;
  return result.accounts.find((a) => a._id === accountId)?.platform ?? null;
}
