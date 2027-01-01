import type { SupabaseClient } from '@supabase/supabase-js';
import { canMove, canViewResults } from '@/lib/crm-access';
import { LOST_REASONS, WON_REASONS } from '@/lib/crm-reasons';
import type { Lead, Pipeline, PipelineStage, StageKind, Tag } from '@/lib/crm-types';
import { returnToRobot } from '@/lib/server/flows';
import { sessionlessDb } from '@/lib/server/server-leads';
import { loadMcpSettings } from './settings';
import { McpToolError, conversationsOf, norm, type McpContext } from './tools';

/**
 * Ferramentas do MCP que alteram dados. Como as de leitura, gravam com o token da própria pessoa:
 * quem decide o que ela pode mudar são as regras do banco (mover etapa só com a permissão, criar
 * pipeline e etapa só administrador, lead de outra pessoa fora de alcance). O que este arquivo
 * acrescenta é a chave geral do painel (Integrações → Assistente) e mensagens de erro claras.
 */

export async function needWrite(ctx: McpContext): Promise<void> {
  const settings = await loadMcpSettings(ctx.db);
  if (!settings.allow_write) {
    throw new McpToolError(
      'As alterações pelo assistente estão desligadas. Um administrador liga em Integrações → Assistente (MCP).',
    );
  }
}

/** Pôr um fluxo no ar ou mandar um modelo à Meta também chega a gente de fora: vale a chave de envio. */
export async function needSend(ctx: McpContext, what: string): Promise<void> {
  const settings = await loadMcpSettings(ctx.db);
  if (!settings.allow_send) {
    throw new McpToolError(`O envio pelo assistente está desligado, então não dá para ${what}. Um administrador liga em Integrações → Assistente (MCP).`);
  }
}

export function needAdmin(ctx: McpContext, what: string): void {
  if (ctx.me.role !== 'admin') throw new McpToolError(`Só um administrador pode ${what}.`);
}

type DbError = { message: string; code?: string } | null | undefined;

/**
 * Erro do banco vira mensagem para a pessoa. As regras do banco (gatilhos e funções do CRM) já
 * respondem em português com o motivo, então essas mensagens passam; o resto vira um texto genérico.
 */
