import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Receptor do webhook da Zernio: sem sessão, a assinatura é a única prova de que a chamada é da Zernio.

const rpc = vi.hoisted(() => vi.fn());
const sendPush = vi.hoisted(() => vi.fn());
const handleInbound = vi.hoisted(() => vi.fn(async () => 'idle'));
const linkBridge = vi.hoisted(() => vi.fn(async () => {}));
const later = vi.hoisted(() => [] as (() => Promise<void>)[]);

// after() só existe dentro de uma requisição de verdade: aqui guarda o que rodaria depois da resposta.
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (fn: () => Promise<void>) => void later.push(fn) }));
vi.mock('@/lib/server/flows', () => ({ handleInbound, linkBridge, runDue: vi.fn(async () => 0) }));

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ rpc }) }));
vi.mock('@/lib/server/push', () => ({ pushConfigured: () => true, sendPush }));

import { POST } from '@/app/api/webhooks/zernio/route';

const SECRET = 'segredo-de-teste';
const ACC = 'aaaaaaaaaaaaaaaaaaaaaaa1'; // id fictício (24 hex)
const CONV = 'bbbbbbbbbbbbbbbbbbbbbbb2'; // id fictício (24 hex)

const event = {
  event: 'message.received',
  message: {
    id: 'm1',
    conversationId: CONV,
    platform: 'whatsapp',
    direction: 'incoming',
    text: 'Oi',
    sentAt: '2026-12-22T12:00:00.000Z',
    sender: { id: '5511999990000', name: 'Maria' },
  },
  conversation: { id: CONV, status: 'active' },
  account: { id: ACC, accountId: '123' },
};

const sign = (body: string, secret = SECRET) => createHmac('sha256', secret).update(body).digest('hex');

function post(body: string, signature?: string) {
  return POST(
    new Request('https://crm.test/api/webhooks/zernio', {
      method: 'POST',
      headers: signature ? { 'x-zernio-signature': signature } : {},
      body,
    }),
  );
}

beforeEach(() => {
  process.env.ZERNIO_WEBHOOK_SECRET = SECRET;
  process.env.PUSH_WEBHOOK_TOKEN = 'token-de-teste';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fake.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_fake';
  rpc.mockReset();
  sendPush.mockReset();
  handleInbound.mockClear();
  later.length = 0;
  sendPush.mockResolvedValue({ sent: 1, gone: [], failed: 0 });
  rpc.mockImplementation(async (name: string) => {
    if (name === 'push_webhook_is_blocked') return { data: false };
    if (name === 'push_webhook_targets') return { data: [{ endpoint: 'https://push.test/1', p256dh: 'k', auth: 'a' }] };
    if (name === 'server_save_leads') return { data: [{ conversation_id: CONV, result: 'created' }] };
    return { data: null };
  });
});

