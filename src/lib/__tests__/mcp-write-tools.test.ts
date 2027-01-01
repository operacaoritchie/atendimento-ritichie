import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TeamMember } from '@/lib/crm-types';
import type { McpContext } from '@/lib/mcp/tools';
import {
  configurarEtapa,
  configurarEtiqueta,
  configurarPipeline,
  etiquetarLead,
  moverLead,
} from '@/lib/mcp/write-tools';
import { loadMcpSettings } from '@/lib/mcp/settings';
import { enviarMensagem } from '@/lib/server/mcp-send';
import { fakeDb, type FakeDbData } from './helpers/fake-db';

// Dados fictícios. Nenhum nome, telefone ou id é de pessoa real.
const NOW = new Date('2026-12-21T15:00:00Z');
const P1 = 'p1';
const P2 = 'p2';
const S_NEW = 's-new';
const S_CALL = 's-call';
const S_WON = 's-won';
const S_LOST = 's-lost';
const S2_NEW = 's2-new';
const ANA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const L1 = '10000000-0000-4000-8000-000000000001';
const L_FORM = '10000000-0000-4000-8000-000000000002';
const L_IG = '10000000-0000-4000-8000-000000000003';

const member = (over: Partial<TeamMember> = {}): TeamMember => ({
  user_id: ANA,
  email: 'ana@exemplo.test',
  role: 'admin',
  approved: true,
  created_at: NOW.toISOString(),
  full_name: 'Ana Teste',
  job_title: null,
  only_own_leads: false,
  can_send_messages: true,
  can_move_leads: true,
  can_view_results: true,
  can_see_whatsapp: true,
  can_see_instagram: true,
  ...over,
});

function data(
  over: Partial<FakeDbData> = {},
  settings: { enabled?: boolean; allow_write: boolean; allow_send: boolean } = { allow_write: true, allow_send: true },
): FakeDbData {
  return {
    tables: {
      mcp_settings: [{ id: true, enabled: true, ...settings }],
      pipelines: [
        { id: P1, name: 'Vendas', position: 1, is_default: true },
        { id: P2, name: 'Pós-venda', position: 2, is_default: false },
      ],
      pipeline_stages: [
        { id: S_NEW, pipeline_id: P1, slug: 'novo-lead', name: 'Novo lead', position: 1, color: '#000000', kind: 'open', meta_event: null, meta_event_whatsapp: null },
        { id: S_CALL, pipeline_id: P1, slug: 'agendamento', name: 'Agendamento', position: 2, color: '#000000', kind: 'open', meta_event: 'QualifiedLead', meta_event_whatsapp: null },
        { id: S_WON, pipeline_id: P1, slug: 'ganho', name: 'Compra efetuada', position: 3, color: '#000000', kind: 'won', meta_event: null, meta_event_whatsapp: null },
        { id: S_LOST, pipeline_id: P1, slug: 'perdido', name: 'Perdido', position: 4, color: '#000000', kind: 'lost', meta_event: null, meta_event_whatsapp: null },
        { id: S2_NEW, pipeline_id: P2, slug: 'novo-lead-2', name: 'Novo lead', position: 1, color: '#000000', kind: 'open', meta_event: null, meta_event_whatsapp: null },
      ],
      leads: [
        { id: L1, name: 'João Fictício', stage_id: S_NEW, platform: 'whatsapp', account_id: 'conta-wa', conversation_id: 'conv-1' },
        { id: L_FORM, name: 'Maria Formulário', stage_id: S_NEW, platform: 'whatsapp', account_id: 'conta-wa', conversation_id: 'form:123' },
        { id: L_IG, name: 'Carlos Direct', stage_id: S_NEW, platform: 'instagram', account_id: 'conta-ig', conversation_id: 'conv-ig' },
      ],
      tags: [
        { id: 't1', name: 'Quente', color: '#ef4444' },
        { id: 't2', name: 'Turma SP', color: '#22c55e' },
      ],
      lead_tags: [{ lead_id: L1, tag_id: 't2' }],
      message_ledger: [],
    },
    rpc: {
      lead_links: () => [],
      create_pipeline: (args) => ({ id: 'p-novo', name: args.p_name, position: 3, is_default: false }),
      create_stage: (args) => ({ id: 's-nova', pipeline_id: args.p_pipeline, name: args.p_name, kind: args.p_kind, color: args.p_color }),
    },
    ...over,
  };
}

