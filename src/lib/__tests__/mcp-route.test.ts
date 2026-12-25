import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb } from './helpers/fake-db';

// A rota de verdade (mcp-handler + SDK do MCP), com o login e o banco trocados por dados fictícios.

const state = vi.hoisted(() => ({
  claims: null as Record<string, unknown> | null,
  db: null as unknown,
  usedTokens: [] as string[],
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: (_url: string, _key: string, options?: { global?: { headers?: Record<string, string> } }) => {
    const header = options?.global?.headers?.Authorization;
    if (header) {
      state.usedTokens.push(header);
      return state.db;
    }
    return {
      auth: {
        getClaims: async (token: string) =>
          state.claims && token === 'token-bom' ? { data: { claims: state.claims }, error: null } : { data: null, error: { message: 'invalid' } },
      },
    };
  },
}));

const ISSUER = 'https://fake.supabase.co/auth/v1';
const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const goodClaims = () => ({ sub: USER, role: 'authenticated', iss: ISSUER, exp: Math.floor(Date.now() / 1000) + 600, client_id: 'cliente-x', scope: 'email' });

const memberRow = (over: Record<string, unknown> = {}) => ({
  user_id: USER,
  email: 'ana@exemplo.test',
  full_name: 'Ana Teste',
  role: 'member',
  approved: true,
  only_own_leads: false,
  can_send_messages: true,
  can_move_leads: true,
  can_view_results: true,
  can_see_whatsapp: true,
  can_see_instagram: true,
  ...over,
});

const L1 = '10000000-0000-4000-8000-000000000001';

function db(
  member: Record<string, unknown> | null = memberRow(),
  settings: Record<string, unknown> | null = { enabled: true, allow_write: true, allow_send: false },
) {
  return fakeDb({
    tables: {
      team_members: member ? [member] : [],
      mcp_settings: settings ? [{ id: true, ...settings }] : [],
      pipelines: [{ id: 'p1', name: 'Vendas', position: 1, is_default: true }],
      pipeline_stages: [
        { id: 's1', pipeline_id: 'p1', slug: 'novo-lead', name: 'Novo lead', position: 1, color: '#000', kind: 'open' },
        { id: 's2', pipeline_id: 'p1', slug: 'agendamento', name: 'Agendamento', position: 2, color: '#000', kind: 'open' },
      ],
      lead_date_types: [],
      tags: [],
      lead_tags: [],
      leads: [{ id: L1, name: 'João Fictício', stage_id: 's1', platform: 'whatsapp', account_id: 'conta-wa', conversation_id: 'conv-1' }],
    },
  });
}

async function rpc(method: string, params: unknown, token?: string) {
  const { POST } = await import('@/app/api/mcp/route');
  const res = await POST(
    new Request('https://crm.test/api/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
  );
  const text = await res.text();
  // Resposta em JSON puro ou em um evento SSE ("data: {...}").
  const line = text.startsWith('{') ? text : (text.split('\n').find((l) => l.startsWith('data:')) ?? '').slice(5);
  let body: { result?: Record<string, unknown>; error?: { message: string } } | null = null;
  try {
    body = line ? JSON.parse(line) : null;
  } catch {
    body = null;
  }
  return { status: res.status, headers: res.headers, body, text };
}

const INIT = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'teste', version: '1' } };

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fake.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_fake';
  state.claims = goodClaims();
  state.db = db();
  state.usedTokens = [];
});

describe('/api/mcp: escuta de mudanças', () => {
  // Sem isto o Claude deixa um pedido aberto até o corte de 60 s e abre outro em seguida, o dia inteiro.
  it('não promete avisar mudança de ferramentas, e a escuta fecha na hora', async () => {
    const V = '2026-07-28';
    const { POST } = await import('@/app/api/mcp/route');
    const modern = async (method: string, params: Record<string, unknown>) => {
      const res = await POST(
        new Request('https://crm.test/api/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer token-bom', 'mcp-protocol-version': V, 'mcp-method': method },
          body: JSON.stringify({
            jsonrpc: '2.0', id: 1, method,
            params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': V, 'io.modelcontextprotocol/clientInfo': { name: 't', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} } },
          }),
        }),
      );
      return Promise.race([res.text(), new Promise<string>((r) => setTimeout(() => r('ABERTA'), 1500))]);
    };
    expect(JSON.parse(await modern('server/discover', {})).result.capabilities.tools).toEqual({ listChanged: false });
    expect(await modern('subscriptions/listen', { notifications: { toolsListChanged: true } })).not.toBe('ABERTA');
  });
});