export function dbFail(error: DbError, what: string, duplicate?: string): void {
  if (!error) return;
  if (error.code === '23505' && duplicate) throw new McpToolError(duplicate);
  if (error.code === '42501') {
    // As regras do CRM respondem em português; a recusa genérica do banco (RLS) vem em inglês.
    const own = error.message && !/row-level security|permission denied/i.test(error.message);
    throw new McpToolError(own ? error.message : 'Seu acesso não permite esta ação.');
  }
  if (error.code === 'P0001' && error.message) throw new McpToolError(error.message);
  // Recusa escrita por uma função do CRM; a de uma regra de coluna vem em inglês.
  if (error.code === '23514' && error.message && !/violates check/i.test(error.message)) throw new McpToolError(error.message);
  throw new McpToolError(`Não foi possível ${what}.`);
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const PALETTE = ['#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#64748b'];

const KIND_LABEL: Record<StageKind, string> = { open: 'em andamento', won: 'ganho', lost: 'perdido' };
const KIND_OF = { em_andamento: 'open', ganho: 'won', perdido: 'lost' } as const;

function cleanName(value: string | undefined, what: string, max: number): string {
  const name = (value ?? '').trim().replace(/\s+/g, ' ');
  if (!name) throw new McpToolError(`Informe ${what}.`);
  if (name.length > max) throw new McpToolError(`O nome pode ter até ${max} caracteres.`);
  return name;
}

function cleanColor(value: string | undefined, fallback: string): string {
  if (value === undefined || value === '') return fallback;
  if (!HEX_COLOR.test(value)) throw new McpToolError('A cor deve ser hexadecimal, como #3b82f6.');
  return value.toLowerCase();
}

type LeadLite = Pick<Lead, 'id' | 'name' | 'stage_id' | 'platform' | 'account_id' | 'conversation_id' | 'call_at' | 'deal_value'>;

/** O lead, como a pessoa o enxerga. O que o banco não devolve é tratado como inexistente. */
export async function loadLead(db: SupabaseClient, rawId: string): Promise<LeadLite> {
  const id = (rawId ?? '').trim();
  if (!UUID.test(id)) throw new McpToolError('Informe o id do lead (o campo "id" que a busca devolve).');
  const { data, error } = await db
    .from('leads')
    .select('id, name, stage_id, platform, account_id, conversation_id, call_at, deal_value')
    .eq('id', id)
    .maybeSingle();
  dbFail(error, 'ler o lead');
  if (!data) throw new McpToolError('Lead não encontrado, ou você não tem acesso a ele.');
  return data as LeadLite;
}

async function loadFunnel(db: SupabaseClient): Promise<{ pipelines: Pipeline[]; stages: PipelineStage[] }> {
  const [pipelines, stages] = await Promise.all([
    db.from('pipelines').select('id, name, position, is_default').order('position'),
    db
      .from('pipeline_stages')
      .select('id, pipeline_id, slug, name, position, color, kind, needs_date, meta_event, meta_event_whatsapp')
      .order('position'),
  ]);
  dbFail(pipelines.error, 'ler os pipelines');
  dbFail(stages.error, 'ler as etapas');
  return { pipelines: (pipelines.data ?? []) as Pipeline[], stages: (stages.data ?? []) as PipelineStage[] };
}

/** Acha um item pelo nome: primeiro o nome exato, depois "contém". Mais de um candidato é erro. */
function pickByName<T extends { name: string }>(items: T[], wanted: string, what: string, all: string): T {
  const needle = norm(wanted);
  if (!needle) throw new McpToolError(`Informe ${what}.`);
  const exact = items.filter((i) => norm(i.name) === needle);
  if (exact.length === 1) return exact[0];
  const partial = exact.length > 1 ? exact : items.filter((i) => norm(i.name).includes(needle));
  if (partial.length === 1) return partial[0];
  if (partial.length === 0) throw new McpToolError(`Não achei ${what} "${wanted}". Existem: ${all || 'nenhum'}.`);
  throw new McpToolError(`Há mais de um resultado para "${wanted}": ${partial.map((i) => i.name).join(', ')}. Diga o nome completo.`);
}

function pickPipeline(pipelines: Pipeline[], wanted: string): Pipeline {
  return pickByName(pipelines, wanted, 'o pipeline', pipelines.map((p) => p.name).join(', '));
}

// ---------------------------------------------------------------------------------------------
// Mover lead de etapa
// ---------------------------------------------------------------------------------------------

export interface MoverLeadArgs {
  id: string;
  etapa: string;
  pipeline?: string;
  motivo?: string;
  valor?: number;
}

export async function moverLead(ctx: McpContext, args: MoverLeadArgs) {
  await needWrite(ctx);
  if (!canMove(ctx.me)) throw new McpToolError('Você não tem permissão para mover leads de etapa.');

  const [lead, { pipelines, stages }] = await Promise.all([loadLead(ctx.db, args.id), loadFunnel(ctx.db)]);
  const current = stages.find((s) => s.id === lead.stage_id);
  // Sem pipeline informado, vale o pipeline em que o lead já está.
  const pipelineId = args.pipeline?.trim() ? pickPipeline(pipelines, args.pipeline).id : (current?.pipeline_id ?? null);
  const inPipeline = stages.filter((s) => !pipelineId || s.pipeline_id === pipelineId);
  const target = pickByName(inPipeline, args.etapa, 'a etapa', inPipeline.map((s) => s.name).join(', '));
  const pipelineName = pipelines.find((p) => p.id === target.pipeline_id)?.name;

  if (target.id === lead.stage_id) {
    return { alterado: false, aviso: `${lead.name ?? 'O lead'} já está em "${target.name}".` };
  }

  const patch: Record<string, unknown> = { stage_id: target.id };
  if (target.kind !== 'open') {
    const reason = (args.motivo ?? '').trim();
    if (!reason) {
      const examples = (target.kind === 'won' ? WON_REASONS : LOST_REASONS).join('; ');
      throw new McpToolError(
        `"${target.name}" é etapa de ${KIND_LABEL[target.kind]}: informe o motivo. Os usados na tela são: ${examples}; ou escreva outro.`,
      );
    }
    if (reason.length > 200) throw new McpToolError('O motivo pode ter até 200 caracteres.');
    patch.closed_reason = reason;
  }
  if (args.valor !== undefined) {
    if (target.kind !== 'won') throw new McpToolError('O valor só é informado ao mover para uma etapa de ganho.');
    if (!canViewResults(ctx.me)) throw new McpToolError('Seu acesso não inclui os valores em R$.');
    if (!Number.isFinite(args.valor) || args.valor < 0) throw new McpToolError('O valor precisa ser um número igual ou maior que zero.');
    patch.deal_value = Math.round(args.valor * 100) / 100;
  } else if (target.kind === 'won' && (lead.deal_value ?? null) === null) {
    // Venda sem valor entraria como R$ 0 no faturamento sem ninguém perceber.
    throw new McpToolError(
      canViewResults(ctx.me)
        ? 'Venda precisa do valor: informe quanto foi (0 se foi cortesia). É o que entra no faturamento.'
        : 'Venda precisa do valor, e o seu acesso não inclui os valores em R$. Mova o card pela tela do CRM, que pergunta o valor.',
    );
  }

  const { data, error } = await ctx.db.from('leads').update(patch).eq('id', lead.id).select('id');
  dbFail(error, 'mover o lead');
  if (!data?.length) throw new McpToolError('O lead não foi movido: você não tem acesso a ele ou à etapa.');

  const sendsMeta = Boolean(target.meta_event || target.meta_event_whatsapp);
  return {
    alterado: true,
    lead: lead.name ?? 'Sem nome',
    de: current?.name ?? null,
    para: target.name,
    ...(pipelines.length > 1 && pipelineName ? { pipeline: pipelineName } : {}),
    situacao: KIND_LABEL[target.kind],
    ...(patch.closed_reason ? { motivo: patch.closed_reason } : {}),
    ...(patch.deal_value !== undefined ? { valor: patch.deal_value } : {}),
    ...(target.needs_date && target.kind === 'open' && !lead.call_at
      ? { sem_data: 'Esta etapa só conta na meta com data marcada, e o card está sem data. A data é marcada no painel do lead.' }
      : {}),
    ...(sendsMeta
      ? { aviso: 'Esta etapa está ligada a um evento de conversão da Meta: se o lead veio de anúncio, o evento sai na próxima sincronização do CRM.' }
      : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// Etiquetar lead
// ---------------------------------------------------------------------------------------------

export interface EtiquetarLeadArgs {
  id: string;
  adicionar?: string[];
  remover?: string[];
  criar_se_nao_existir?: boolean;
}

async function loadTags(db: SupabaseClient): Promise<Tag[]> {
  const { data, error } = await db.from('tags').select('id, name, color').order('name');
  dbFail(error, 'ler as etiquetas');
  return (data ?? []) as Tag[];
}

export async function etiquetarLead(ctx: McpContext, args: EtiquetarLeadArgs) {
  await needWrite(ctx);
  const add = (args.adicionar ?? []).map((n) => n.trim()).filter(Boolean);
  const remove = (args.remover ?? []).map((n) => n.trim()).filter(Boolean);
  if (add.length === 0 && remove.length === 0) throw new McpToolError('Diga quais etiquetas adicionar ou remover.');
  if (add.length + remove.length > 20) throw new McpToolError('No máximo 20 etiquetas por vez.');

  const lead = await loadLead(ctx.db, args.id);
  const tags = await loadTags(ctx.db);
  const byName = new Map(tags.map((t) => [norm(t.name), t]));
  const created: string[] = [];

  const addIds: string[] = [];
  for (const name of add) {
    let tag = byName.get(norm(name));
    if (!tag) {
      if (!args.criar_se_nao_existir) {
        throw new McpToolError(
          `A etiqueta "${name}" não existe. Existem: ${tags.map((t) => t.name).join(', ') || 'nenhuma'}. Para criar, repita com criar_se_nao_existir.`,
        );
      }
      const clean = cleanName(name, 'o nome da etiqueta', 30);
      const res = await ctx.db
        .from('tags')
        .insert({ name: clean, color: PALETTE[tags.length % PALETTE.length] })
        .select('id, name, color')
        .single();
      dbFail(res.error, 'criar a etiqueta', `A etiqueta "${clean}" já existe.`);
      tag = res.data as Tag;
      tags.push(tag);
      byName.set(norm(tag.name), tag);
      created.push(tag.name);
    }
    addIds.push(tag.id);
  }

  const removeIds: string[] = [];
  for (const name of remove) {
    const tag = byName.get(norm(name));
    if (!tag) throw new McpToolError(`A etiqueta "${name}" não existe.`);
    removeIds.push(tag.id);
  }

  if (addIds.length) {
    const { error } = await ctx.db
      .from('lead_tags')
      .upsert(addIds.map((tag_id) => ({ lead_id: lead.id, tag_id })), { onConflict: 'lead_id,tag_id', ignoreDuplicates: true });
    dbFail(error, 'adicionar as etiquetas');
  }
  for (const tagId of removeIds) {
    const { error } = await ctx.db.from('lead_tags').delete().eq('lead_id', lead.id).eq('tag_id', tagId);
    dbFail(error, 'remover a etiqueta');
  }

  const { data, error } = await ctx.db.from('lead_tags').select('tag_id').eq('lead_id', lead.id);
  dbFail(error, 'ler as etiquetas do lead');
  const now = new Set(((data ?? []) as { tag_id: string }[]).map((r) => r.tag_id));
  return {
    lead: lead.name ?? 'Sem nome',
    etiquetas_agora: tags.filter((t) => now.has(t.id)).map((t) => t.name),
    ...(created.length ? { etiquetas_criadas: created } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// Devolver a conversa ao robô
// ---------------------------------------------------------------------------------------------

export async function devolverAoRobo(ctx: McpContext, args: { id: string }) {
  await needWrite(ctx);
  const lead = await loadLead(ctx.db, args.id);
  const back: string[] = [];
  let waiting = false;
  for (const c of await conversationsOf(ctx.db, lead)) {
    const where = { p_account: c.account_id, p_conversation: c.conversation_id };
    const paused = await ctx.db.rpc('flow_robot_paused', where);
    dbFail(paused.error, 'ler a situação do robô');
    if (!paused.data) continue;
    // Pelo assistente o agente não escreve na hora: ele continua na próxima mensagem da pessoa.
    const r = await returnToRobot(ctx.db, sessionlessDb(), process.env.PUSH_WEBHOOK_TOKEN, { accountId: c.account_id, conversationId: c.conversation_id }, false).catch(() => {
      throw new McpToolError('Não foi possível devolver a conversa ao robô agora.');
    });
    if (r.agent === 'busy') throw new McpToolError('O robô está atendendo esta pessoa agora. Tente de novo em instantes.');
    waiting ||= !!r.pending || r.agent === 'closed';
    back.push(c.platform === 'instagram' ? 'Instagram' : 'WhatsApp');
  }
  return {
    lead: lead.name ?? 'Sem nome',
    alterado: back.length > 0,
    ...(back.length ? { robo_voltou_em: back, ...(waiting ? { aviso: 'A última mensagem da pessoa pode estar sem resposta. A equipe precisa responder, ou o Agente de IA continua quando ela escrever de novo, se estiver ligado.' } : {}) } : { aviso: 'O robô não estava parado nas conversas deste lead.' }),
  };
}

// ---------------------------------------------------------------------------------------------
// Configuração: pipelines, etapas e etiquetas
// ---------------------------------------------------------------------------------------------

export interface ConfigurarPipelineArgs {
  acao: 'criar' | 'renomear';
  nome: string;
  novo_nome?: string;
}

export async function configurarPipeline(ctx: McpContext, args: ConfigurarPipelineArgs) {
  await needWrite(ctx);
  needAdmin(ctx, 'criar ou renomear pipelines');

  if (args.acao === 'criar') {
    const name = cleanName(args.nome, 'o nome do pipeline', 40);
    const { data, error } = await ctx.db.rpc('create_pipeline', { p_name: name });
    dbFail(error, 'criar o pipeline', `Já existe um pipeline chamado "${name}".`);
    const created = data as Pipeline | null;
    const { stages } = await loadFunnel(ctx.db);
    return {
      criado: true,
      pipeline: created?.name ?? name,
      etapas: stages.filter((s) => s.pipeline_id === created?.id).map((s) => ({ nome: s.name, tipo: KIND_LABEL[s.kind] })),
      aviso: 'O pipeline nasce com etapas básicas. Os leads novos continuam entrando no pipeline padrão.',
    };
  }

  const { pipelines } = await loadFunnel(ctx.db);
  const target = pickPipeline(pipelines, args.nome);
  const name = cleanName(args.novo_nome, 'o novo nome do pipeline', 40);
  const { data, error } = await ctx.db.from('pipelines').update({ name }).eq('id', target.id).select('id');
  dbFail(error, 'renomear o pipeline', `Já existe um pipeline chamado "${name}".`);
  if (!data?.length) throw new McpToolError('O pipeline não foi alterado: seu acesso não permite.');
  return { renomeado: true, de: target.name, para: name };
}

export interface ConfigurarEtapaArgs {
  acao: 'criar' | 'renomear' | 'mudar_cor';
  nome: string;
  pipeline?: string;
  novo_nome?: string;
  tipo?: 'em_andamento' | 'ganho' | 'perdido';
  cor?: string;
}

export async function configurarEtapa(ctx: McpContext, args: ConfigurarEtapaArgs) {
  await needWrite(ctx);
  needAdmin(ctx, 'criar ou alterar etapas');

  const { pipelines, stages } = await loadFunnel(ctx.db);
  const pipeline = args.pipeline?.trim()
    ? pickPipeline(pipelines, args.pipeline)
    : pipelines.length === 1
      ? pipelines[0]
      : null;
  if (!pipeline) {
    throw new McpToolError(`Há mais de um pipeline: diga em qual. Existem: ${pipelines.map((p) => p.name).join(', ')}.`);
  }
  const ofPipeline = stages.filter((s) => s.pipeline_id === pipeline.id);

  if (args.acao === 'criar') {
    const name = cleanName(args.nome, 'o nome da etapa', 40);
    const kind = KIND_OF[args.tipo ?? 'em_andamento'];
    const color = cleanColor(args.cor, PALETTE[ofPipeline.length % PALETTE.length]);
    const { data, error } = await ctx.db.rpc('create_stage', {
      p_name: name,
      p_color: color,
      p_kind: kind,
      p_pipeline: pipeline.id,
    });
    dbFail(error, 'criar a etapa');
    const created = data as PipelineStage | null;
    return { criada: true, etapa: created?.name ?? name, tipo: KIND_LABEL[kind], pipeline: pipeline.name };
  }

  const target = pickByName(ofPipeline, args.nome, 'a etapa', ofPipeline.map((s) => s.name).join(', '));
  const patch =
    args.acao === 'renomear'
      ? { name: cleanName(args.novo_nome, 'o novo nome da etapa', 40) }
      : { color: cleanColor(args.cor ?? '', '') };
  if ('color' in patch && !patch.color) throw new McpToolError('Informe a cor, como #3b82f6.');
  const { data, error } = await ctx.db.from('pipeline_stages').update(patch).eq('id', target.id).select('id');
  dbFail(error, 'alterar a etapa');
  if (!data?.length) throw new McpToolError('A etapa não foi alterada: seu acesso não permite.');
  return 'name' in patch
    ? { renomeada: true, de: target.name, para: patch.name, pipeline: pipeline.name }
    : { cor_alterada: true, etapa: target.name, cor: patch.color, pipeline: pipeline.name };
}

export interface ConfigurarEtiquetaArgs {
  acao: 'criar' | 'renomear' | 'mudar_cor';
  nome: string;
  novo_nome?: string;
  cor?: string;
}

export async function configurarEtiqueta(ctx: McpContext, args: ConfigurarEtiquetaArgs) {
  await needWrite(ctx);
  const tags = await loadTags(ctx.db);

  if (args.acao === 'criar') {
    const name = cleanName(args.nome, 'o nome da etiqueta', 30);
    const color = cleanColor(args.cor, PALETTE[tags.length % PALETTE.length]);
    const { error } = await ctx.db.from('tags').insert({ name, color });
    dbFail(error, 'criar a etiqueta', `A etiqueta "${name}" já existe.`);
    return { criada: true, etiqueta: name, cor: color };
  }

  const needle = norm(args.nome);
  const target = tags.find((t) => norm(t.name) === needle);
  if (!target) {
    throw new McpToolError(`A etiqueta "${args.nome}" não existe. Existem: ${tags.map((t) => t.name).join(', ') || 'nenhuma'}.`);
  }
  const patch =
    args.acao === 'renomear'
      ? { name: cleanName(args.novo_nome, 'o novo nome da etiqueta', 30) }
      : { color: cleanColor(args.cor ?? '', '') };
  if ('color' in patch && !patch.color) throw new McpToolError('Informe a cor, como #3b82f6.');
  const { data, error } = await ctx.db.from('tags').update(patch).eq('id', target.id).select('id');
  dbFail(error, 'alterar a etiqueta', 'Já existe uma etiqueta com esse nome.');
  if (!data?.length) throw new McpToolError('A etiqueta não foi alterada: seu acesso não permite.');
  return 'name' in patch
    ? { renomeada: true, de: target.name, para: patch.name }
    : { cor_alterada: true, etiqueta: target.name, cor: patch.color };
}