type Ctx = McpContext & { db: ReturnType<typeof fakeDb> & McpContext['db'] };
function ctx(me: TeamMember = member(), d: FakeDbData = data()): Ctx {
  return { db: fakeDb(d) as never, me, now: NOW };
}

describe('chaves do painel', () => {
  it('lê as chaves', async () => {
    expect(await loadMcpSettings(ctx().db)).toEqual({ enabled: true, allow_write: true, allow_send: true, loaded: true });
  });

  it('na dúvida fica tudo desligado: sem linha, com erro ou com valor estranho', async () => {
    const off = { enabled: false, allow_write: false, allow_send: false };
    const empty = data();
    empty.tables.mcp_settings = [];
    expect(await loadMcpSettings(fakeDb(empty) as never)).toEqual({ ...off, loaded: false });
    expect(await loadMcpSettings(fakeDb(data({ failOn: 'mcp_settings' })) as never)).toEqual({ ...off, loaded: false });
    const odd = data({}, { enabled: 'sim', allow_write: 'sim', allow_send: 1 } as never);
    expect(await loadMcpSettings(fakeDb(odd) as never)).toEqual({ ...off, loaded: true });
  });

  it('a chave geral desligada desliga também a escrita e o envio', async () => {
    const d = data({}, { enabled: false, allow_write: true, allow_send: true });
    expect(await loadMcpSettings(fakeDb(d) as never)).toEqual({ enabled: false, allow_write: false, allow_send: false, loaded: true });
    const c = ctx(member(), d);
    await expect(moverLead(c, { id: L1, etapa: 'Agendamento' })).rejects.toThrow(/desligadas/);
    await expect(enviarMensagem(c, { id: L1, texto: 'Oi' })).rejects.toThrow(/desligado/);
    expect(c.db.writes).toEqual([]);
  });

  it('com a escrita desligada, nenhuma ferramenta de alteração grava', async () => {
    const off = () => ctx(member(), data({}, { allow_write: false, allow_send: true }));
    const calls: [string, (c: Ctx) => Promise<unknown>][] = [
      ['mover', (c) => moverLead(c, { id: L1, etapa: 'Agendamento' })],
      ['etiquetar', (c) => etiquetarLead(c, { id: L1, adicionar: ['Quente'] })],
      ['pipeline', (c) => configurarPipeline(c, { acao: 'criar', nome: 'Novo' })],
      ['etapa', (c) => configurarEtapa(c, { acao: 'criar', nome: 'Nova', pipeline: 'Vendas' })],
      ['etiqueta', (c) => configurarEtiqueta(c, { acao: 'criar', nome: 'Nova' })],
    ];
    for (const [name, call] of calls) {
      const c = off();
      await expect(call(c), name).rejects.toThrow(/desligadas/);
      expect(c.db.writes, name).toEqual([]);
      expect(c.db.log.filter((l) => l.startsWith('rpc:')), name).toEqual([]);
    }
  });
});

