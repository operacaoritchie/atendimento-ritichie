import type { ZernioTemplate } from '@/lib/types';
import { draftPayload, type TemplateDraft } from '@/lib/whatsapp/template-draft';
import { forget, remember } from './shared-cache';
import { zernioFetch } from './zernio';

/** Curto: um modelo recém-aprovado pela Meta aparece no máximo 2 minutos depois. */
const TEMPLATES_TTL_SECONDS = 2 * 60;
const cacheKey = (accountId: string) => `templates:${accountId}`;

/** Modelos do WhatsApp na Zernio. Quem chama já conferiu a pessoa, a conta e o texto. */

export async function submitTemplate(accountId: string, draft: TemplateDraft): Promise<Response> {
  const res = await zernioFetch('/v1/whatsapp/templates', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(draftPayload(draft, accountId)),
  });
  await forget(cacheKey(accountId));
  return res;
}

/** Todos os modelos da conta, lidos agora, ou nulo se a Zernio não respondeu. */
export async function listTemplates(accountId: string): Promise<ZernioTemplate[] | null> {
  const res = await zernioFetch(`/v1/whatsapp/templates?accountId=${encodeURIComponent(accountId)}`);
  if (!res.ok) return null;
  const body = (await res.json().catch(() => null)) as { templates?: ZernioTemplate[]; data?: ZernioTemplate[] } | null;
  return body ? (body.templates ?? body.data ?? []) : null;
}

/** O mesmo, com até 2 minutos de atraso: para quem só precisa saber quais modelos existem. */
export const recentTemplates = (accountId: string): Promise<ZernioTemplate[] | null> =>
  remember(cacheKey(accountId), TEMPLATES_TTL_SECONDS, () => listTemplates(accountId));
