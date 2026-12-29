import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const access = vi.hoisted(() => ({ getAccess: vi.fn() }));
vi.mock('@/lib/server/access', () => access);
import { GET } from '@/app/api/ads/campaigns/route';

const upstream = vi.fn();
const get = (qs = '?platform=instagram') => GET(new Request(`https://crm.test/api/ads/campaigns${qs}`));
const ad = (id: string, status = 'active') => ({ platformAdId: id, name: `Arte ${id}`, status });
const campaign = (id: string, sets: object[], status = 'active') => ({ platformCampaignId: id, campaignName: `Campanha ${id}`, status, adSets: sets });

describe('campanhas para o começo do fluxo', () => {
  beforeEach(() => {
    process.env.ZERNIO_API_KEY = 'zrk_fake';
    vi.stubGlobal('fetch', upstream.mockReset());
    access.getAccess.mockResolvedValue({ member: { role: 'admin' } });
  });
  afterEach(() => void vi.unstubAllGlobals());

  it('só administrador; barrado, não chama a Zernio', async () => {
    access.getAccess.mockResolvedValueOnce({ member: { role: 'member' } });
    expect((await get()).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });
  it('mostra só o que abre conversa no canal, e diz a próxima página', async () => {
    const campaigns = [
      campaign('1', [{ adSetName: 'CJ01', destinationType: 'INSTAGRAM_DIRECT', ads: [ad('11'), ad('12', 'paused')] }]),
      campaign('2', [{ adSetName: 'CJ01', destinationType: 'WHATSAPP', ads: [ad('21')] }]),
      campaign('3', [{ destinationType: 'UNDEFINED', ads: [ad('31')] }]),
      campaign('4', [{ destinationType: 'MESSAGING_INSTAGRAM_DIRECT_WHATSAPP', ads: [ad('41')] }], 'paused'),
      campaign('5', [{ ads: [ad('51')] }]),
      campaign('6', [{ destinationType: 'INSTAGRAM_DIRECT', ads: [] }]),
    ];
    upstream.mockImplementation(async () => Response.json({ campaigns, pagination: { page: 1, pages: 2 } }));
    const ids = async (qs?: string) => ((await (await get(qs)).json()) as { campaigns: { id: string }[] }).campaigns.map((c) => c.id);
    expect(await ids()).toEqual(['1', '4', '5']);
    expect(await ids('?platform=whatsapp')).toEqual(['2', '4', '5']);
    expect(await ids('')).toEqual(['1', '2', '4', '5']);
    const body = await (await get()).json();
    expect(body.next).toBe(2);
    expect(body.campaigns[0]).toEqual({ id: '1', name: 'Campanha 1', active: true, ads: [{ id: '11', name: 'Arte 11', set: 'CJ01', active: true }, { id: '12', name: 'Arte 12', set: 'CJ01', active: false }] });
    expect((await (await get('?page=2')).json()).next).toBeNull();
    expect(String(upstream.mock.calls.at(-1)![0])).toMatch(/\/v1\/ads\/tree\?platform=metaads&status=not_deleted&depth=ad&sort=newest&page=2&limit=20$/);
  });
  it('Zernio fora do ar ou chave sem anúncios: erro claro', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    upstream.mockResolvedValue(new Response('', { status: 503 }));
    expect((await get()).status).toBe(502);
    upstream.mockResolvedValue(new Response('', { status: 403 }));
    expect((await (await get()).json()).error).toContain('não pode ler os anúncios');
  });
});