describe('moverLead', () => {
  it('move para etapa em andamento do mesmo pipeline', async () => {
    const c = ctx();
    const out = await moverLead(c, { id: L1, etapa: 'agendamento' });
    expect(out).toMatchObject({ alterado: true, lead: 'João Fictício', de: 'Novo lead', para: 'Agendamento', situacao: 'em andamento' });
    expect(c.db.writes).toEqual([{ table: 'leads', op: 'update', values: { stage_id: S_CALL }, filters: [['id', L1]] }]);
  });

  it('avisa quando a etapa está ligada a evento da Meta', async () => {
    const out = (await moverLead(ctx(), { id: L1, etapa: 'Agendamento' })) as { aviso?: string };
    expect(out.aviso).toMatch(/Meta/);
  });

  it('etapa que só conta com data marcada: avisa quando o card está sem data', async () => {
    const plain = (await moverLead(ctx(), { id: L1, etapa: 'Agendamento' })) as { sem_data?: string };
    expect(plain.sem_data).toBeUndefined();

    const d = data();
    d.tables.pipeline_stages = d.tables.pipeline_stages.map((s) => (s.id === S_CALL ? { ...s, needs_date: true } : s));
    const out = (await moverLead(ctx(member(), d), { id: L1, etapa: 'Agendamento' })) as { sem_data?: string };
    expect(out.sem_data).toMatch(/data marcada/);

    d.tables.leads = d.tables.leads.map((l) => (l.id === L1 ? { ...l, stage_id: S_NEW, call_at: '2027-01-05T13:00:00Z' } : l));
    const dated = (await moverLead(ctx(member(), d), { id: L1, etapa: 'Agendamento' })) as { sem_data?: string };
    expect(dated.sem_data).toBeUndefined();
  });

  it('venda exige valor, e nada é gravado sem ele; 0 vale, e valor já no card também', async () => {
    const c = ctx();
    await expect(moverLead(c, { id: L1, etapa: 'Compra', motivo: 'Indicação' })).rejects.toThrow(/precisa do valor/);
    await expect(
      moverLead(ctx(member({ role: 'member', can_view_results: false })), { id: L1, etapa: 'Compra', motivo: 'Indicação' }),
    ).rejects.toThrow(/pela tela do CRM/);
    expect(c.db.writes).toEqual([]);

    await moverLead(c, { id: L1, etapa: 'Compra', motivo: 'Cortesia', valor: 0 });
    expect(c.db.writes[0].values).toMatchObject({ stage_id: S_WON, deal_value: 0 });

    const d = data();
    d.tables.leads = d.tables.leads.map((l) => (l.id === L1 ? { ...l, deal_value: 750 } : l));
    const has = ctx(member(), d);
    await moverLead(has, { id: L1, etapa: 'Compra', motivo: 'Indicação' });
    expect(has.db.writes[0].values).toEqual({ stage_id: S_WON, closed_reason: 'Indicação' });
  });

  it('ganho e perda exigem motivo, e nada é gravado sem ele', async () => {
    const c = ctx();
    await expect(moverLead(c, { id: L1, etapa: 'Compra' })).rejects.toThrow(/informe o motivo/);
    await expect(moverLead(c, { id: L1, etapa: 'Perdido', motivo: '   ' })).rejects.toThrow(/informe o motivo/);
    expect(c.db.writes).toEqual([]);
  });

  it('ganho grava motivo e valor', async () => {
    const c = ctx();
    const out = await moverLead(c, { id: L1, etapa: 'Compra efetuada', motivo: 'Indicação', valor: 6700.456 });
    expect(out).toMatchObject({ para: 'Compra efetuada', situacao: 'ganho', motivo: 'Indicação', valor: 6700.46 });
    expect(c.db.writes[0].values).toEqual({ stage_id: S_WON, closed_reason: 'Indicação', deal_value: 6700.46 });
  });

  it('valor só no ganho, não negativo, e só para quem vê valores', async () => {
    await expect(moverLead(ctx(), { id: L1, etapa: 'Agendamento', valor: 10 })).rejects.toThrow(/etapa de ganho/);
    await expect(moverLead(ctx(), { id: L1, etapa: 'Compra', motivo: 'x', valor: -1 })).rejects.toThrow(/igual ou maior que zero/);
    const noValues = member({ role: 'member', can_view_results: false });
    await expect(moverLead(ctx(noValues), { id: L1, etapa: 'Compra', motivo: 'x', valor: 10 })).rejects.toThrow(/valores em R\$/);
  });

  it('sem a permissão de mover é recusado antes de qualquer consulta ao lead', async () => {
    const c = ctx(member({ role: 'member', can_move_leads: false }));
    await expect(moverLead(c, { id: L1, etapa: 'Agendamento' })).rejects.toThrow(/permissão para mover/);
    expect(c.db.writes).toEqual([]);
    expect(c.db.log.some((l) => l.startsWith('leads:'))).toBe(false);
  });

  it('lead que o banco não devolve é tratado como inexistente', async () => {
    const d = data();
    d.tables.leads = [];
    await expect(moverLead(ctx(member(), d), { id: L1, etapa: 'Agendamento' })).rejects.toThrow('Lead não encontrado, ou você não tem acesso a ele.');
  });

  it('quando o banco não grava (regra de acesso), o retorno não finge sucesso', async () => {
    const c = ctx(member(), data({ denyWrites: ['leads'] }));
    await expect(moverLead(c, { id: L1, etapa: 'Agendamento' })).rejects.toThrow(/não foi movido/);
  });

  it('a recusa do banco chega com o texto dele', async () => {
    const d = data({ failWritesOn: 'leads', failWith: { code: '42501', message: 'Você não tem permissão para mover leads de etapa.' } });
    await expect(moverLead(ctx(member(), d), { id: L1, etapa: 'Agendamento' })).rejects.toThrow('Você não tem permissão para mover leads de etapa.');
  });

  it('erro de RLS em inglês vira texto genérico, e erro desconhecido não vaza', async () => {
    const rls = data({ failWritesOn: 'leads', failWith: { code: '42501', message: 'new row violates row-level security policy for table "leads"' } });
    await expect(moverLead(ctx(member(), rls), { id: L1, etapa: 'Agendamento' })).rejects.toThrow('Seu acesso não permite esta ação.');
    const odd = data({ failWritesOn: 'leads', failWith: { code: 'XX000', message: 'segredo interno' } });
    const err = await moverLead(ctx(member(), odd), { id: L1, etapa: 'Agendamento' }).catch((e: Error) => e);
    expect((err as Error).message).toBe('Não foi possível mover o lead.');
  });

  it('etapa de outro pipeline só com o pipeline informado; nome ambíguo ou inexistente é erro', async () => {
    const c = ctx();
    const out = await moverLead(c, { id: L1, etapa: 'Novo lead', pipeline: 'pos-venda' });
    expect(out).toMatchObject({ alterado: true, para: 'Novo lead', pipeline: 'Pós-venda' });
    expect(c.db.writes[0].values).toEqual({ stage_id: S2_NEW });
    await expect(moverLead(ctx(), { id: L1, etapa: 'inexistente' })).rejects.toThrow(/Não achei a etapa "inexistente". Existem: Novo lead, Agendamento/);
    await expect(moverLead(ctx(), { id: L1, etapa: 'e' })).rejects.toThrow(/mais de um resultado/);
    await expect(moverLead(ctx(), { id: L1, etapa: 'Agendamento', pipeline: 'xyz' })).rejects.toThrow(/Não achei o pipeline/);
  });

  it('mesma etapa não grava nada', async () => {
    const c = ctx();
    expect(await moverLead(c, { id: L1, etapa: 'Novo lead' })).toMatchObject({ alterado: false });
    expect(c.db.writes).toEqual([]);
  });

  it('id inválido é recusado', async () => {
    await expect(moverLead(ctx(), { id: 'abc', etapa: 'Agendamento' })).rejects.toThrow(/id do lead/);
  });
});

