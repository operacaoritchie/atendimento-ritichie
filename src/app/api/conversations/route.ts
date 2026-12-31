import { CRM_PLATFORMS, isCrmPlatform } from '@/lib/capabilities';
import { canSeeChannel, seesAllChannels } from '@/lib/crm-access';
import { accountIdOf, getAccess, guardSend, visibleConversationIds } from '@/lib/server/access';
import { humanReplied } from '@/lib/server/flows';
import { readBlocklist } from '@/lib/server/form-leads';
import { isBlocked } from '@/lib/blocklist';
import { createClient } from '@/lib/supabase/server';
import { fetchMessageAccounts, readSettings } from '@/lib/server/settings';
import {
  forwardQuery,
  hasApiKey,
  jsonWithUpstreamHeaders,
  missingKeyResponse,
  passthrough,
  proxy,
  zernioFetch,
} from '@/lib/server/zernio';

export async function GET(req: Request) {
  if (!hasApiKey()) return missingKeyResponse();

  const qs = forwardQuery(req, ['platform', 'accountId', 'status', 'sortOrder', 'limit', 'cursor']);
  // Este CRM mostra só WhatsApp e Instagram: qualquer outro canal pedido na URL volta vazio.
  // Sem canal pedido, a Zernio devolve todos e o filtro abaixo deixa só os do CRM.
  const params = new URLSearchParams(qs);
  const requested = params.get('platform');
  if (requested && !(CRM_PLATFORMS as string[]).includes(requested)) {
    return Response.json({ data: [], pagination: { hasMore: false } });
  }
  // Cada pessoa só recebe os canais que o admin liberou para ela.
  const access = await getAccess();
  if (access instanceof Response) return access;
  const { member } = access;
  if (requested && !canSeeChannel(member, requested)) {
    return Response.json({ data: [], pagination: { hasMore: false } });
  }
  const upstream = await zernioFetch(`/v1/inbox/conversations?${params.toString()}`);
  if (!upstream.ok) return passthrough(upstream);

  // Quem só vê os próprios leads recebe apenas as conversas desses leads.
  const visible = await visibleConversationIds();
  if (visible instanceof Response) return visible;
  // Telefones excluídos de propósito (lista de bloqueio) não aparecem na lista.
  const blocked = await readBlocklist(await createClient());
  const onlyVisible = <
    T extends { id?: string; platform?: string; participantUsername?: string | null; updatedTime?: string | null },
  >(
    rows: T[],
  ): T[] =>
    rows.filter(
      (c) =>
        isCrmPlatform(c.platform) &&
        canSeeChannel(member, c.platform) &&
        // A lista de bloqueio é de telefones: vale só para o WhatsApp, e só até a pessoa escrever de novo.
        !(c.platform === 'whatsapp' && isBlocked(blocked, c.participantUsername, c.updatedTime)) &&
        (!visible || (typeof c.id === 'string' && visible.has(c.id))),
    );

  // With an explicit accountId the caller already scoped the result; otherwise
  // apply the cookie-selected account set server-side.
  if (new URL(req.url).searchParams.has('accountId')) {
    if (requested && !visible && blocked.size === 0 && seesAllChannels(member)) return passthrough(upstream);
    const scoped = (await upstream.json()) as {
      data?: { id?: string; platform?: string; participantUsername?: string | null; updatedTime?: string | null }[];
    };
    return jsonWithUpstreamHeaders({ ...scoped, data: onlyVisible(scoped.data ?? []) }, upstream);
  }

  const result = await fetchMessageAccounts();
  if (result instanceof Response) return result;
  const { selectedAccountIds } = readSettings({
    accounts: result.accounts,
    cookieHeader: req.headers.get('cookie'),
  });
  const selected = new Set(selectedAccountIds);

  const body = (await upstream.json()) as {
    data?: { id?: string; accountId?: string; platform?: string; participantUsername?: string | null }[];
  };
  const data = onlyVisible(
    (body.data ?? []).filter((c) => typeof c.accountId === 'string' && selected.has(c.accountId)),
  );
  // Spread preserves pagination and meta (incl. meta.failedAccounts) as-is.
  return jsonWithUpstreamHeaders({ ...body, data }, upstream);
}

export async function POST(req: Request) {
  if (!hasApiKey()) return missingKeyResponse();
  const denied = await guardSend(req);
  if (denied) return denied;
  const accountId = await accountIdOf(req);
  const res = await proxy({ req, path: '/v1/inbox/conversations', method: 'POST', jsonBody: true });
  if (res.ok) {
    // A pessoa já pode estar em um fluxo: quem escreve pela "Nova mensagem" também assume a conversa.
    const sent = (await res.clone().json().catch(() => null)) as { data?: { conversationId?: unknown } } | null;
    const id = sent?.data?.conversationId;
    if (typeof id === 'string' && id) await humanReplied(await createClient(), accountId, id);
  }
  return res;
}
