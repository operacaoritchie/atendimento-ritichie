import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Prova que cada rota de escrita pergunta às guardas ANTES de falar com a Zernio, e que uma rota
// nova não nasce sem proteção. As guardas em si são testadas em server-access.test.ts.

const guards = vi.hoisted(() => ({
  guardConversation: vi.fn(),
  guardSend: vi.fn(),
  getAccess: vi.fn(),
  visibleConversationIds: vi.fn(),
}));

vi.mock('@/lib/server/access', () => guards);
// Cliente vazio: qualquer consulta ao banco antes da guarda estoura com TypeError e derruba o teste.
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({}) }));

const deny = (status: number, error: string) => Response.json({ error }, { status });

const P = () => ({ params: Promise.resolve({ conversationId: 'c1', messageId: 'm1', callId: 'k1' }) });

interface Case {
  label: string;
  load: () => Promise<Record<string, (req: Request, ctx: never) => Promise<Response>>>;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  guard: 'conversation:read' | 'conversation:send' | 'send';
  body?: unknown;
}

const CASES: Case[] = [
  { label: 'mensagens GET', load: () => import('@/app/api/conversations/[conversationId]/messages/route'), method: 'GET', guard: 'conversation:read' },
  { label: 'mensagens POST', load: () => import('@/app/api/conversations/[conversationId]/messages/route'), method: 'POST', guard: 'conversation:send', body: { accountId: 'a', message: 'oi' } },
  { label: 'mensagem PATCH', load: () => import('@/app/api/conversations/[conversationId]/messages/[messageId]/route'), method: 'PATCH', guard: 'conversation:send', body: { accountId: 'a', text: 'x' } },
  { label: 'mensagem DELETE', load: () => import('@/app/api/conversations/[conversationId]/messages/[messageId]/route'), method: 'DELETE', guard: 'conversation:send' },
  { label: 'reação POST', load: () => import('@/app/api/conversations/[conversationId]/messages/[messageId]/reactions/route'), method: 'POST', guard: 'conversation:send', body: { accountId: 'a', emoji: '👍' } },
  { label: 'reação DELETE', load: () => import('@/app/api/conversations/[conversationId]/messages/[messageId]/reactions/route'), method: 'DELETE', guard: 'conversation:send' },
  { label: 'marcar como lida POST', load: () => import('@/app/api/conversations/[conversationId]/read/route'), method: 'POST', guard: 'conversation:read', body: { accountId: 'a' } },
  { label: 'digitando POST', load: () => import('@/app/api/conversations/[conversationId]/typing/route'), method: 'POST', guard: 'conversation:send', body: { accountId: 'a' } },
  { label: 'conversa GET', load: () => import('@/app/api/conversations/[conversationId]/route'), method: 'GET', guard: 'conversation:read' },
  { label: 'conversa PUT', load: () => import('@/app/api/conversations/[conversationId]/route'), method: 'PUT', guard: 'conversation:send', body: { accountId: 'a', status: 'archived' } },
  { label: 'nova conversa POST', load: () => import('@/app/api/conversations/route'), method: 'POST', guard: 'send', body: { accountId: 'a' } },
  { label: 'bloquear contato POST', load: () => import('@/app/api/whatsapp/block-users/route'), method: 'POST', guard: 'send', body: { accountId: 'a', users: ['1'] } },
  { label: 'desbloquear contato DELETE', load: () => import('@/app/api/whatsapp/block-users/route'), method: 'DELETE', guard: 'send', body: { accountId: 'a', users: ['1'] } },
  { label: 'ligação POST', load: () => import('@/app/api/whatsapp/calls/route'), method: 'POST', guard: 'send', body: { accountId: 'a' } },
  { label: 'desligar POST', load: () => import('@/app/api/whatsapp/calls/[callId]/end/route'), method: 'POST', guard: 'send', body: { accountId: 'a' } },
];

function makeReq(c: Case): Request {
  const url = 'https://crm.test/api/x?accountId=a';
  return c.body === undefined
    ? new Request(url, { method: c.method })
    : new Request(url, { method: c.method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(c.body) });
}

let upstream: ReturnType<typeof vi.fn>;