describe('etiquetarLead', () => {
  it('adiciona e remove pelo nome, sem ligar para caixa e acento', async () => {
    const c = ctx();
    const out = await etiquetarLead(c, { id: L1, adicionar: ['quente'], remover: ['turma sp'] });
    expect(out).toEqual({ lead: 'João Fictício', etiquetas_agora: ['Quente'] });
    expect(c.db.writes.map((w) => `${w.op}:${w.table}`)).toEqual(['upsert:lead_tags', 'delete:lead_tags']);
  });

  it('etiqueta que não existe não é criada sem pedir', async () => {
    const c = ctx();
    await expect(etiquetarLead(c, { id: L1, adicionar: ['VIP'] })).rejects.toThrow(/não existe. Existem: Quente, Turma SP/);
    expect(c.db.writes).toEqual([]);
  });

  it('cria quando pedido e avisa o que criou', async () => {
    const c = ctx();
    const out = (await etiquetarLead(c, { id: L1, adicionar: ['VIP'], criar_se_nao_existir: true })) as { etiquetas_criadas: string[]; etiquetas_agora: string[] };
    expect(out.etiquetas_criadas).toEqual(['VIP']);
    expect(out.etiquetas_agora.sort()).toEqual(['Turma SP', 'VIP']);
    expect(c.db.writes[0]).toMatchObject({ table: 'tags', op: 'insert' });
  });

  it('sem nada para fazer, ou com etiqueta a remover que não existe, é erro', async () => {
    await expect(etiquetarLead(ctx(), { id: L1 })).rejects.toThrow(/quais etiquetas/);
    await expect(etiquetarLead(ctx(), { id: L1, remover: ['nada'] })).rejects.toThrow(/não existe/);
  });

  it('lead fora do alcance não é etiquetado', async () => {
    const d = data();
    d.tables.leads = [];
    const c = ctx(member(), d);
    await expect(etiquetarLead(c, { id: L1, adicionar: ['Quente'] })).rejects.toThrow(/não encontrado/);
    expect(c.db.writes).toEqual([]);
  });
});

