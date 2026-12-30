import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import type { TeamMember } from '@/lib/crm-types';
import {
  McpToolError,
  buscarLeads,
  leadsQuePrecisamDeAtencao,
  loadMember,
  metasDoMes,
  norm,
  resultadosDoPeriodo,
  verLead,
  visaoGeral,
  type McpContext,
} from '@/lib/mcp/tools';
import { fakeDb, type FakeDbData } from './helpers/fake-db';

// Dados fictícios. Nenhum nome, telefone ou id é de pessoa real.
const NOW = new Date('2026-12-21T15:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString();

const P1 = 'p1';
const S_NEW = '11111111-1111-4111-8111-111111111111';
const S_CALL = '22222222-2222-4222-8222-222222222222';
const S_WON = '33333333-3333-4333-8333-333333333333';
const S_LOST = '44444444-4444-4444-8444-444444444444';
const ANA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BIA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const L1 = '10000000-0000-4000-8000-000000000001';
const L2 = '10000000-0000-4000-8000-000000000002';
const L3 = '10000000-0000-4000-8000-000000000003';
const L4 = '10000000-0000-4000-8000-000000000004';

const member = (over: Partial<TeamMember> = {}): TeamMember => ({
  user_id: ANA,
  email: 'ana@exemplo.test',
  role: 'member',
  approved: true,
  created_at: hoursAgo(1000),
  full_name: 'Ana Teste',
  job_title: 'Atendente',
  only_own_leads: false,
  can_send_messages: true,
  can_move_leads: true,
  can_view_results: true,
  can_see_whatsapp: true,
  can_see_instagram: true,
  ...over,
});

const lead = (over: Record<string, unknown>) => ({
  name: 'Lead',
  phone: null,
  username: null,
  platform: 'whatsapp',
  stage_id: S_NEW,
  owner_id: null,
  source: {},
  form_answers: {},
  deal_value: null,
  closed_reason: null,
  call_at: null,
  date_type_id: null,
  next_action: null,
  next_action_at: null,
  last_message_at: null,
  last_direction: null,
  last_message: null,
  first_inbound_at: null,
  first_reply_at: null,
  stage_changed_at: hoursAgo(50),
  created_at: hoursAgo(100),
  ...over,
});

function data(over: Partial<FakeDbData> = {}): FakeDbData {
  return {
    tables: {
      team_members: [member(), member({ user_id: BIA, email: 'bia@exemplo.test', full_name: 'Bia Exemplo' })] as never,
      pipelines: [{ id: P1, name: 'Vendas', position: 1, is_default: true }],
      pipeline_stages: [
        { id: S_NEW, pipeline_id: P1, slug: 'novo-lead', name: 'Novo lead', position: 1, color: '#000', kind: 'open' },
        { id: S_CALL, pipeline_id: P1, slug: 'call', name: 'Call agendada', position: 2, color: '#000', kind: 'open' },
        { id: S_WON, pipeline_id: P1, slug: 'ganho', name: 'Matriculado', position: 3, color: '#000', kind: 'won' },
        { id: S_LOST, pipeline_id: P1, slug: 'perdido', name: 'Perdido', position: 4, color: '#000', kind: 'lost' },
      ],
      lead_date_types: [{ id: 'dt1', name: 'Call', date_only: false, position: 1 }],
      tags: [
        { id: 't1', name: 'Quente', color: '#f00' },
        { id: 't2', name: 'Turma SP', color: '#0f0' },
      ],
      lead_tags: [
        { lead_id: L1, tag_id: 't1' },
        { lead_id: L2, tag_id: 't2' },
      ],
      leads: [
        lead({
          id: L1,
          name: 'João Fictício',
          phone: '5511900000001',
          owner_id: ANA,
          deal_value: 1500,
          last_message_at: hoursAgo(30),
          last_direction: 'incoming',
          source: { campaignName: 'Campanha Alfa' },
          form_answers: { cidade: 'Recife' },
          last_message: 'Quero saber o preço',
        }),
        lead({
          id: L2,
          name: 'Maria Inventada',
          username: 'maria.inventada',
          platform: 'instagram',
          stage_id: S_CALL,
          owner_id: BIA,
          deal_value: 2000,
          last_message_at: hoursAgo(72),
          last_direction: 'outgoing',
          next_action: 'Ligar',
          next_action_at: hoursAgo(5),
        }),
        lead({ id: L3, name: 'Carlos Exemplo', phone: '5585900000003', stage_id: S_WON, owner_id: ANA, deal_value: 6700, closed_reason: 'Fechou' }),
        lead({ id: L4, name: 'Dora Modelo', phone: '5511900000004', last_message_at: hoursAgo(0.2), last_direction: 'incoming' }),
      ],
      lead_notes: [{ lead_id: L1, body: 'Prefere contato à tarde', author_id: ANA, created_at: hoursAgo(10) }],
      lead_events: [
        { lead_id: L1, kind: 'stage_change', from_stage_id: null, to_stage_id: S_NEW, reason: null, created_at: hoursAgo(100), user_id: null },
      ],
      crm_goals: [
        { id: 'g1', month: '2026-12-01', kind: 'revenue', owner_id: null, target: 20000, name: 'Faturamento', stage_id: null },
        { id: 'g2', month: '2026-12-01', kind: 'enrollments', owner_id: ANA, target: 4, name: 'Agendamentos', stage_id: S_CALL },
      ],
    },
    rpc: {
      lead_links: () => [],
      crm_goal_progress: () => ({
        won: 1,
        won_value: 6700,
        open_count: 3,
        open_value: 3500,
        by_owner: [{ owner_id: ANA, won: 1, won_value: 6700, open_value: 1500 }],
        by_stage: [{ stage_id: S_CALL, owner_id: ANA, count: 3, value: 0 }],
      }),
      crm_metrics: (args) => ({
        kpis: {
          leads: 4,
          open_now: 3,
          won: 1,
          won_value: 6700,
          won_without_value: 0,
          open_value: 3500,
          open_with_value: 2,
          avg_ticket: 6700,
          avg_days_to_close: 3,
          lost: 0,
          cohort_won: 1,
          cohort_lost: 0,
        },
        by_bucket: [],
        by_source: [{ campaign: 'Campanha Alfa', leads: 2, won: 1, lost: 0, won_value: 6700 }],
        by_owner: [{ owner: 'ana@exemplo.test', leads: 2, won: 1, lost: 0, won_value: 6700 }],
        funnel: [{ slug: 'novo-lead', name: 'Novo lead', color: '#000', kind: 'open', reached: 4 }],
        stage_time: [],
        loss_reasons: [{ reason: 'Preço', n: 2 }],
        loss_stages: [],
        win_reasons: [],
        response: {
          leads: 4,
          measured: 3,
          with_inbound: 3,
          answered: 2,
          unanswered: 1,
          avg_secs: 5400,
          median_secs: 600,
          within_5m: 1,
          within_1h: 1,
          within_24h: 0,
          over_24h: 0,
          engaged: 1,
        },
        _args: args,
      }),
    },
    ...over,
  };
}

function ctx(me: TeamMember = member(), d: FakeDbData = data()): McpContext & { db: ReturnType<typeof fakeDb> & SupabaseClient } {
  return { db: fakeDb(d) as never, me, now: NOW };
}

describe('loadMember', () => {
  it('devolve a pessoa aprovada', async () => {
    const me = await loadMember(fakeDb(data()) as never, ANA);
    expect(me.full_name).toBe('Ana Teste');
  });

  it('recusa quem não está na equipe ou não foi aprovado', async () => {
    await expect(loadMember(fakeDb(data()) as never, 'outro')).rejects.toBeInstanceOf(McpToolError);
    const d = data();
    d.tables.team_members = [member({ approved: false })] as never;
    await expect(loadMember(fakeDb(d) as never, ANA)).rejects.toThrow(/aprovado/);
  });

  it('erro do banco vira mensagem sem detalhe interno', async () => {
    await expect(loadMember(fakeDb(data({ failOn: 'team_members' })) as never, ANA)).rejects.toThrow('Não foi possível ler o seu acesso.');
  });
});

describe('visaoGeral', () => {
  it('conta os leads por etapa e soma o valor', async () => {
    const out = (await visaoGeral(ctx())) as { total_de_leads: number; pipelines: { nome: string; etapas: Record<string, unknown>[] }[]; voce: { nome: string; acesso: string } };
    expect(out.voce).toMatchObject({ nome: 'Ana Teste', acesso: 'membro' });
    expect(out.total_de_leads).toBe(4);
    const etapas = out.pipelines[0].etapas;
    expect(etapas[0]).toMatchObject({ nome: 'Novo lead', tipo: 'em andamento', leads: 2, valor_total: 1500 });
    expect(etapas[2]).toMatchObject({ nome: 'Matriculado', tipo: 'ganho', leads: 1, valor_total: 6700 });
    expect(etapas[3]).toMatchObject({ nome: 'Perdido', leads: 0 });
  });

  it('quem não vê o Dashboard não recebe valor nenhum', async () => {
    const out = await visaoGeral(ctx(member({ can_view_results: false })));
    expect(JSON.stringify(out)).not.toContain('valor');
    expect(JSON.stringify(out)).toContain('sem Dashboard');
  });

  it('nunca pede todas as colunas nem o texto da última mensagem na lista', async () => {
    const c = ctx();
    await visaoGeral(c);
    const leadSelects = c.db.log.filter((l) => l.startsWith('leads:'));
    expect(leadSelects.length).toBeGreaterThan(0);
    for (const s of leadSelects) {
      expect(s).not.toContain('*');
      expect(s).not.toMatch(/\blast_message\b(?!_at)/);
    }
  });
});

describe('buscarLeads', () => {
  it('sem filtro devolve os de atividade mais recente primeiro', async () => {
    const out = (await buscarLeads(ctx(), {})) as { encontrados: number; leads: { nome: string }[] };
    expect(out.encontrados).toBe(4);
    expect(out.leads[0].nome).toBe('Dora Modelo');
  });

  it('busca por nome, telefone, campanha, etiqueta e resposta do formulário', async () => {
    const names = async (texto: string) => ((await buscarLeads(ctx(), { texto })) as { leads: { nome: string }[] }).leads.map((l) => l.nome);
    expect(await names('joão')).toEqual(['João Fictício']);
    expect(await names('0000003')).toEqual(['Carlos Exemplo']);
    expect(await names('alfa')).toEqual(['João Fictício']);
    expect(await names('quente')).toEqual(['João Fictício']);
    expect(await names('recife')).toEqual(['João Fictício']);
    expect(await names('ninguém assim')).toEqual([]);
  });

  it('filtra por situação, etapa, responsável, etiqueta e canal, sem ligar para acento', async () => {
    const ids = async (args: Parameters<typeof buscarLeads>[1]) => ((await buscarLeads(ctx(), args)) as { leads: { id: string }[] }).leads.map((l) => l.id).sort();
    expect(await ids({ situacao: 'ganho' })).toEqual([L3]);
    expect(await ids({ etapa: 'call' })).toEqual([L2]);
    expect(await ids({ responsavel: 'BIA' })).toEqual([L2]);
    expect(await ids({ responsavel: 'sem' })).toEqual([L4]);
    expect(await ids({ etiqueta: 'turma' })).toEqual([L2]);
    expect(await ids({ canal: 'instagram' })).toEqual([L2]);
    expect(await ids({ pipeline: 'véndas' })).toEqual([L1, L2, L3, L4]);
    expect(await ids({ pipeline: 'outro' })).toEqual([]);
  });

  it('respeita o limite (1 a 50) e informa o total', async () => {
    const out = (await buscarLeads(ctx(), { limite: 2 })) as { encontrados: number; mostrando: number; leads: unknown[] };
    expect(out).toMatchObject({ encontrados: 4, mostrando: 2 });
    expect(out.leads).toHaveLength(2);
    const big = (await buscarLeads(ctx(), { limite: 9999 })) as { leads: unknown[] };
    expect(big.leads).toHaveLength(4);
  });

  it('mostra contato, canal, alerta do Radar e esconde o valor de quem não pode ver', async () => {
    const out = (await buscarLeads(ctx(), { texto: 'joão' })) as { leads: Record<string, unknown>[] };
    expect(out.leads[0]).toMatchObject({
      contato: '+55 11 90000-0001',
      canal: 'WhatsApp',
      etapa: 'Novo lead',
      situacao: 'em andamento',
      responsavel: 'Ana Teste',
      etiquetas: ['Quente'],
      valor: 1500,
      alerta: 'Espera há 1 d',
      campanha: 'Campanha Alfa',
    });
    expect(out.leads[0]).not.toHaveProperty('pipeline'); // um pipeline só: não polui a resposta
    const hidden = (await buscarLeads(ctx(member({ can_view_results: false })), { texto: 'joão' })) as { leads: Record<string, unknown>[] };
    expect(hidden.leads[0]).not.toHaveProperty('valor');
    const ig = (await buscarLeads(ctx(), { canal: 'instagram' })) as { leads: Record<string, unknown>[] };
    expect(ig.leads[0]).toMatchObject({ contato: '@maria.inventada', canal: 'Instagram' });
  });

  it('só devolve o que o banco entregou (RLS): quem vê só os próprios leads não acha os dos outros', async () => {
    const d = data();
    d.tables.leads = d.tables.leads.filter((l) => l.owner_id === ANA);
    const out = (await buscarLeads(ctx(member({ only_own_leads: true }), d), {})) as { encontrados: number; leads: { id: string }[] };
    expect(out.leads.map((l) => l.id).sort()).toEqual([L1, L3]);
  });
});

describe('verLead', () => {
  it('traz detalhes, notas, histórico, origem e respostas do formulário', async () => {
    const out = (await verLead(ctx(), { id: L1 })) as Record<string, unknown>;
    expect(out).toMatchObject({
      nome: 'João Fictício',
      previa_da_ultima_mensagem: 'Quero saber o preço',
      origem: { campanha: 'Campanha Alfa' },
      respostas: { cidade: 'Recife' },
    });
    expect((out.notas as { texto: string; quem: string }[])[0]).toMatchObject({ texto: 'Prefere contato à tarde', quem: 'Ana Teste' });
    expect((out.historico as { o_que: string }[])[0].o_que).toBe('Etapa: início → Novo lead');
  });

  it('mostra os outros negócios da mesma pessoa e a conversa que está em um deles', async () => {
    const d = data();
    const one = d.tables.leads.find((l) => l.id === L1)!;
    const deal = { ...one, id: '10000000-0000-4000-8000-0000000000d1', person_id: 'p1', conversation_id: 'deal:x', stage_id: S_CALL };
    d.tables.leads = [{ ...one, person_id: 'p1' }, deal, { ...one, id: '10000000-0000-4000-8000-0000000000d2', person_id: 'p2' }];
    d.rpc!.flow_robot_paused = () => null;
    d.rpc!.lead_links = () => [{ lead_id: deal.id, account_id: 'conta-wa', conversation_id: 'c1', platform: 'whatsapp' }];
    const out = (await verLead(ctx(member(), d), { id: deal.id })) as Record<string, unknown>;
    expect(out.outros_negocios_da_pessoa).toMatchObject([{ id: L1, etapa: 'Novo lead', situacao: 'em andamento' }]);
    expect(out.conversas).toEqual(['WhatsApp']);
  });

  it('id inválido é recusado antes de consultar o banco', async () => {
    const c = ctx();
    await expect(verLead(c, { id: "1' or '1'='1" })).rejects.toThrow(/id do lead/);
    expect(c.db.log).toEqual([]);
  });

  it('lead que o banco não devolve (de outra pessoa ou inexistente) dá a mesma resposta', async () => {
    const d = data();
    d.tables.leads = d.tables.leads.filter((l) => l.id !== L2);
    await expect(verLead(ctx(member({ only_own_leads: true }), d), { id: L2 })).rejects.toThrow('Lead não encontrado, ou você não tem acesso a ele.');
    await expect(verLead(ctx(), { id: '10000000-0000-4000-8000-00000000ffff' })).rejects.toThrow('Lead não encontrado, ou você não tem acesso a ele.');
  });
});

describe('leadsQuePrecisamDeAtencao', () => {
  it('separa esperando, esfriando, críticos e ações atrasadas, só em etapas em andamento', async () => {
    const out = (await leadsQuePrecisamDeAtencao(ctx(), {})) as {
      resumo: Record<string, number>;
      criticos: { id: string }[];
      esperando_resposta: { id: string }[];
      esfriando: { id: string }[];
      acoes_atrasadas: { id: string }[];
    };
    expect(out.resumo).toEqual({ esperando_resposta: 1, esfriando: 1, criticos: 1, acoes_atrasadas: 1 });
    expect(out.esperando_resposta.map((l) => l.id)).toEqual([L1]); // 30 h esperando (crítico); 12 min não entra
    expect(out.criticos.map((l) => l.id)).toEqual([L1]);
    expect(out.esfriando.map((l) => l.id)).toEqual([L2]); // 3 dias sem retorno
    expect(out.acoes_atrasadas.map((l) => l.id)).toEqual([L2]);
  });

  it('o tipo escolhe um grupo só', async () => {
    const out = (await leadsQuePrecisamDeAtencao(ctx(), { tipo: 'esfriando' })) as Record<string, unknown>;
    expect(out).toHaveProperty('esfriando');
    expect(out).not.toHaveProperty('criticos');
    expect(out).not.toHaveProperty('esperando_resposta');
  });
});

describe('metasDoMes', () => {
  it('calcula realizado, percentual e projeção de cada meta', async () => {
    const out = (await metasDoMes(ctx())) as { mes: string; metas: Record<string, unknown>[] };
    expect(out.mes).toBe('dezembro de 2026');
    expect(out.metas[0]).toMatchObject({ nome: 'Faturamento', de_quem: 'Empresa', meta: 20000, realizado: 6700, percentual: 34, falta: 13300, batida: false });
    expect(out.metas[1]).toMatchObject({ nome: 'Agendamentos', de_quem: 'Ana Teste', medida: 'quantidade de leads', meta: 4, realizado: 3, percentual: 75 });
    expect(String(out.metas[1].conta)).toContain('Call agendada');
  });

  it('sem acesso ao Dashboard é recusado antes de consultar', async () => {
    const c = ctx(member({ can_view_results: false }));
    await expect(metasDoMes(c)).rejects.toThrow(/Dashboard/);
    expect(c.db.log).toEqual([]);
  });

  it('administrador ignora a restrição', async () => {
    const out = (await metasDoMes(ctx(member({ role: 'admin', can_view_results: false })))) as { metas: unknown[] };
    expect(out.metas).toHaveLength(2);
  });

  it('mês sem metas avisa em vez de inventar', async () => {
    const d = data();
    d.tables.crm_goals = [];
    const out = (await metasDoMes(ctx(member(), d))) as { aviso: string };
    expect(out.aviso).toBe('Nenhuma meta definida para este mês.');
  });
});

describe('resultadosDoPeriodo', () => {
  it('traz os números, o funil, a primeira resposta e troca o e-mail do responsável pelo nome', async () => {
    const out = (await resultadosDoPeriodo(ctx(), {})) as {
      periodo: string;
      numeros: Record<string, unknown>;
      funil: unknown[];
      primeira_resposta: Record<string, unknown>;
      responsaveis: { responsavel: string }[];
      motivos_de_perda: unknown[];
    };
    expect(out.periodo).toBe('30 dias');
    expect(out.numeros).toMatchObject({ leads_novos: 4, ganhos: 1, valor_ganho: 6700, conversao_dos_leads_do_periodo: '25%' });
    expect(out.funil).toEqual([{ etapa: 'Novo lead', chegaram: 4 }]);
    expect(out.primeira_resposta).toMatchObject({ tempo_medio: '1.5 h', tempo_mediano: '10 min' });
    expect(out.responsaveis[0].responsavel).toBe('Ana Teste');
    expect(out.motivos_de_perda).toEqual([{ motivo: 'Preço', leads: 2 }]);
  });

  it('sem acesso ao Dashboard é recusado', async () => {
    await expect(resultadosDoPeriodo(ctx(member({ can_view_results: false })), {})).rejects.toThrow(/Dashboard/);
  });

  it('pipeline desconhecido lista os que existem', async () => {
    await expect(resultadosDoPeriodo(ctx(), { pipeline: 'xyz' })).rejects.toThrow('Pipeline não encontrado. Existem: Vendas.');
  });

  it('erro do banco não vaza detalhe', async () => {
    await expect(resultadosDoPeriodo(ctx(member(), data({ failOn: 'crm_metrics' })), {})).rejects.toThrow('Não foi possível ler os resultados.');
  });
});

describe('norm', () => {
  it('ignora acento, caixa e espaços nas pontas', () => {
    expect(norm('  Reunião ')).toBe('reuniao');
    expect(norm(null)).toBe('');
  });
});
