import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewResults, memberName, restrictionSummary } from '@/lib/crm-access';
import { textMatches } from '@/lib/crm-filters';
import { formatDateTimePt, timeAgoPt } from '@/lib/crm-format';
import { periodRange, type MetricsData, type PeriodKey } from '@/lib/crm-metrics';
import type { Lead, Pipeline, PipelineStage, Tag, TeamMember } from '@/lib/crm-types';
import { resolveDateType, type DateType } from '@/lib/date-types';
import { formatPhonePretty } from '@/lib/format';
import {
  goalName,
  goalStatus,
  monthBounds,
  monthLabel,
  openValueFor,
  pendingFor,
  realizedFor,
  type Goal,
  type GoalProgressData,
} from '@/lib/goals';
import { hasConversation } from '@/lib/person';
import { describeRadar, radarState } from '@/lib/radar';

/**
 * Ferramentas do servidor MCP do Zerncrm. Só leitura.
 *
 * Toda consulta usa um cliente do Supabase com o token da própria pessoa, então quem decide o
 * que ela enxerga são as regras de acesso do banco (RLS): só os próprios leads, canais, Dashboard.
 * Aqui não há chave de serviço nem filtro "por confiança".
 */

/** Erro que pode ser mostrado a quem chamou (sem detalhe interno). */
export class McpToolError extends Error {}

export interface McpContext {
  db: SupabaseClient;
  me: TeamMember;
  now: Date;
}

const MAX_LEADS = 5000;
const PAGE = 1000;

/** Colunas da lista. Sem o texto da última mensagem: o conteúdo da conversa só sai em `verLead`. */
const LIST_COLUMNS =
  'id, person_id, name, phone, username, platform, stage_id, owner_id, source, form_answers, deal_value, closed_reason, call_at, date_type_id, next_action, next_action_at, last_message_at, last_direction, team_called_at, stage_changed_at, created_at';

type ListLead = Pick<
  Lead,
  | 'id'
  | 'person_id'
  | 'name'
  | 'phone'
  | 'username'
  | 'platform'
  | 'stage_id'
  | 'owner_id'
  | 'source'
  | 'form_answers'
  | 'deal_value'
  | 'closed_reason'
  | 'call_at'
  | 'date_type_id'
  | 'next_action'
  | 'next_action_at'
  | 'last_message_at'
  | 'last_direction'
  | 'team_called_at'
  | 'stage_changed_at'
  | 'created_at'
>;

function fail(error: { message: string } | null | undefined, what: string): void {
  if (error) throw new McpToolError(`Não foi possível ler ${what}.`);
}