describe('configurarPipeline', () => {
  it('cria pelo banco e mostra as etapas', async () => {
    const c = ctx();
    const out = await configurarPipeline(c, { acao: 'criar', nome: '  Particular   BH ' });
    expect(out).toMatchObject({ criado: true, pipeline: 'Particular BH' });
    expect(c.db.log).toContain('rpc:create_pipeline');
  });

  it('renomeia um pipeline existente', async () => {
    const c = ctx();
    expect(await configurarPipeline(c, { acao: 'renomear', nome: 'pos', novo_nome: 'Retorno' })).toEqual({ renomeado: true, de: 'Pós-venda', para: 'Retorno' });
    expect(c.db.writes).toEqual([{ table: 'pipelines', op: 'update', values: { name: 'Retorno' }, filters: [['id', P2]] }]);
  });

  it('só administrador, e a recusa vem antes de chamar o banco', async () => {
    const c = ctx(member({ role: 'member' }));
    await expect(configurarPipeline(c, { acao: 'criar', nome: 'X' })).rejects.toThrow(/Só um administrador/);
    expect(c.db.log.filter((l) => l.startsWith('rpc:'))).toEqual([]);
  });

  it('nome vazio, longo demais ou repetido', async () => {
    await expect(configurarPipeline(ctx(), { acao: 'criar', nome: '  ' })).rejects.toThrow(/Informe o nome/);
    await expect(configurarPipeline(ctx(), { acao: 'criar', nome: 'x'.repeat(41) })).rejects.toThrow(/até 40/);
    const dup = data({ failOn: 'create_pipeline', failWith: { code: '23505', message: 'duplicate key' } });
    await expect(configurarPipeline(ctx(member(), dup), { acao: 'criar', nome: 'Vendas' })).rejects.toThrow('Já existe um pipeline chamado "Vendas".');
  });

  it('a regra do banco chega com o texto dele', async () => {
    const d = data({ failWritesOn: 'pipelines', failWith: { code: 'P0001', message: 'O pipeline padrão não pode mudar.' } });
    await expect(configurarPipeline(ctx(member(), d), { acao: 'renomear', nome: 'Vendas', novo_nome: 'Y' })).rejects.toThrow('O pipeline padrão não pode mudar.');
  });
});