describe('webhook da Zernio', () => {
  it.each([
    ['sem o segredo do webhook', 'ZERNIO_WEBHOOK_SECRET'],
    ['sem o token do banco', 'PUSH_WEBHOOK_TOKEN'],
    ['sem a URL do Supabase', 'NEXT_PUBLIC_SUPABASE_URL'],
  ])('%s: 503 e nada é lido nem enviado', async (_label, name) => {
    delete process.env[name];
    const body = JSON.stringify(event);
    const res = await post(body, sign(body));
    expect(res.status).toBe(503);
    expect(rpc).not.toHaveBeenCalled();
    expect(sendPush).not.toHaveBeenCalled();
  });

  it('sem assinatura: 401, sem tocar no banco nem mandar push', async () => {
    const res = await post(JSON.stringify(event));
    expect(res.status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
    expect(sendPush).not.toHaveBeenCalled();
  });

  it('assinatura de outro segredo: 401', async () => {
    const body = JSON.stringify(event);
    expect((await post(body, sign(body, 'outro-segredo'))).status).toBe(401);
    expect(sendPush).not.toHaveBeenCalled();
  });

  it('corpo alterado depois de assinado: 401', async () => {
    const body = JSON.stringify(event);
    const tampered = body.replace('Oi', 'Oi, clique aqui');
    expect((await post(tampered, sign(body))).status).toBe(401);
    expect(sendPush).not.toHaveBeenCalled();
  });

  it('assinatura certa mas corpo que não é JSON: 400', async () => {
    const body = 'isto não é json';
    expect((await post(body, sign(body))).status).toBe(400);
    expect(sendPush).not.toHaveBeenCalled();
  });

  it('assinatura certa e evento que não vira notificação: ignorado, sem tocar no banco', async () => {
    const body = JSON.stringify({ event: 'message.sent' });
    const res = await post(body, sign(body));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { ignored?: boolean }).ignored).toBe(true);
    expect(rpc).not.toHaveBeenCalled();
    expect(sendPush).not.toHaveBeenCalled();
  });

  it('assinatura certa e mensagem recebida: lê os aparelhos com o token e envia', async () => {
    const body = JSON.stringify(event);
    const res = await post(body, sign(body));
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('push_webhook_targets', { p_token: 'token-de-teste' });
    expect(sendPush).toHaveBeenCalledTimes(1);
    expect(sendPush.mock.calls[0][1]).toMatchObject({ title: 'Maria', body: 'Oi' });
  });

  it('mensagem de quem foi excluído avisa mesmo assim (a pessoa voltou a escrever)', async () => {
    const body = JSON.stringify(event);
    const res = await post(body, sign(body));
    expect(res.status).toBe(200);
    expect(rpc).not.toHaveBeenCalledWith('push_webhook_is_blocked', expect.anything());
    expect(sendPush).toHaveBeenCalledTimes(1);
  });

  it('aparelho que morreu é apagado pela função que confere o token', async () => {
    sendPush.mockResolvedValue({ sent: 0, gone: ['https://push.test/1'], failed: 0 });
    const body = JSON.stringify(event);
    await post(body, sign(body));
    expect(rpc).toHaveBeenCalledWith('push_webhook_prune', {
      p_token: 'token-de-teste',
      p_endpoints: ['https://push.test/1'],
    });
  });

  it('mensagem recebida grava o lead no servidor, com o token', async () => {
    const body = JSON.stringify(event);
    const res = await post(body, sign(body));
    expect(((await res.json()) as { lead?: string }).lead).toBe('created');
    expect(rpc).toHaveBeenCalledWith('server_save_leads', {
      p_token: 'token-de-teste',
      p_leads: [expect.objectContaining({ account_id: ACC, conversation_id: CONV, phone: '+5511999990000' })],
      p_touch_only: false,
    });
  });

  it('sem nenhum aparelho cadastrado o lead é gravado do mesmo jeito', async () => {
    rpc.mockImplementation(async (name: string) =>
      name === 'server_save_leads' ? { data: [{ conversation_id: CONV, result: 'created' }] } : { data: [] },
    );
    const body = JSON.stringify(event);
    expect(await (await post(body, sign(body))).json()).toMatchObject({ ok: true, lead: 'created', sent: 0 });
  });

  it('falha ao gravar o lead não impede a notificação', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    rpc.mockImplementation(async (name: string) =>
      name === 'server_save_leads'
        ? { data: null, error: { message: 'x' } }
        : { data: [{ endpoint: 'https://push.test/1', p256dh: 'k', auth: 'a' }] },
    );
    const body = JSON.stringify(event);
    const res = await post(body, sign(body));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ lead: 'error', sent: 1 });
    log.mockRestore();
  });

  it('passa a mensagem pelos fluxos só depois de responder, já com o lead gravado', async () => {
    const body = JSON.stringify(event);
    expect((await post(body, sign(body))).status).toBe(200);
    expect(handleInbound).not.toHaveBeenCalled();
    expect(rpc.mock.calls.some(([name]) => name === 'server_save_leads')).toBe(true);
    await later[0]();
    expect(handleInbound).toHaveBeenCalledWith(expect.anything(), 'token-de-teste', expect.objectContaining({ kind: 'message', conversationId: CONV, text: 'Oi' }));
  });

  it('comentário do Instagram vai para os fluxos, sem virar lead nem notificação', async () => {
    const body = JSON.stringify({
      id: 'ev9', event: 'comment.received', account: { id: ACC, platform: 'instagram', username: 'conta.teste' },
      comment: { id: 'c1', postId: 'p1', platform: 'instagram', text: 'CURSO', author: { id: 'u1', username: 'pessoa' } },
    });
    expect((await post(body, sign(body))).status).toBe(200);
    await later[0]();
    expect(handleInbound).toHaveBeenCalledWith(expect.anything(), 'token-de-teste', expect.objectContaining({ kind: 'comment', commentId: 'c1' }));
    expect(sendPush).not.toHaveBeenCalled();
  });

  it('fluxo que falha não derruba o webhook', async () => {
    handleInbound.mockRejectedValueOnce(new Error('banco fora'));
    const body = JSON.stringify(event);
    expect((await post(body, sign(body))).status).toBe(200);
    await expect(later[0]()).resolves.toBeUndefined();
  });
});