/** Minúsculas e sem acento, para comparar nomes digitados. */
export function norm(text: string | null | undefined): string {
  return (text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

const SITUATION: Record<PipelineStage['kind'], string> = {
  open: 'em andamento',
  won: 'ganho',
  lost: 'perdido',
};

/** A pessoa dona do token. Quem não está aprovado na equipe não usa nenhuma ferramenta. */
export async function loadMember(db: SupabaseClient, userId: string): Promise<TeamMember> {
  const { data, error } = await db.from('team_members').select('*').eq('user_id', userId).maybeSingle();
  fail(error, 'o seu acesso');
  const me = data as TeamMember | null;
  if (!me || me.approved !== true) {
    throw new McpToolError('Seu acesso ao Zerncrm ainda não foi aprovado por um administrador.');
  }
  return me;
}

interface Base {
  pipelines: Pipeline[];
  stages: PipelineStage[];
  stageById: Map<string, PipelineStage>;
  pipelineById: Map<string, Pipeline>;
  ownerName: Map<string, string>;
  /** E-mail → nome, porque as métricas do banco identificam o responsável pelo e-mail. */
  nameByEmail: Map<string, string>;
  tags: Tag[];
  tagsByLead: Map<string, Tag[]>;
  dateTypes: DateType[];
}

async function loadBase(db: SupabaseClient, withTags: boolean): Promise<Base> {
  const [pipelines, stages, team, dateTypes] = await Promise.all([
    db.from('pipelines').select('id, name, position, is_default').order('position'),
    db.from('pipeline_stages').select('id, pipeline_id, slug, name, position, color, kind, needs_date').order('position'),
    db.from('team_members').select('user_id, email, full_name'),
    db.from('lead_date_types').select('*').order('position'),
  ]);
  fail(pipelines.error, 'os pipelines');
  fail(stages.error, 'as etapas');
  fail(team.error, 'a equipe');
  fail(dateTypes.error, 'os tipos de data');

  const tags: Tag[] = [];
  const tagsByLead = new Map<string, Tag[]>();
  if (withTags) {
    const tagRows = await db.from('tags').select('id, name, color').order('name');
    fail(tagRows.error, 'as etiquetas');
    tags.push(...((tagRows.data ?? []) as Tag[]));
    const tagById = new Map(tags.map((t) => [t.id, t]));
    for (let from = 0; from < MAX_LEADS * 4; from += PAGE) {
      const page = await db.from('lead_tags').select('lead_id, tag_id').range(from, from + PAGE - 1);
      fail(page.error, 'as etiquetas dos leads');
      const rows = (page.data ?? []) as { lead_id: string; tag_id: string }[];
      for (const row of rows) {
        const tag = tagById.get(row.tag_id);
        if (!tag) continue;
        const list = tagsByLead.get(row.lead_id);
        if (list) list.push(tag);
        else tagsByLead.set(row.lead_id, [tag]);
      }
      if (rows.length < PAGE) break;
    }
  }

  const stageList = (stages.data ?? []) as PipelineStage[];
  const pipelineList = (pipelines.data ?? []) as Pipeline[];
  const people = (team.data ?? []) as { user_id: string; email: string; full_name: string | null }[];
  return {
    pipelines: pipelineList,
    stages: stageList,
    stageById: new Map(stageList.map((s) => [s.id, s])),
    pipelineById: new Map(pipelineList.map((p) => [p.id, p])),
    ownerName: new Map(people.map((p) => [p.user_id, memberName(p)])),
    nameByEmail: new Map(people.map((p) => [p.email, memberName(p)])),
    tags,
    tagsByLead,
    dateTypes: (dateTypes.data ?? []) as DateType[],
  };
}

async function loadLeads(db: SupabaseClient): Promise<{ leads: ListLead[]; truncated: boolean }> {
  const leads: ListLead[] = [];
  for (let from = 0; from < MAX_LEADS; from += PAGE) {
    const page = await db
      .from('leads')
      .select(LIST_COLUMNS)
      .order('created_at', { ascending: false })
      .range(from, from + PAGE - 1);
    fail(page.error, 'os leads');
    const rows = (page.data ?? []) as unknown as ListLead[];
    leads.push(...rows);
    if (rows.length < PAGE) return { leads, truncated: false };
  }
  return { leads, truncated: true };
}

function contactOf(lead: Pick<Lead, 'phone' | 'username'>): string | null {
  if (lead.phone) return formatPhonePretty(lead.phone);
  if (lead.username) return lead.username.startsWith('@') ? lead.username : `@${lead.username}`;
  return null;
}

function channelOf(platform: string): string {
  if (platform === 'whatsapp') return 'WhatsApp';
  if (platform === 'instagram') return 'Instagram';
  return platform;
}

function lastMessageOf(lead: Pick<Lead, 'last_message_at' | 'last_direction'>, now: Date): string | null {
  if (!lead.last_message_at) return null;
  const who = lead.last_direction === 'incoming' ? 'do lead' : lead.last_direction === 'outgoing' ? 'da equipe' : '';
  return `${timeAgoPt(lead.last_message_at, now)}${who ? ` (${who})` : ''}`;
}

/** Tira chaves nulas, vazias e listas vazias, para a resposta ficar curta. */
function compact<T extends Record<string, unknown>>(row: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (value === null || value === undefined || value === '') continue;
    if (Array.isArray(value) && value.length === 0) continue;
    out[key] = value;
  }
  return out as Partial<T>;
}

function summarize(lead: ListLead, base: Base, ctx: McpContext) {
  const stage = base.stageById.get(lead.stage_id);
  const radar = stage?.kind === 'open' ? describeRadar(radarState(lead, ctx.now)) : null;
  const dateType = resolveDateType(lead, base.dateTypes);
  return compact({
    id: lead.id,
    nome: lead.name ?? 'Sem nome',
    contato: contactOf(lead),
    canal: channelOf(lead.platform),
    pipeline: base.pipelines.length > 1 && stage ? base.pipelineById.get(stage.pipeline_id)?.name : null,
    etapa: stage?.name ?? null,
    situacao: stage ? SITUATION[stage.kind] : null,
    responsavel: lead.owner_id ? (base.ownerName.get(lead.owner_id) ?? 'Pessoa fora da equipe') : 'Sem responsável',
    etiquetas: (base.tagsByLead.get(lead.id) ?? []).map((t) => t.name),
    valor: canViewResults(ctx.me) ? lead.deal_value : null,
    ultima_mensagem: lastMessageOf(lead, ctx.now),
    alerta: radar?.text ?? null,
    proxima_acao: lead.next_action
      ? `${lead.next_action}${lead.next_action_at ? ` (${formatDateTimePt(lead.next_action_at)})` : ''}`
      : null,
    data_marcada: lead.call_at ? `${dateType?.name ?? 'Data'}: ${formatDateTimePt(lead.call_at)}` : null,
    campanha: lead.source?.campaignName ?? lead.source?.formName ?? null,
  });
}

// ---------------------------------------------------------------------------------------------
// 1. Visão geral
// ---------------------------------------------------------------------------------------------

export async function visaoGeral(ctx: McpContext) {
  const [base, { leads, truncated }] = await Promise.all([loadBase(ctx.db, false), loadLeads(ctx.db)]);
  const showValue = canViewResults(ctx.me);
  const byStage = new Map<string, { n: number; value: number }>();
  for (const lead of leads) {
    const slot = byStage.get(lead.stage_id) ?? { n: 0, value: 0 };
    slot.n += 1;
    slot.value += Number(lead.deal_value ?? 0);
    byStage.set(lead.stage_id, slot);
  }
  return compact({
    voce: compact({
      nome: memberName(ctx.me),
      acesso: ctx.me.role === 'admin' ? 'administrador' : 'membro',
      restricoes: restrictionSummary(ctx.me),
    }),
    total_de_leads: leads.length,
    aviso: truncated ? `Só os ${MAX_LEADS} leads mais recentes foram contados.` : null,
    pipelines: base.pipelines.map((p) => ({
      nome: p.name,
      padrao: p.is_default,
      etapas: base.stages
        .filter((s) => s.pipeline_id === p.id)
        .map((s) => {
          const slot = byStage.get(s.id) ?? { n: 0, value: 0 };
          return compact({
            nome: s.name,
            tipo: SITUATION[s.kind],
            leads: slot.n,
            valor_total: showValue && slot.value > 0 ? slot.value : null,
          });
        }),
    })),
  });
}

// ---------------------------------------------------------------------------------------------
// 2. Buscar leads
// ---------------------------------------------------------------------------------------------

export interface BuscarLeadsArgs {
  texto?: string;
  pipeline?: string;
  etapa?: string;
  situacao?: 'em_andamento' | 'ganho' | 'perdido';
  responsavel?: string;
  etiqueta?: string;
  canal?: 'whatsapp' | 'instagram';
  limite?: number;
}

const SITUATION_KIND = { em_andamento: 'open', ganho: 'won', perdido: 'lost' } as const;

export async function buscarLeads(ctx: McpContext, args: BuscarLeadsArgs) {
  const [base, { leads, truncated }] = await Promise.all([loadBase(ctx.db, true), loadLeads(ctx.db)]);
  const limit = Math.min(50, Math.max(1, Math.floor(args.limite ?? 20)));
  const text = (args.texto ?? '').trim();
  const pipeline = norm(args.pipeline);
  const stage = norm(args.etapa);
  const owner = norm(args.responsavel);
  const tag = norm(args.etiqueta);
  const noOwner = owner === 'sem' || owner === 'sem responsavel' || owner === 'ninguem';

  const found = leads.filter((lead) => {
    const s = base.stageById.get(lead.stage_id);
    const tags = base.tagsByLead.get(lead.id) ?? [];
    if (text && !textMatches(lead as Lead, text, tags.map((t) => t.name))) return false;
    if (args.canal && lead.platform !== args.canal) return false;
    if (args.situacao && s?.kind !== SITUATION_KIND[args.situacao]) return false;
    if (stage && !norm(s?.name).includes(stage)) return false;
    if (pipeline && !norm(s ? base.pipelineById.get(s.pipeline_id)?.name : '').includes(pipeline)) return false;
    if (owner) {
      if (noOwner) {
        if (lead.owner_id !== null) return false;
      } else if (!lead.owner_id || !norm(base.ownerName.get(lead.owner_id)).includes(owner)) return false;
    }
    if (tag && !tags.some((t) => norm(t.name).includes(tag))) return false;
    return true;
  });

  found.sort((a, b) => {
    const ta = Date.parse(a.last_message_at ?? a.created_at);
    const tb = Date.parse(b.last_message_at ?? b.created_at);
    return tb - ta;
  });

  return {
    encontrados: found.length,
    mostrando: Math.min(limit, found.length),
    ...(truncated ? { aviso: `A busca olhou só os ${MAX_LEADS} leads mais recentes.` } : {}),
    // A lista vem sempre, mesmo vazia, para ficar claro que a busca rodou e não achou ninguém.
    leads: found.slice(0, limit).map((lead) => summarize(lead, base, ctx)),
  };
}

// ---------------------------------------------------------------------------------------------
// 3. Ver um lead
// ---------------------------------------------------------------------------------------------

export interface LeadConversation {
  account_id: string;
  conversation_id: string;
  platform: string;
}

/** As conversas da pessoa do lead: a do card, a do outro canal e a que está em outro negócio dela. */
export async function conversationsOf(
  db: SupabaseClient,
  lead: { id: string; platform: string; account_id: string | null; conversation_id: string | null },
): Promise<LeadConversation[]> {
  const { data, error } = await db.rpc('lead_links');
  fail(error, 'as conversas do lead');
  const links = ((data ?? []) as (LeadConversation & { lead_id: string })[]).filter((l) => l.lead_id === lead.id);
  const own = lead.account_id && lead.conversation_id && hasConversation(lead.conversation_id) ? [{ account_id: lead.account_id, conversation_id: lead.conversation_id, platform: lead.platform }] : [];
  return [...new Map([...own, ...links].map(({ account_id, conversation_id, platform }) => ({ account_id, conversation_id, platform })).map((c) => [`${c.account_id}:${c.conversation_id}`, c])).values()];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function verLead(ctx: McpContext, args: { id: string }) {
  const id = (args.id ?? '').trim();
  if (!UUID.test(id)) throw new McpToolError('Informe o id do lead (o campo "id" que a busca devolve).');

  const [base, leadRow] = await Promise.all([
    loadBase(ctx.db, true),
    ctx.db.from('leads').select(`${LIST_COLUMNS}, last_message, first_inbound_at, first_reply_at, account_id, conversation_id`).eq('id', id).maybeSingle(),
  ]);
  fail(leadRow.error, 'o lead');
  const lead = leadRow.data as unknown as (ListLead & Pick<Lead, 'last_message' | 'first_inbound_at' | 'first_reply_at' | 'account_id' | 'conversation_id'>) | null;
  // Lead de outra pessoa ou de um canal bloqueado: o banco não devolve, e a resposta é a mesma de "não existe".
  if (!lead) throw new McpToolError('Lead não encontrado, ou você não tem acesso a ele.');

  const [conversations, others, notes, events] = await Promise.all([
    conversationsOf(ctx.db, lead),
    ctx.db.from('leads').select('id, stage_id').eq('person_id', lead.person_id).neq('id', id).order('created_at', { ascending: false }).limit(20),
    ctx.db.from('lead_notes').select('body, author_id, created_at').eq('lead_id', id).order('created_at', { ascending: false }).limit(10),
    ctx.db
      .from('lead_events')
      .select('kind, from_stage_id, to_stage_id, reason, created_at, user_id')
      .eq('lead_id', id)
      .order('created_at', { ascending: false })
      .limit(20),
  ]);
  fail(others.error, 'os outros negócios');
  fail(notes.error, 'as notas');
  fail(events.error, 'o histórico');

  const robots = await Promise.all(
    conversations.map(async (c) => {
      const { data, error } = await ctx.db.rpc('flow_robot_paused', { p_account: c.account_id, p_conversation: c.conversation_id });
      fail(error, 'a situação do robô');
      return data ? `${channelOf(c.platform)}: até ${formatDateTimePt(data as string)}` : null;
    }),
  );

  const stageName = (stageId: string | null) => (stageId ? (base.stageById.get(stageId)?.name ?? 'etapa removida') : null);
  const person = (userId: string | null) => (userId ? (base.ownerName.get(userId) ?? null) : null);
  const answers = Object.entries(lead.form_answers ?? {}).filter(([, v]) => v !== null && v !== '');

  return compact({
    ...summarize(lead, base, ctx),
    motivo_do_fechamento: lead.closed_reason,
    na_etapa_desde: formatDateTimePt(lead.stage_changed_at),
    entrou_em: formatDateTimePt(lead.created_at),
    primeira_mensagem_do_lead: lead.first_inbound_at ? formatDateTimePt(lead.first_inbound_at) : null,
    primeira_resposta: lead.first_reply_at ? formatDateTimePt(lead.first_reply_at) : null,
    previa_da_ultima_mensagem: lead.last_message ? lead.last_message.slice(0, 200) : null,
    origem: compact({
      campanha: lead.source?.campaignName,
      conjunto: lead.source?.adSetName,
      anuncio: lead.source?.adName,
      formulario: lead.source?.formName,
    }),
    // Do formulário da Meta e das perguntas dos fluxos: as duas ficam no mesmo lugar do card.
    respostas: answers.length ? Object.fromEntries(answers) : null,
    conversas: conversations.map((c) => channelOf(c.platform)),
    outros_negocios_da_pessoa: ((others.data ?? []) as { id: string; stage_id: string }[]).map((d) => {
      const s = base.stageById.get(d.stage_id);
      return compact({ id: d.id, pipeline: s ? base.pipelineById.get(s.pipeline_id)?.name : null, etapa: s?.name ?? null, situacao: s ? SITUATION[s.kind] : null });
    }),
    robo_parado: robots.filter((r) => r !== null),
    notas: ((notes.data ?? []) as { body: string; author_id: string | null; created_at: string }[]).map((n) =>
      compact({ quando: formatDateTimePt(n.created_at), quem: person(n.author_id), texto: n.body }),
    ),
    historico: (
      (events.data ?? []) as {
        kind: string;
        from_stage_id: string | null;
        to_stage_id: string | null;
        reason: string | null;
        created_at: string;
        user_id: string | null;
      }[]
    ).map((e) =>
      compact({
        quando: formatDateTimePt(e.created_at),
        o_que:
          e.kind === 'stage_change'
            ? `Etapa: ${stageName(e.from_stage_id) ?? 'início'} → ${stageName(e.to_stage_id) ?? '?'}`
            : e.kind === 'next_action'
              ? 'Próxima ação definida'
              : e.kind === 'next_action_done'
                ? 'Próxima ação concluída'
                : e.kind === 'robot_back'
                  ? 'Conversa devolvida ao robô'
                  : e.kind,
        motivo: e.reason,
        quem: person(e.user_id),
      }),
    ),
  });
}

// ---------------------------------------------------------------------------------------------
// 4. Leads que precisam de atenção
// ---------------------------------------------------------------------------------------------

export interface AtencaoArgs {
  tipo?: 'todos' | 'esperando' | 'esfriando' | 'criticos' | 'acao_atrasada';
  limite?: number;
}

export async function leadsQuePrecisamDeAtencao(ctx: McpContext, args: AtencaoArgs) {
  const [base, { leads }] = await Promise.all([loadBase(ctx.db, true), loadLeads(ctx.db)]);
  const limit = Math.min(50, Math.max(1, Math.floor(args.limite ?? 15)));
  const tipo = args.tipo ?? 'todos';
  const nowMs = ctx.now.getTime();

  const waiting: { lead: ListLead; ms: number; late: boolean }[] = [];
  const cooling: { lead: ListLead; ms: number; late: boolean }[] = [];
  const overdue: { lead: ListLead; ms: number }[] = [];

  for (const lead of leads) {
    if (base.stageById.get(lead.stage_id)?.kind !== 'open') continue;
    const state = radarState(lead, ctx.now);
    if (state?.kind === 'waiting' || state?.kind === 'called') waiting.push({ lead, ms: state.ms, late: state.level === 'late' });
    if (state?.kind === 'cooling') cooling.push({ lead, ms: state.ms, late: state.level === 'late' });
    if (lead.next_action_at) {
      const due = Date.parse(lead.next_action_at);
      if (!Number.isNaN(due) && due < nowMs) overdue.push({ lead, ms: nowMs - due });
    }
  }
  const byLongest = <T extends { ms: number }>(list: T[]) => [...list].sort((a, b) => b.ms - a.ms);
  const show = <T extends { lead: ListLead }>(list: T[]) => list.slice(0, limit).map((item) => summarize(item.lead, base, ctx));
  const critical = byLongest([...waiting, ...cooling].filter((x) => x.late));

  return compact({
    resumo: {
      esperando_resposta: waiting.length,
      esfriando: cooling.length,
      criticos: critical.length,
      acoes_atrasadas: overdue.length,
    },
    regra:
      'Esperando: a última mensagem é do lead há 1 h ou mais (crítico com 24 h), ou o robô chamou a equipe e ninguém respondeu (crítico com 1 h). Esfriando: a última é da equipe há 2 dias ou mais (crítico com 7 dias). Só leads em etapas em andamento.',
    criticos: tipo === 'todos' || tipo === 'criticos' ? show(critical) : null,
    esperando_resposta: tipo === 'todos' || tipo === 'esperando' ? show(byLongest(waiting)) : null,
    esfriando: tipo === 'todos' || tipo === 'esfriando' ? show(byLongest(cooling)) : null,
    acoes_atrasadas: tipo === 'todos' || tipo === 'acao_atrasada' ? show(byLongest(overdue)) : null,
  });
}

// ---------------------------------------------------------------------------------------------
// 5. Metas do mês
// ---------------------------------------------------------------------------------------------

function needDashboard(ctx: McpContext): void {
  if (!canViewResults(ctx.me)) {
    throw new McpToolError('Seu acesso não inclui o Dashboard nem os valores em R$. Peça a um administrador.');
  }
}

export async function metasDoMes(ctx: McpContext) {
  needDashboard(ctx);
  const bounds = monthBounds(ctx.now);
  const [base, goals, progress] = await Promise.all([
    loadBase(ctx.db, false),
    ctx.db.from('crm_goals').select('id, month, kind, owner_id, target, name, stage_id').eq('month', bounds.month),
    ctx.db.rpc('crm_goal_progress', { p_from: bounds.from, p_to: bounds.to }),
  ]);
  fail(goals.error, 'as metas');
  fail(progress.error, 'o realizado do mês');
  const data = progress.data as GoalProgressData;
  const list = ((goals.data ?? []) as Goal[]).map((g) => ({ ...g, target: Number(g.target) }));

  return compact({
    mes: monthLabel(bounds.month),
    dia: `${bounds.daysElapsed} de ${bounds.daysTotal}`,
    aviso: list.length === 0 ? 'Nenhuma meta definida para este mês.' : null,
    metas: list.map((goal) => {
      const stage = goal.stage_id ? base.stageById.get(goal.stage_id) : undefined;
      const realized = realizedFor(goal, data);
      const status = goalStatus({
        target: goal.target,
        realized,
        daysElapsed: bounds.daysElapsed,
        daysTotal: bounds.daysTotal,
        daysLeft: bounds.daysLeft,
        open: openValueFor(goal, data),
      });
      return compact({
        nome: goalName(goal, stage?.name),
        de_quem: goal.owner_id ? (base.ownerName.get(goal.owner_id) ?? 'Pessoa fora da equipe') : 'Empresa',
        medida: goal.kind === 'revenue' ? 'valor em R$' : 'quantidade de leads',
        conta: stage
          ? `quem entrou na etapa "${stage.name}" no mês${stage.needs_date && stage.kind === 'open' ? ' e tem data marcada' : ''}`
          : 'fechamentos (etapas de ganho) no mês',
        sem_data_nao_contam: pendingFor(goal, data) || null,
        meta: status.target,
        realizado: status.realized,
        percentual: status.percent,
        falta: status.remaining,
        batida: status.achieved,
        projecao_no_ritmo_atual: status.projection,
        no_ritmo: status.onTrack,
        precisa_por_dia: status.neededPerDay,
        cobertura_do_que_esta_em_negociacao: status.coverage === null ? null : Math.round(status.coverage * 100) / 100,
      });
    }),
  });
}

// ---------------------------------------------------------------------------------------------
// 6. Resultados do período
// ---------------------------------------------------------------------------------------------

export interface ResultadosArgs {
  periodo?: 'hoje' | 'ontem' | '7_dias' | '30_dias' | '90_dias' | 'este_mes' | 'tudo';
  pipeline?: string;
}

const PERIOD_KEY: Record<NonNullable<ResultadosArgs['periodo']>, PeriodKey> = {
  hoje: 'today',
  ontem: 'yesterday',
  '7_dias': '7d',
  '30_dias': '30d',
  '90_dias': '90d',
  este_mes: 'month',
  tudo: 'all',
};

const secondsLabel = (secs: number | null | undefined): string | null => {
  if (secs === null || secs === undefined) return null;
  if (secs < 3600) return `${Math.max(1, Math.round(secs / 60))} min`;
  if (secs < 86_400) return `${Math.round((secs / 3600) * 10) / 10} h`;
  return `${Math.round((secs / 86_400) * 10) / 10} d`;
};

export async function resultadosDoPeriodo(ctx: McpContext, args: ResultadosArgs) {
  needDashboard(ctx);
  const periodo = args.periodo ?? '30_dias';
  const range = periodRange(PERIOD_KEY[periodo], ctx.now);
  const base = await loadBase(ctx.db, false);

  let pipelineId: string | null = null;
  let pipelineName: string | null = null;
  const wanted = norm(args.pipeline);
  if (wanted) {
    const match = base.pipelines.find((p) => norm(p.name).includes(wanted));
    if (!match) {
      throw new McpToolError(`Pipeline não encontrado. Existem: ${base.pipelines.map((p) => p.name).join(', ')}.`);
    }
    pipelineId = match.id;
    pipelineName = match.name;
  }

  const { data, error } = await ctx.db.rpc('crm_metrics', {
    p_from: range.from,
    p_to: range.to,
    p_bucket: range.bucket,
    ...(pipelineId ? { p_pipeline: pipelineId } : {}),
  });
  fail(error, 'os resultados');
  const m = data as MetricsData;
  const top = <T>(list: T[] | undefined, n: number) => (list ?? []).slice(0, n);

  return compact({
    periodo: periodo.replace('_', ' '),
    pipeline: pipelineName ?? (base.pipelines.length > 1 ? 'o padrão' : null),
    numeros: compact({
      leads_novos: m.kpis.leads,
      ganhos: m.kpis.won,
      valor_ganho: m.kpis.won_value,
      ganhos_sem_valor: m.kpis.won_without_value,
      ticket_medio: m.kpis.avg_ticket,
      dias_ate_fechar: m.kpis.avg_days_to_close,
      perdidos: m.kpis.lost,
      em_andamento_agora: m.kpis.open_now,
      em_negociacao_agora: m.kpis.open_value,
      conversao_dos_leads_do_periodo:
        m.kpis.leads > 0 ? `${Math.round((m.kpis.cohort_won / m.kpis.leads) * 1000) / 10}%` : null,
    }),
    funil: (m.funnel ?? []).map((f) => compact({ etapa: f.name, chegaram: f.reached, sem_data_nao_contam: f.pending || null })),
    primeira_resposta: compact({
      leads_medidos: m.response.measured,
      respondidos: m.response.answered,
      sem_resposta: m.response.unanswered,
      tempo_medio: secondsLabel(m.response.avg_secs),
      tempo_mediano: secondsLabel(m.response.median_secs),
      em_ate_5_min: m.response.within_5m,
      em_ate_1_h: m.response.within_1h,
      em_ate_24_h: m.response.within_24h,
      mais_de_24_h: m.response.over_24h,
      voltaram_a_escrever: m.response.engaged,
    }),
    campanhas: top(m.by_source, 8).map((s) =>
      compact({ campanha: s.campaign, leads: s.leads, ganhos: s.won, perdidos: s.lost, valor_ganho: s.won_value || null }),
    ),
    responsaveis: top(m.by_owner, 12).map((o) =>
      compact({ responsavel: base.nameByEmail.get(o.owner) ?? o.owner, leads: o.leads, ganhos: o.won, perdidos: o.lost, valor_ganho: o.won_value || null }),
    ),
    motivos_de_perda: top(m.loss_reasons, 8).map((r) => ({ motivo: r.reason, leads: r.n })),
  });
}