describe('configurarEtapa', () => {
  it('cria no pipeline informado, com tipo e cor', async () => {
    const calls: unknown[] = [];
    const d = data();
    d.rpc!.create_stage = (args) => {
      calls.push(args);
      return { id: 's-nova', name: args.p_name, kind: args.p_kind };
    };
    const out = await configurarEtapa(ctx(member(), d), { acao: 'criar', nome: 'Proposta', pipeline: 'Vendas', tipo: 'em_andamento', cor: '#3B82F6' });
    expect(out).toEqual({ criada: true, etapa: 'Proposta', tipo: 'em andamento', pipeline: 'Vendas' });
    expect(calls).toEqual([{ p_name: 'Proposta', p_color: '#3b82f6', p_kind: 'open', p_pipeline: P1 }]);
  });

  it('com mais de um pipeline, exige dizer qual', async () => {
    await expect(configurarEtapa(ctx(), { acao: 'criar', nome: 'Proposta' })).rejects.toThrow(/diga em qual. Existem: Vendas, Pós-venda/);
  });

  it('renomeia e troca a cor', async () => {
    const c = ctx();
    expect(await configurarEtapa(c, { acao: 'renomear', nome: 'Agendamento', pipeline: 'Vendas', novo_nome: 'Call marcada' })).toMatchObject({ renomeada: true, de: 'Agendamento', para: 'Call marcada' });
    expect(await configurarEtapa(c, { acao: 'mudar_cor', nome: 'Perdido', pipeline: 'Vendas', cor: '#111111' })).toMatchObject({ cor_alterada: true, cor: '#111111' });
    await expect(configurarEtapa(ctx(), { acao: 'mudar_cor', nome: 'Perdido', pipeline: 'Vendas', cor: 'vermelho' })).rejects.toThrow(/hexadecimal/);
    await expect(configurarEtapa(ctx(), { acao: 'mudar_cor', nome: 'Perdido', pipeline: 'Vendas' })).rejects.toThrow(/Informe a cor/);
  });

  it('só administrador', async () => {
    await expect(configurarEtapa(ctx(member({ role: 'member' })), { acao: 'criar', nome: 'X', pipeline: 'Vendas' })).rejects.toThrow(/Só um administrador/);
  });

  it('gravação que não atinge linha não finge sucesso', async () => {
    const c = ctx(member(), data({ denyWrites: ['pipeline_stages'] }));
    await expect(configurarEtapa(c, { acao: 'renomear', nome: 'Agendamento', pipeline: 'Vendas', novo_nome: 'Z' })).rejects.toThrow(/não foi alterada/);
  });
});

describe('configurarEtiqueta', () => {
  it('cria, renomeia e troca a cor', async () => {
    const c = ctx(member({ role: 'member' }));
    expect(await configurarEtiqueta(c, { acao: 'criar', nome: 'VIP', cor: '#000000' })).toEqual({ criada: true, etiqueta: 'VIP', cor: '#000000' });
    expect(await configurarEtiqueta(c, { acao: 'renomear', nome: 'quente', novo_nome: 'Muito quente' })).toEqual({ renomeada: true, de: 'Quente', para: 'Muito quente' });
    expect(await configurarEtiqueta(c, { acao: 'mudar_cor', nome: 'Turma SP', cor: '#abcdef' })).toMatchObject({ cor_alterada: true });
  });

  it('nome repetido e etiqueta inexistente', async () => {
    const dup = data({ failWritesOn: 'tags', failWith: { code: '23505', message: 'duplicate' } });
    await expect(configurarEtiqueta(ctx(member(), dup), { acao: 'criar', nome: 'Quente' })).rejects.toThrow('A etiqueta "Quente" já existe.');
    await expect(configurarEtiqueta(ctx(member(), dup), { acao: 'renomear', nome: 'Quente', novo_nome: 'Turma SP' })).rejects.toThrow('Já existe uma etiqueta com esse nome.');
    await expect(configurarEtiqueta(ctx(), { acao: 'renomear', nome: 'nada', novo_nome: 'x' })).rejects.toThrow(/não existe. Existem: Quente, Turma SP/);
  });
});