beforeEach(() => {
  process.env.ZERNIO_API_KEY = 'zrk_fake';
  guards.guardConversation.mockReset();
  guards.guardSend.mockReset();
  upstream = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal('fetch', upstream);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('rotas de escrita: a guarda vem antes da Zernio', () => {
  it.each(CASES)('$label barrada pela guarda: devolve a resposta dela e não chama a Zernio', async (c) => {
    guards.guardConversation.mockResolvedValue(deny(403, 'sem permissão'));
    guards.guardSend.mockResolvedValue(deny(403, 'sem permissão'));
    const mod = await c.load();
    const res = await mod[c.method](makeReq(c), P() as never);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe('sem permissão');
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each(CASES)('$label usa a guarda certa', async (c) => {
    guards.guardConversation.mockResolvedValue(deny(403, 'x'));
    guards.guardSend.mockResolvedValue(deny(403, 'x'));
    const mod = await c.load();
    await mod[c.method](makeReq(c), P() as never);
    if (c.guard === 'send') {
      expect(guards.guardSend).toHaveBeenCalledTimes(1);
      expect(guards.guardConversation).not.toHaveBeenCalled();
    } else {
      const need = c.guard === 'conversation:send' ? 'send' : 'read';
      expect(guards.guardConversation).toHaveBeenCalledTimes(1);
      expect(guards.guardConversation.mock.calls[0][0]).toBe('c1');
      expect(guards.guardConversation.mock.calls[0][1]).toBe(need);
      // A guarda recebe a chamada para poder descobrir a conta (canal).
      expect(guards.guardConversation.mock.calls[0][2]).toBeInstanceOf(Request);
    }
  });

  it('com a guarda liberando, a chamada chega na Zernio (o teste é sensível)', async () => {
    guards.guardConversation.mockResolvedValue(null);
    guards.guardSend.mockResolvedValue(null);
    const reactions = await import('@/app/api/conversations/[conversationId]/messages/[messageId]/reactions/route');
    const c = CASES.find((x) => x.label === 'reação POST')!;
    const res = await reactions.POST(makeReq(c), P() as never);
    expect(res.status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
  });
});

describe('rotas que dependem só da sessão', () => {
  it('sincronização de leads devolve o 401 da sessão sem chamar a Zernio', async () => {
    guards.getAccess.mockResolvedValue(deny(401, 'Sessão expirada. Entre de novo.'));
    vi.resetModules();
    const sync = await import('@/app/api/leads/sync/route');
    const res = await sync.POST(new Request('https://crm.test/api/leads/sync', { method: 'POST' }));
    expect(res.status).toBe(401);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('lista de conversas devolve o 403 do acesso sem chamar a Zernio', async () => {
    guards.getAccess.mockResolvedValue(deny(403, 'Seu acesso ainda não foi aprovado.'));
    guards.visibleConversationIds.mockResolvedValue(deny(403, 'Seu acesso ainda não foi aprovado.'));
    const list = await import('@/app/api/conversations/route');
    const res = await list.GET(new Request('https://crm.test/api/conversations'));
    expect(res.status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });
});

describe('rota nova não nasce sem proteção', () => {
  const API_DIR = join(process.cwd(), 'src/app/api');

  function routeFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      return statSync(full).isDirectory() ? routeFiles(full) : name === 'route.ts' ? [full] : [];
    });
  }

  /**
   * Rotas que mudam algo e que NÃO chamam guarda própria. A defesa delas é o middleware (login e
   * aprovação em toda /api, menos webhooks) mais as regras do banco (RLS). Cada uma tem o motivo.
   * Se uma rota nova de escrita aparecer aqui sem guarda, o teste falha: ou ela ganha guarda, ou
   * entra nesta lista com o motivo escrito.
   */
  const MIDDLEWARE_AND_RLS_ONLY: Record<string, string> = {
    'meta/sync/route.ts': 'roda com a sessão de quem está logado; leitura e gravação passam pela RLS',
    'usage/sync/route.ts': 'roda com a sessão de quem está logado; só lê da Zernio e grava no livro-caixa pela RLS',
    'settings/route.ts': 'PUT não grava nada: só devolve a lista filtrada para o navegador guardar no cookie',
  };

  const GUARD_MARKERS = [
    'withMcpAuth(',
    'guardConversation(',
    'guardSend(',
    'getAccess(',
    'auth.getUser(',
    'verifyZernioSignature(',
    'tickAllowed(',
  ];

  const files = routeFiles(API_DIR).map((f) => ({ rel: relative(API_DIR, f).split('\\').join('/'), text: readFileSync(f, 'utf8') }));

  it('encontra as rotas', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it.each(files.map((f) => [f.rel, f] as const))('%s', (_name, f) => {
    const writes = /export\s+(async\s+)?function\s+(POST|PUT|PATCH|DELETE)\b/.test(f.text) || /\bas\s+(POST|PUT|PATCH|DELETE)\b/.test(f.text);
    if (!writes) return; // leitura: vale o middleware
    if (f.rel in MIDDLEWARE_AND_RLS_ONLY) return;
    expect(
      GUARD_MARKERS.some((m) => f.text.includes(m)),
      `${f.rel} muda dados e não chama nenhuma guarda (${GUARD_MARKERS.join(', ')})`,
    ).toBe(true);
  });

  it('a lista de exceções não tem rota que já ganhou guarda ou que sumiu', () => {
    for (const rel of Object.keys(MIDDLEWARE_AND_RLS_ONLY)) {
      const f = files.find((x) => x.rel === rel);
      expect(f, `${rel} não existe mais: tire da lista`).toBeDefined();
    }
  });

  it('a rota do MCP fica fora do login por cookie, mas exige token, e cada ferramenta declara o que faz', () => {
    const mcp = files.find((f) => f.rel === 'mcp/route.ts');
    expect(mcp?.text).toContain('withMcpAuth(handler, verifyMcpToken');
    expect(mcp?.text).toMatch(/required:\s*true/);

    // Lista fechada: ferramenta nova (ou que mudou de tipo) obriga a rever este teste.
    const server = readFileSync(join(process.cwd(), 'src/lib/mcp/server.ts'), 'utf8');
    const registered = [...server.matchAll(/server\.registerTool\(\s*'([a-z_]+)'[\s\S]*?annotations: ([A-Z_]+),/g)].map(
      (m) => [m[1], m[2]] as const,
    );
    expect(Object.fromEntries(registered)).toEqual({
      visao_geral: 'READ_ONLY',
      buscar_leads: 'READ_ONLY',
      ver_lead: 'READ_ONLY',
      leads_que_precisam_de_atencao: 'READ_ONLY',
      metas_do_mes: 'READ_ONLY',
      resultados_do_periodo: 'READ_ONLY',
      mover_lead: 'WRITE',
      etiquetar_lead: 'WRITE',
      configurar_pipeline: 'WRITE',
      configurar_etapa: 'WRITE',
      configurar_etiqueta: 'WRITE',
      enviar_mensagem: 'SEND',
    });
    expect((server.match(/server\.registerTool\(/g) ?? []).length).toBe(registered.length);
    // Quem altera ou envia não se declara "só leitura".
    expect(server).toMatch(/const WRITE = \{ readOnlyHint: false, destructiveHint: true/);
    expect(server).toMatch(/const SEND = \{ readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true/);

    // As ferramentas de leitura não importam o cliente da Zernio nem gravam no banco.
    const read = readFileSync(join(process.cwd(), 'src/lib/mcp/tools.ts'), 'utf8');
    expect(read).not.toMatch(/zernio/i);
    expect(read).not.toMatch(/\.(insert|update|upsert|delete)\(/);

    // As de alteração conferem a chave do painel antes de tudo, não falam com a Zernio e só apagam
    // o vínculo etiqueta-lead (nada de excluir lead, etapa, pipeline ou etiqueta).
    const write = readFileSync(join(process.cwd(), 'src/lib/mcp/write-tools.ts'), 'utf8');
    expect(write).not.toMatch(/zernio/i);
    const exported = [...write.matchAll(/export async function (\w+)\(ctx: McpContext[^)]*\) \{\n([^\n]*)\n/g)];
    expect(exported.map((m) => m[1]).sort()).toEqual(['configurarEtapa', 'configurarEtiqueta', 'configurarPipeline', 'etiquetarLead', 'moverLead']);
    for (const m of exported) expect(m[2].trim(), m[1]).toBe('await needWrite(ctx);');
    const deletes = [...write.matchAll(/from\('(\w+)'\)\s*\.delete\(/g)].map((m) => m[1]);
    expect(deletes).toEqual(['lead_tags']);

    // O envio confere a própria chave e a permissão antes de chamar a Zernio.
    const send = readFileSync(join(process.cwd(), 'src/lib/server/mcp-send.ts'), 'utf8');
    const order = ['settings.allow_send', 'canSend(ctx.me)', 'loadLead(', 'canSeeChannel(', 'zernioFetch('].map((needle) => send.indexOf(needle, send.indexOf('export async function enviarMensagem')));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('só os webhooks ficam fora do middleware: um confere a assinatura, um o token da ligação e um o segredo do relógio', () => {
    const webhook = files.find((f) => f.rel === 'webhooks/zernio/route.ts');
    expect(webhook?.text).toContain('verifyZernioSignature(');
    const media = files.find((f) => f.rel === 'webhooks/call-media/route.ts');
    // O token é conferido antes de abrir a conexão.
    expect(media!.text.indexOf('if (!topic) return')).toBeGreaterThan(0);
    expect(media!.text.indexOf('if (!topic) return')).toBeLessThan(media!.text.indexOf('return upgradeWebSocket('));
    // Relógio dos fluxos: o segredo é conferido antes de rodar qualquer coisa.
    const tick = files.find((f) => f.rel === 'webhooks/flows-tick/route.ts')!;
    expect(tick.text.indexOf('if (!(await tickAllowed(')).toBeGreaterThan(0);
    expect(tick.text.indexOf('if (!(await tickAllowed(')).toBeLessThan(tick.text.indexOf('await runDue('));
    const publicRoutes = files.filter((f) => f.rel.startsWith('webhooks/'));
    expect(publicRoutes.map((f) => f.rel).sort()).toEqual(['webhooks/call-media/route.ts', 'webhooks/flows-tick/route.ts', 'webhooks/zernio/route.ts']);
  });
});
