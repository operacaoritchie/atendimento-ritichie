import { guardSend } from '@/lib/server/access';
import { hasApiKey, missingKeyResponse, proxy } from '@/lib/server/zernio';

type Ctx = { params: Promise<{ callId: string }> };

/** Desliga na operadora. É o que para de tocar no celular do contato quando ele ainda não atendeu. */
export async function POST(req: Request, ctx: Ctx) {
  if (!hasApiKey()) return missingKeyResponse();
  const denied = await guardSend(req);
  if (denied) return denied;
  const { callId } = await ctx.params;
  return proxy({ req, path: `/v1/voice/calls/${encodeURIComponent(callId)}/end`, method: 'POST' });
}