describe('/api/mcp: login', () => {
  it('sem token responde 401 e aponta a descoberta OAuth', async () => {
    const res = await rpc('tools/list', {});
    expect(res.status).toBe(401);
    const challenge = res.headers.get('www-authenticate') ?? '';
    expect(challenge).toContain('Bearer');
    expect(challenge).toContain('resource_metadata="https://crm.test/.well-known/oauth-protected-resource/api/mcp"');
    expect(state.usedTokens).toEqual([]);
  });

  it('token que o Supabase não reconhece responde 401', async () => {
    expect((await rpc('tools/list', {}, 'token-ruim')).status).toBe(401);
  });

  it.each([
    ['de outro emissor', { iss: 'https://outro.supabase.co/auth/v1' }],
    ['com papel anon', { role: 'anon' }],
    ['com papel de serviço', { role: 'service_role' }],
    ['sem dono', { sub: '' }],
    ['vencido', { exp: Math.floor(Date.now() / 1000) - 5 }],
  ])('token %s responde 401', async (_label, over) => {
    state.claims = { ...goodClaims(), ...over };
    expect((await rpc('tools/list', {}, 'token-bom')).status).toBe(401);
    expect(state.usedTokens).toEqual([]);
  });
});

describe('/api/mcp: protocolo', () => {
  it('inicializa e se apresenta como zerncrm', async () => {
    const res = await rpc('initialize', INIT, 'token-bom');
    expect(res.status).toBe(200);
    expect((res.body?.result?.serverInfo as { name: string }).name).toBe('zerncrm');
    expect((res.body?.result?.serverInfo as { version: string }).version).toBe('1.1.0');
    const instructions = String(res.body?.result?.instructions);
    expect(instructions).toContain('enviar_mensagem manda um texto de verdade');
    expect(instructions).toContain('confirme com ela o destinatário e o texto exato');
  });

  it('lista as doze ferramentas, cada uma marcada pelo que faz', async () => {
    const res = await rpc('tools/list', {}, 'token-bom');
    expect(res.status).toBe(200);
    type Listed = { name: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean } };
    const tools = res.body?.result?.tools as Listed[];
    const names = (pick: (t: Listed) => boolean) => tools.filter(pick).map((t) => t.name).sort();
    expect(tools.length).toBe(12);
    expect(names((t) => t.annotations?.readOnlyHint === true)).toEqual([
      'buscar_leads',
      'leads_que_precisam_de_atencao',
      'metas_do_mes',
      'resultados_do_periodo',
      'ver_lead',
      'visao_geral',
    ]);
    // Quem altera se declara como alteração; só o envio sai do CRM.
    expect(names((t) => t.annotations?.readOnlyHint === false && t.annotations?.destructiveHint === true)).toEqual([
      'configurar_etapa',
      'configurar_etiqueta',
      'configurar_pipeline',
      'enviar_mensagem',
      'etiquetar_lead',
      'mover_lead',
    ]);
    expect(names((t) => t.annotations?.openWorldHint === true)).toEqual(['enviar_mensagem']);
    for (const tool of tools) expect(tool.name.length).toBeLessThanOrEqual(64);
  });

  it('chama uma ferramenta como a pessoa do token', async () => {
    const res = await rpc('tools/call', { name: 'visao_geral', arguments: {} }, 'token-bom');
    expect(res.status).toBe(200);
    const result = res.body?.result as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBeFalsy();
    const data = JSON.parse(result.content[0].text) as { voce: { nome: string }; pipelines: { nome: string }[] };
    expect(data.voce.nome).toBe('Ana Teste');
    expect(data.pipelines[0].nome).toBe('Vendas');
    // O banco foi consultado com o token da própria pessoa (é isso que faz a RLS valer).
    expect(state.usedTokens).toEqual(['Bearer token-bom']);
  });

  it('move um lead pela rota, gravando com o token da pessoa', async () => {
    const res = await rpc('tools/call', { name: 'mover_lead', arguments: { id: L1, etapa: 'Agendamento' } }, 'token-bom');
    const result = res.body?.result as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(result.content[0].text)).toMatchObject({ alterado: true, de: 'Novo lead', para: 'Agendamento' });
    const fake = state.db as ReturnType<typeof fakeDb>;
    expect(fake.writes).toEqual([{ table: 'leads', op: 'update', values: { stage_id: 's2' }, filters: [['id', L1]] }]);
    expect(state.usedTokens).toEqual(['Bearer token-bom']);
  });

  it('com a escrita desligada no painel, a rota recusa e nada é gravado', async () => {
    state.db = db(memberRow(), { enabled: true, allow_write: false, allow_send: false });
    const res = await rpc('tools/call', { name: 'mover_lead', arguments: { id: L1, etapa: 'Agendamento' } }, 'token-bom');
    const result = res.body?.result as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/alterações pelo assistente estão desligadas/);
    expect((state.db as ReturnType<typeof fakeDb>).writes).toEqual([]);
  });

  it('o envio nasce desligado: a rota recusa e nada sai para a Zernio', async () => {
    process.env.ZERNIO_API_KEY = 'zrk_fake';
    const upstream = vi.fn(async () => Response.json({ data: { messageId: 'x' } }));
    vi.stubGlobal('fetch', upstream);
    const res = await rpc('tools/call', { name: 'enviar_mensagem', arguments: { id: L1, texto: 'Oi' } }, 'token-bom');
    vi.unstubAllGlobals();
    const result = res.body?.result as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/envio de mensagens pelo assistente está desligado/);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('com a chave geral desligada, nem a leitura responde', async () => {
    state.db = db(memberRow(), { enabled: false, allow_write: true, allow_send: true });
    for (const name of ['visao_geral', 'buscar_leads']) {
      const res = await rpc('tools/call', { name, arguments: {} }, 'token-bom');
      const result = res.body?.result as { isError?: boolean; content: { text: string }[] };
      expect(result.isError, name).toBe(true);
      expect(result.content[0].text, name).toMatch(/assistente do Zerncrm está desligado/);
    }
  });

  it('sem conseguir ler as chaves, nada responde (e não diz que está desligado)', async () => {
    state.db = db(memberRow(), null);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await rpc('tools/call', { name: 'visao_geral', arguments: {} }, 'token-bom');
    spy.mockRestore();
    const result = res.body?.result as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('Não foi possível consultar o Zerncrm agora. Tente de novo.');
  });

  it('pessoa não aprovada entra, mas toda ferramenta responde com erro claro', async () => {
    state.db = db(memberRow({ approved: false }));
    const res = await rpc('tools/call', { name: 'buscar_leads', arguments: {} }, 'token-bom');
    const result = res.body?.result as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/ainda não foi aprovado/);
  });

  it('argumento fora do permitido é recusado pela validação', async () => {
    const res = await rpc('tools/call', { name: 'buscar_leads', arguments: { limite: 5000 } }, 'token-bom');
    const failed = res.body?.error !== undefined || (res.body?.result as { isError?: boolean } | undefined)?.isError === true;
    expect(failed).toBe(true);
  });

  it('erro inesperado não vaza detalhe interno', async () => {
    state.db = {
      from: () => {
        throw new Error('segredo-interno: conexao recusada em 10.0.0.1');
      },
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await rpc('tools/call', { name: 'visao_geral', arguments: {} }, 'token-bom');
    spy.mockRestore();
    const result = res.body?.result as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('Não foi possível consultar o Zerncrm agora. Tente de novo.');
    expect(res.text).not.toContain('segredo-interno');
  });
});

describe('descoberta OAuth', () => {
  it('publica o recurso /api/mcp e o emissor do Supabase, no endereço curto e no longo', async () => {
    const { GET } = await import('@/app/.well-known/oauth-protected-resource/[[...path]]/route');
    for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/api/mcp']) {
      const res = GET(new Request(`https://interno.local${path}`, { headers: { 'x-forwarded-host': 'crm.test', 'x-forwarded-proto': 'https' } }));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ resource: 'https://crm.test/api/mcp', authorization_servers: [ISSUER] });
    }
  });

  it('sem as variáveis do Supabase responde 503', async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    const { GET } = await import('@/app/.well-known/oauth-protected-resource/[[...path]]/route');
    expect(GET(new Request('https://crm.test/.well-known/oauth-protected-resource')).status).toBe(503);
  });
});
