import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signFlowRequest, verifyFlowSignature } from '@/lib/flow-leads';

// Entrada dos avisos do Zernflow e importação de quem já passou pelo fluxo.

const h = vi.hoisted(() => ({ rpc: vi.fn(), userRpc: vi.fn(), access: vi.fn(), fetch: vi.fn() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ rpc: h.rpc }) }));
vi.mock('@/lib/server/access', () => ({ getAccess: h.access }));

import { POST } from '@/app/api/webhooks/zernflow/route';
import { GET as listFlows } from '@/app/api/flows/route';
import { POST as importFlow } from '@/app/api/flows/import/route';

const SECRET = 'segredo-de-teste';
const item = {
  deliveryId: 's1:n1', flowId: 'f1', flowName: 'CURSO', contactId: 'c1', accountId: 'acc', platform: 'instagram',
  personId: '177', username: 'ana', name: 'Ana', phone: '31977770002', capturedAt: '2026-12-10T12:00:00Z',
};
const send = (body: string, sign = true) => {
  const ts = String(Date.now());
  return POST(new Request('https://crm.test/api/webhooks/zernflow', {
    method: 'POST', body,
    headers: sign ? { 'x-zernflow-timestamp': ts, 'x-zernflow-signature': signFlowRequest(SECRET, ts, body) } : {},
  }));
};

beforeEach(() => {
  process.env.ZERNFLOW_WEBHOOK_SECRET = SECRET;
  process.env.ZERNFLOW_URL = 'https://flow.test/';
  process.env.PUSH_WEBHOOK_TOKEN = 'token-de-teste';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fake.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_fake';
  h.rpc.mockReset().mockResolvedValue({ data: 'created', error: null });
  h.userRpc.mockReset().mockResolvedValue({ data: { created: 1 }, error: null });
  h.access.mockReset().mockResolvedValue({ member: { role: 'admin' }, db: { rpc: h.userRpc } });
  h.fetch.mockReset();
  vi.stubGlobal('fetch', h.fetch);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('aviso do Zernflow', () => {
  it('assinado: grava pelo banco e devolve o resultado', async () => {
    const res = await send(JSON.stringify(item));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, result: 'created' });
    expect(h.rpc).toHaveBeenCalledWith('flow_lead_receive', { p_token: 'token-de-teste', p_item: expect.objectContaining({ phone: '+5531977770002', person_id: '177' }) });
  });
  it('sem assinatura: 401 e o banco não é chamado', async () => {
    expect((await send(JSON.stringify(item), false)).status).toBe(401);
    expect(h.rpc).not.toHaveBeenCalled();
  });
  it('corpo que não é um aviso: 400', async () => {
    expect((await send('nada')).status).toBe(400);
    expect((await send('{"flowId":"f1"}')).status).toBe(400);
    expect(h.rpc).not.toHaveBeenCalled();
  });
  it.each(['ZERNFLOW_WEBHOOK_SECRET', 'PUSH_WEBHOOK_TOKEN', 'NEXT_PUBLIC_SUPABASE_URL'])('sem %s: 503', async (name) => {
    delete process.env[name];
    expect((await send(JSON.stringify(item))).status).toBe(503);
  });
  it('card do WhatsApp ainda não existe: 503, para o Zernflow tentar de novo', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { code: 'P0002', message: 'x' } });
    expect((await send(JSON.stringify(item))).status).toBe(503);
  });
  it('banco com erro: 500, sem vazar o motivo', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { code: 'XX000', message: 'detalhe interno' } });
    const res = await send(JSON.stringify(item));
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('detalhe interno');
  });
});

describe('fluxos e importação (só administrador)', () => {
  const imp = (body: unknown) => importFlow(new Request('https://crm.test/api/flows/import', { method: 'POST', body: JSON.stringify(body) }));
  const page = (contacts: unknown[], nextCursor: string | null = null) => Response.json({ contacts, nextCursor });

  it('membro comum: 403 e nada é chamado', async () => {
    h.access.mockResolvedValue({ member: { role: 'member' }, db: { rpc: h.userRpc } });
    expect((await listFlows()).status).toBe(403);
    expect((await imp({ flowId: 'f1', commit: true })).status).toBe(403);
    expect(h.fetch).not.toHaveBeenCalled();
    expect(h.userRpc).not.toHaveBeenCalled();
  });
  it('lista os fluxos com a chamada assinada', async () => {
    h.fetch.mockResolvedValue(Response.json({ flows: [{ id: 'f1', name: 'CURSO', status: 'published', hasBlock: true }] }));
    expect(await (await listFlows()).json()).toEqual({ configured: true, editorUrl: 'https://flow.test/dashboard/flows', flows: [{ id: 'f1', name: 'CURSO', status: 'published', hasBlock: true }] });
    const [url, init] = h.fetch.mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(url).toBe('https://flow.test/api/internal/crm/flows');
    expect(verifyFlowSignature('/api/internal/crm/flows', init.headers['x-zernflow-timestamp'], init.headers['x-zernflow-signature'], SECRET, Date.now())).toBe(true);
  });
  it('sem a ligação configurada: diz isso, sem erro', async () => {
    delete process.env.ZERNFLOW_URL;
    expect(await (await listFlows()).json()).toEqual({ configured: false, flows: [] });
  });
  it('prévia lê todas as páginas e pede ao banco sem gravar', async () => {
    h.fetch.mockResolvedValueOnce(page([item], 'p2')).mockResolvedValueOnce(page([{ ...item, contactId: 'c2', phone: '9' }]));
    const res = await imp({ flowId: 'f1' });
    expect(res.status).toBe(200);
    expect(h.userRpc).toHaveBeenCalledWith('flow_leads_import', { p_flow_id: 'f1', p_commit: false, p_items: [expect.objectContaining({ contact_id: 'c1' }), expect.objectContaining({ contact_id: 'c2', phone: null })] });
  });
  it('só grava com commit verdadeiro de verdade', async () => {
    h.fetch.mockImplementation(async () => page([item]));
    await imp({ flowId: 'f1', commit: 'sim' });
    expect(h.userRpc.mock.calls[0][1].p_commit).toBe(false);
    await imp({ flowId: 'f1', commit: true });
    expect(h.userRpc.mock.calls[1][1].p_commit).toBe(true);
  });
  it('Zernflow fora do ar: 502 e nada é gravado', async () => {
    h.fetch.mockRejectedValue(new Error('rede'));
    expect((await imp({ flowId: 'f1', commit: true })).status).toBe(502);
    h.fetch.mockReset().mockResolvedValueOnce(page([item], 'p2')).mockResolvedValueOnce(new Response('x', { status: 500 }));
    expect((await imp({ flowId: 'f1', commit: true })).status).toBe(502);
    expect(h.userRpc).not.toHaveBeenCalled();
  });
  it('regra do banco (sem destino) chega com a mensagem', async () => {
    h.fetch.mockResolvedValue(page([item]));
    h.userRpc.mockResolvedValue({ data: null, error: { code: '23514', message: 'Escolha o destino e ligue o fluxo antes de importar.' } });
    const res = await imp({ flowId: 'f1' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('Escolha o destino');
  });
  it('mais gente do que cabe em uma importação: avisa, em vez de trazer só uma parte', async () => {
    h.fetch.mockImplementation(async () => page([item], 'mais'));
    expect((await imp({ flowId: 'f1', commit: true })).status).toBe(413);
    expect(h.userRpc).not.toHaveBeenCalled();
  });
  it('sem fluxo: 400', async () => expect((await imp({})).status).toBe(400));
});
