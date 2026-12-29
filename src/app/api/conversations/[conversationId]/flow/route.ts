import { adOfConversation } from '@/lib/flows/inbound';
import type { FlowInbound } from '@/lib/flows/types';
import { guardConversation, platformOfAccount } from '@/lib/server/access';
import { startFlow, type StartResult } from '@/lib/server/flows';
import { sessionlessDb } from '@/lib/server/server-leads';
import { hasApiKey, missingKeyResponse, zernioFetch } from '@/lib/server/zernio';
import { createClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
// O fluxo pode ter pausas entre as mensagens.
export const maxDuration = 120;

type Ctx = { params: Promise<{ conversationId: string }> };
const DAY_MS = 24 * 3_600_000;
const no = (status: number, error: string) => Response.json({ error }, { status });

/** Fluxos no ar que dá para iniciar nesta conversa. */
export async function GET(req: Request, ctx: Ctx) {
  const { conversationId } = await ctx.params;
  const denied = await guardConversation(conversationId, 'send', req);
  if (denied) return denied;
  const accountId = new URL(req.url).searchParams.get('accountId');
  if (!accountId) return no(400, 'Falta a conta da conversa.');
  const db = await createClient();
  const { data, error } = await db.rpc('flow_startable', { p_account: accountId });
  if (error) {
    console.error('fluxo pela conversa: lista', error.message);
    return no(502, 'Não foi possível carregar os fluxos agora.');
  }
  return Response.json({ flows: data ?? [] });
}

interface Msg {
  message?: string;
  direction?: string;
  createdAt?: string;
  isDeleted?: boolean;
}

const REFUSED: Record<Exclude<StartResult['status'], 'started' | 'queued' | 'failed'>, string> = {
  busy: 'O robô está atendendo esta pessoa agora. Tente de novo em instantes.',
  not_live: 'Este fluxo não está mais no ar nesta conta, ou não está liberado para a equipe.',
  opted_out: 'A pessoa pediu para não receber mensagens automáticas.',
  already: 'A pessoa já está em um fluxo, e o robô está esperando a resposta dela.',
};

/** A equipe põe a pessoa no fluxo: o robô assume a conversa a partir daqui. */
export async function POST(req: Request, ctx: Ctx) {
  if (!hasApiKey()) return missingKeyResponse();
  const { conversationId } = await ctx.params;
  const denied = await guardConversation(conversationId, 'send', req);
  if (denied) return denied;
  const token = process.env.PUSH_WEBHOOK_TOKEN;
  const robot = sessionlessDb();
  if (!token || !robot) return no(503, 'Os fluxos não estão configurados.');

  const body = (await req.json().catch(() => null)) as { accountId?: unknown; flowId?: unknown } | null;
  const { accountId, flowId } = body ?? {};
  if (typeof accountId !== 'string' || !accountId || typeof flowId !== 'string' || !flowId) return no(400, 'Escolha o fluxo.');
  const platform = await platformOfAccount(accountId);
  if (platform !== 'instagram' && platform !== 'whatsapp') return no(400, 'Os fluxos funcionam no Instagram e no WhatsApp.');

  const base = `/v1/inbox/conversations/${encodeURIComponent(conversationId)}`;
  const account = `accountId=${encodeURIComponent(accountId)}`;
  const [conversationRes, messagesRes] = await Promise.all([
    zernioFetch(`${base}?${account}`),
    zernioFetch(`${base}/messages?${account}&limit=50&sortOrder=desc`),
  ]);
  if (!conversationRes.ok || !messagesRes.ok) return no(502, 'Não foi possível ler a conversa agora. Nada foi enviado.');
  const conversation = ((await conversationRes.json()) as { data?: Record<string, unknown> }).data ?? {};
  const received = (((await messagesRes.json()) as { messages?: Msg[] }).messages ?? []).filter((m) => m.direction === 'incoming');
  const last = received.reduce((max, m) => Math.max(max, Date.parse(m.createdAt ?? '') || 0), 0);
  if (!last) return no(409, 'A pessoa ainda não escreveu nesta conversa. O fluxo só começa depois da primeira mensagem dela.');
  if (Date.now() - last >= DAY_MS) return no(409, 'Passaram 24 horas desde a última mensagem da pessoa. O robô só pode falar quando ela escrever de novo.');

  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  const digits = (str(conversation.participantUsername) ?? str(conversation.participantId) ?? '').replace(/\D/g, '');
  const event: FlowInbound = {
    eventId: null,
    kind: 'message',
    accountId,
    conversationId,
    platform,
    username: platform === 'instagram' ? str(conversation.participantUsername) : null,
    name: str(conversation.participantName),
    phone: platform === 'whatsapp' && digits.length >= 8 ? `+${digits}` : null,
    // O que a pessoa apagou não é lido.
    text: received.find((m) => !m.isDeleted && m.message?.trim())?.message ?? '',
    payload: null,
    ad: adOfConversation(conversation),
    at: new Date(last).toISOString(),
  };

  // Se a equipe tinha respondido, o robô estava pausado: iniciar o fluxo devolve a conversa a ele.
  const db = await createClient();
  const { error } = await db.rpc('flow_robot_resume', { p_account: accountId, p_conversation: conversationId });
  if (error) return no(502, 'Não foi possível devolver a conversa ao robô. Nada foi enviado.');

  try {
    const r = await startFlow(robot, token, event, flowId);
    if (r.status === 'started' || r.status === 'queued') return Response.json({ status: r.status });
    if (r.status === 'failed') return no(502, `O fluxo começou, mas uma mensagem não saiu. ${r.detail}`);
    return no(409, REFUSED[r.status]);
  } catch (err) {
    console.error('fluxo pela conversa', err instanceof Error ? err.message : err);
    return no(500, 'Algo falhou ao iniciar o fluxo. Confira a conversa antes de tentar de novo.');
  }
}
