import type { AdCampaign } from '@/lib/flows/types';
import { getAccess } from '@/lib/server/access';
import { hasApiKey, missingKeyResponse, zernioFetch } from '@/lib/server/zernio';

const PAGE = 20;

interface Tree {
  campaigns?: {
    platformCampaignId?: string;
    campaignName?: string;
    status?: string;
    adSets?: { adSetName?: string; destinationType?: string | null; ads?: { platformAdId?: string; name?: string; status?: string }[] }[];
  }[];
  pagination?: { page?: number; pages?: number };
}

/** Anúncio que não abre conversa neste canal nunca começa um fluxo: não aparece. Sem o destino, na dúvida, aparece. */
const opens = (destination: string | null | undefined, platform: string | null): boolean =>
  !destination || (platform === 'instagram' ? /INSTAGRAM/ : platform === 'whatsapp' ? /WHATSAPP/ : /INSTAGRAM|WHATSAPP/).test(destination);

/** Campanhas de mensagem, das mais novas para as mais antigas, para escolher no começo de um fluxo. Só administrador, como os fluxos. */
export async function GET(req: Request) {
  if (!hasApiKey()) return missingKeyResponse();
  const access = await getAccess();
  if (access instanceof Response) return access;
  if (access.member.role !== 'admin') return Response.json({ error: 'Só administradores mexem nos fluxos.' }, { status: 403 });
  const params = new URL(req.url).searchParams;
  const page = Math.max(1, Math.trunc(Number(params.get('page'))) || 1);
  const platform = params.get('platform');

  const res = await zernioFetch(`/v1/ads/tree?${new URLSearchParams({ platform: 'metaads', status: 'not_deleted', depth: 'ad', sort: 'newest', page: String(page), limit: String(PAGE) })}`);
  if (!res.ok) {
    console.error('campanhas para o fluxo: a Zernio respondeu', res.status);
    return Response.json({ error: res.status === 403 ? 'A chave da Zernio usada pelo CRM não pode ler os anúncios.' : 'Não foi possível carregar os anúncios agora.' }, { status: 502 });
  }
  const body = (await res.json()) as Tree;
  const campaigns = (body.campaigns ?? []).flatMap((c): AdCampaign[] => {
    const ads = (c.adSets ?? [])
      .filter((s) => opens(s.destinationType, platform))
      .flatMap((s) => (s.ads ?? []).flatMap((a) => (a.platformAdId ? [{ id: a.platformAdId, name: a.name || a.platformAdId, set: s.adSetName ?? '', active: a.status === 'active' }] : [])));
    return c.platformCampaignId && ads.length ? [{ id: c.platformCampaignId, name: c.campaignName || c.platformCampaignId, active: c.status === 'active', ads }] : [];
  });
  return Response.json({ campaigns, next: page < (body.pagination?.pages ?? 1) ? page + 1 : null });
}