describe('enviarMensagem', () => {
  let upstream: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    process.env.ZERNIO_API_KEY = 'zrk_fake';
    upstream = vi.fn(async () => Response.json({ data: { messageId: 'wamid.FAKE' } }));
    vi.stubGlobal('fetch', upstream);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('envia o texto para a conversa do lead e registra no livro-caixa', async () => {
    const c = ctx();
    const out = await enviarMensagem(c, { id: L1, texto: '  Olá, tudo bem?  ' });
    expect(out).toEqual({ enviada: true, para: 'João Fictício', canal: 'WhatsApp', caracteres: 14 });
    expect(upstream).toHaveBeenCalledTimes(1);
    const [url, init] = upstream.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/v1/inbox/conversations/conv-1/messages');
    expect(JSON.parse(String(init.body))).toEqual({ accountId: 'conta-wa', message: 'Olá, tudo bem?' });
    expect(c.db.writes.some((w) => w.table === 'message_ledger' && w.op === 'upsert')).toBe(true);
  });

  it('com a chave de envio desligada, nada sai (mesmo com a de escrita ligada)', async () => {
    const c = ctx(member(), data({}, { allow_write: true, allow_send: false }));
    await expect(enviarMensagem(c, { id: L1, texto: 'Oi' })).rejects.toThrow(/envio de mensagens pelo assistente está desligado/);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('a chave de envio vale sozinha: escrita desligada não bloqueia nem libera o envio', async () => {
    const c = ctx(member(), data({}, { allow_write: false, allow_send: true }));
    expect(await enviarMensagem(c, { id: L1, texto: 'Oi' })).toMatchObject({ enviada: true });
  });

  it('sem a permissão de enviar, nada sai', async () => {
    const c = ctx(member({ role: 'member', can_send_messages: false }));
    await expect(enviarMensagem(c, { id: L1, texto: 'Oi' })).rejects.toThrow(/permissão para enviar/);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('canal bloqueado, lead fora do alcance e lead só de formulário: nada sai', async () => {
    const noIg = ctx(member({ role: 'member', can_see_instagram: false }));
    await expect(enviarMensagem(noIg, { id: L_IG, texto: 'Oi' })).rejects.toThrow(/acesso a este canal/);
    const d = data();
    d.tables.leads = [];
    await expect(enviarMensagem(ctx(member(), d), { id: L1, texto: 'Oi' })).rejects.toThrow(/não encontrado/);
    await expect(enviarMensagem(ctx(), { id: L_FORM, texto: 'Oi' })).rejects.toThrow(/só preencheu o formulário/);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('segundo negócio da pessoa: a mensagem sai pela conversa dela, no mesmo canal', async () => {
    const d = data({ rpc: { lead_links: () => [
      { lead_id: L1, account_id: 'conta-ig', conversation_id: 'direct', platform: 'instagram' },
      { lead_id: L1, account_id: 'conta-wa', conversation_id: 'conv-9', platform: 'whatsapp' },
    ] } });
    d.tables.leads[0] = { ...d.tables.leads[0], conversation_id: `deal:${L1}` };
    expect(await enviarMensagem(ctx(member(), d), { id: L1, texto: 'Oi' })).toMatchObject({ enviada: true });
    expect((upstream.mock.calls[0] as [string])[0]).toContain('/v1/inbox/conversations/conv-9/messages');
  });

  it('texto vazio ou longo demais não sai', async () => {
    await expect(enviarMensagem(ctx(), { id: L1, texto: '   ' })).rejects.toThrow(/Escreva o texto/);
    await expect(enviarMensagem(ctx(), { id: L1, texto: 'x'.repeat(4097) })).rejects.toThrow(/até 4096/);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('sem a chave da Zernio no servidor, avisa e não tenta', async () => {
    delete process.env.ZERNIO_API_KEY;
    await expect(enviarMensagem(ctx(), { id: L1, texto: 'Oi' })).rejects.toThrow(/falta a chave da Zernio/);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('recusa da Zernio vira erro claro, sem registrar envio', async () => {
    upstream.mockResolvedValueOnce(Response.json({ error: 'Outside the 24 hour window', code: 'window_closed' }, { status: 400 }));
    const c = ctx();
    await expect(enviarMensagem(c, { id: L1, texto: 'Oi' })).rejects.toThrow(/não foi enviada: Outside the 24 hour window.*janela de 24 horas/);
    expect(c.db.writes.some((w) => w.table === 'message_ledger')).toBe(false);
  });

  it('limite da Zernio vira a explicação em português', async () => {
    upstream.mockResolvedValueOnce(Response.json({ code: 'message_allowance_exceeded' }, { status: 429 }));
    await expect(enviarMensagem(ctx(), { id: L1, texto: 'Oi' })).rejects.toThrow(/limite mensal de mensagens da Zernio/);
  });

  it('tempo esgotado avisa para conferir antes de repetir', async () => {
    upstream.mockResolvedValueOnce(Response.json({ code: 'upstream_timeout' }, { status: 504 }));
    await expect(enviarMensagem(ctx(), { id: L1, texto: 'Oi' })).rejects.toThrow(/confira a conversa no CRM antes de tentar de novo/);
  });

  it('o destinatário vem do lead, nunca de um número digitado', async () => {
    await enviarMensagem(ctx(), { id: L1, texto: 'Oi', telefone: '5511999999999', accountId: 'outra' } as never);
    const [, init] = upstream.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ accountId: 'conta-wa', message: 'Oi' });
  });
});
