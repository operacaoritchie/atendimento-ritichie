import { readFlowItem, type FlowItem } from '@/lib/flow-leads';
import { getAccess } from '@/lib/server/access';
import { zernflowConfigured, zernflowGet } from '@/lib/server/zernflow';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_PAGES = 20;

/**
 * Traz para o funil quem já tinha deixado o telefone em um fluxo. Sem `commit: true` é só a prévia: devolve
 * quantos seriam criados, juntados, inválidos ou excluídos. Os dados passam só pelo servidor.
 */
export async function POST(req: Request) {
  const access = await getAccess();
  if (access instanceof Response) return access;
  if (access.member.role !== 'admin') return Response.json({ error: 'Só administradores.' }, { status: 403 });
  if (!zernflowConfigured()) return Response.json({ error: 'O Zernflow não está ligado ao CRM.' }, { status: 503 });

  const body = (await req.json().catch(() => null)) as { flowId?: unknown; commit?: unknown } | null;
  const flowId = typeof body?.flowId === 'string' ? body.flowId.trim() : '';
  if (!flowId) return Response.json({ error: 'Escolha o fluxo.' }, { status: 400 });

  const items: FlowItem[] = [];
  let cursor: string | null = null;
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      const params = new URLSearchParams({ flowId, ...(cursor ? { cursor } : {}) });
      const data: { contacts: unknown[]; nextCursor: string | null } = await zernflowGet(`/api/internal/crm/contacts?${params}`);
      for (const c of data.contacts) {
        const item = readFlowItem(c);
        if (item) items.push(item);
      }
      cursor = data.nextCursor;
      if (!cursor) break;
    }
  } catch (err) {
    console.error('zernflow: contatos do fluxo', err instanceof Error ? err.message : err);
    return Response.json({ error: 'O Zernflow não respondeu. Nada foi importado.' }, { status: 502 });
  }

  if (cursor) return Response.json({ error: 'Este fluxo tem mais de 2.000 pessoas com telefone. Nada foi importado.' }, { status: 413 });

  const { data, error } = await access.db.rpc('flow_leads_import', {
    p_flow_id: flowId,
    p_items: items,
    p_commit: body?.commit === true,
  });
  if (error) {
    if (error.code === '23514') return Response.json({ error: error.message }, { status: 400 });
    console.error('zernflow: importação', error.code, error.message);
    return Response.json({ error: 'Não foi possível importar.' }, { status: 500 });
  }
  return Response.json({ total: items.length, counts: data });
}
