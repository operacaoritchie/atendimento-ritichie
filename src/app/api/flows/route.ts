import { getAccess } from '@/lib/server/access';
import { zernflowConfigured, zernflowGet } from '@/lib/server/zernflow';

export const dynamic = 'force-dynamic';

/** Fluxos do Zernflow, para o administrador escolher o destino de cada um. */
export async function GET() {
  const access = await getAccess();
  if (access instanceof Response) return access;
  if (access.member.role !== 'admin') return Response.json({ error: 'Só administradores.' }, { status: 403 });
  if (!zernflowConfigured()) return Response.json({ configured: false, flows: [] });
  try {
    const { flows } = await zernflowGet<{ flows: unknown[] }>('/api/internal/crm/flows');
    // Endereço do editor de blocos, que por enquanto abre no próprio Zernflow.
    const editorUrl = new URL('/dashboard/flows', process.env.ZERNFLOW_URL).toString();
    return Response.json({ configured: true, editorUrl, flows });
  } catch (err) {
    console.error('zernflow: lista de fluxos', err instanceof Error ? err.message : err);
    return Response.json({ error: 'O Zernflow não respondeu. Tente de novo em instantes.' }, { status: 502 });
  }
}
