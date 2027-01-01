import { accountIdOf, guardConversation } from '@/lib/server/access';
import { humanReplied } from '@/lib/server/flows';
import { recordSent } from '@/lib/server/ledger';
import {
  forwardMultipart,
  hasApiKey,
  jsonWithUpstreamHeaders,
  missingKeyResponse,
  proxy,
  zernioFetch,
} from '@/lib/server/zernio';
import { createClient } from '@/lib/supabase/server';
import { friendlyUsageError, kindOfSendBody, templateOfSendBody, type LedgerKind } from '@/lib/usage';

type Ctx = { params: Promise<{ conversationId: string }> };

export async function GET(req: Request, ctx: Ctx) {
  if (!hasApiKey()) return missingKeyResponse();
  const { conversationId } = await ctx.params;
  const denied = await guardConversation(conversationId, 'read', req);
  if (denied) return denied;
  return proxy({
    req,
    path: `/v1/inbox/conversations/${encodeURIComponent(conversationId)}/messages`,
    query: ['accountId', 'limit', 'cursor', 'sortOrder'],
  });
}

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function POST(req: Request, ctx: Ctx) {
  if (!hasApiKey()) return missingKeyResponse();
  const { conversationId } = await ctx.params;
  const denied = await guardConversation(conversationId, 'send', req);
  if (denied) return denied;
  const path = `/v1/inbox/conversations/${encodeURIComponent(conversationId)}/messages`;

  let upstream: Response;
  let kind: LedgerKind = 'text';
  let template: string | null = null;
  let accountId: string | null = null;

  const contentType = req.headers.get('content-type') ?? '';
  if (contentType.includes('multipart/form-data')) {
    // Foto, arquivo e áudio também param o robô. A conta é lida antes: o corpo vai direto para a Zernio.
    accountId = await accountIdOf(req);
    upstream = await forwardMultipart({ req, path });
    kind = 'media';
  } else {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return Response.json(
        { error: 'Corpo JSON inválido', code: 'invalid_field_value' },
        { status: 400 },
      );
    }
    kind = kindOfSendBody(body);
    template = templateOfSendBody(body);
    const id = (body as { accountId?: unknown } | null)?.accountId;
    accountId = typeof id === 'string' ? id : null;
    upstream = await zernioFetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  const text = await upstream.text();
  const json = parseJson(text);

  if (!upstream.ok) {
    const friendly = friendlyUsageError(upstream.status, typeof json?.code === 'string' ? json.code : undefined);
    if (json) return jsonWithUpstreamHeaders(friendly ? { ...json, error: friendly } : json, upstream);
    return new Response(text, {
      status: upstream.status,
      headers: { 'content-type': upstream.headers.get('content-type') ?? 'text/plain' },
    });
  }

  const db = await createClient();
  await humanReplied(db, accountId ?? new URL(req.url).searchParams.get('accountId'), conversationId);

  // Enviado: entra no livro-caixa (só metadados) para o contador de consumo.
  const data = json?.data as { messageId?: unknown } | undefined;
  if (typeof data?.messageId === 'string' && data.messageId) {
    await recordSent(db, {
      messageId: data.messageId,
      accountId,
      conversationId,
      kind,
      template,
    });
  }

  if (json) return jsonWithUpstreamHeaders(json, upstream);
  return new Response(text, {
    status: upstream.status,
    headers: { 'content-type': upstream.headers.get('content-type') ?? 'application/json' },
  });
}
