import { BLOCK_HELP } from '@/lib/flows/blocks';
import { memberName } from '@/lib/crm-access';
import { accountLabel, flowContextOf, type FlowListItem } from '@/lib/flows/context';
import { formatDateTimePt } from '@/lib/crm-format';
import type { Pipeline, PipelineStage, Tag } from '@/lib/crm-types';
import { plain } from '@/lib/flows/fields';
import { simArrive, simSay, simWait, startSim, type SimLine, type SimState } from '@/lib/flows/simulate';
import { TYPE_LABEL, type FlowEdge, type FlowNode, type FlowPlatform, type NodeType } from '@/lib/flows/types';
import { validateFlow } from '@/lib/flows/validate';
import { applyChange, channelsOf, describeFlow, shapeOf, type FlowChange } from '@/lib/mcp/flow-format';
import { McpToolError, norm, type McpContext } from '@/lib/mcp/tools';
import { UUID, dbFail, needAdmin, needSend, needWrite } from '@/lib/mcp/write-tools';
import { fetchMessageAccounts } from '@/lib/server/settings';
import { listTemplates, recentTemplates } from '@/lib/server/templates';
import { listInstagramPosts, NO_COMMENTS_ACCESS } from '@/lib/server/instagram-posts';
import { hasApiKey } from '@/lib/server/zernio';
import { bodyOf, usableInFlow, variablesOf } from '@/lib/whatsapp/template-draft';

/**
 * Fluxos pelo assistente (MCP). Usa o motor, a conferência e as funções do banco que a tela usa, com o
 * token da pessoa: só administrador passa. Montar mexe só no rascunho; quem fala com gente é `publicarFluxo`.
 */

const SITUATION = (f: { live: boolean; dirty: boolean }) => (!f.live ? 'rascunho, fora do ar' : f.dirty ? 'no ar, com mudanças ainda não publicadas' : 'no ar');

async function loadList(ctx: McpContext): Promise<FlowListItem[]> {
  const { data, error } = await ctx.db.rpc('flow_list');
  dbFail(error, 'ler os fluxos');
  return (data ?? []) as FlowListItem[];
}

/**
 * Tudo que um fluxo pode usar. A Zernio fora do ar não derruba a leitura: só fica sem contas e modelos.
 * Os modelos podem ter 2 minutos de atraso, menos para publicar (`fresh`), que confere a situação de agora.
 */
async function loadContext(ctx: McpContext, opts?: { fresh?: boolean }) {
  const [flows, pipelines, stages, tags, zernio] = await Promise.all([
    loadList(ctx),
    ctx.db.from('pipelines').select('id, name, position').order('position'),
    ctx.db.from('pipeline_stages').select('id, pipeline_id, name, kind, position').order('position'),
    ctx.db.from('tags').select('id, name').order('name'),
    hasApiKey() ? fetchMessageAccounts().catch(() => null) : null,
  ]);
  dbFail(pipelines.error, 'ler os pipelines');
  dbFail(stages.error, 'ler as etapas');
  dbFail(tags.error, 'ler as etiquetas');
  const accounts = zernio && !(zernio instanceof Response) ? zernio.accounts : null;
  const whatsapp = accounts?.find((a) => a.platform === 'whatsapp')?._id;
  const templates = whatsapp ? await (opts?.fresh ? listTemplates : recentTemplates)(whatsapp).catch(() => null) : null;
  const parts = {
    flows, accounts: accounts ?? [], templates,
    pipelines: (pipelines.data ?? []) as Pipeline[], stages: (stages.data ?? []) as PipelineStage[], tags: (tags.data ?? []) as Tag[],
  };
  return { ...parts, ...flowContextOf(parts), whatsapp, zernioOk: accounts !== null && (!whatsapp || templates !== null) };
}
type Loaded = Awaited<ReturnType<typeof loadContext>>;

function pickFlow(flows: FlowListItem[], wanted: string): FlowListItem {
  const id = (wanted ?? '').trim();
  if (UUID.test(id)) {
    const found = flows.find((f) => f.id === id.toLowerCase());
    if (!found) throw new McpToolError('Fluxo não encontrado.');
    return found;
  }
  const name = norm(id);
  if (!name) throw new McpToolError('Diga qual fluxo: o id ou o nome.');
  const exact = flows.filter((f) => norm(f.name) === name);
  const hits = exact.length ? exact : flows.filter((f) => norm(f.name).includes(name));
  if (hits.length === 1) return hits[0];
  if (!hits.length) throw new McpToolError(`Não achei o fluxo "${id}". Existem: ${flows.map((f) => f.name).join(', ') || 'nenhum'}.`);
  throw new McpToolError(`Há mais de um fluxo para "${id}": ${hits.map((f) => `${f.name} (${f.id})`).join(', ')}. Use o id.`);
}

interface Draft {
  id: string;
  name: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
  live_version: number | null;
  updated_at: string;
}
const DRAFT = 'id, name, nodes, edges, live_version, updated_at';

async function loadDraft(ctx: McpContext, id: string): Promise<Draft> {
  const { data, error } = await ctx.db.from('flows').select(DRAFT).eq('id', id).maybeSingle();
  dbFail(error, 'abrir o fluxo');
  if (!data) throw new McpToolError('Este fluxo não existe mais.');
  return data as Draft;
}

async function loadLive(ctx: McpContext, draft: Draft): Promise<Draft> {
  if (!draft.live_version) throw new McpToolError(`"${draft.name}" não está no ar.`);
  const { data, error } = await ctx.db.from('flow_versions').select('name, nodes, edges').eq('flow_id', draft.id).eq('version', draft.live_version).maybeSingle();
  dbFail(error, 'abrir a versão que está no ar');
  if (!data) throw new McpToolError('Não achei a versão que está no ar.');
  return { ...draft, ...(data as Pick<Draft, 'name' | 'nodes' | 'edges'>) };
}

type Which = 'rascunho' | 'no_ar';
async function open(ctx: McpContext, flows: FlowListItem[], wanted: string, version: Which = 'rascunho'): Promise<Draft> {
  const draft = await loadDraft(ctx, pickFlow(flows, wanted).id);
  return version === 'no_ar' ? loadLive(ctx, draft) : draft;
}

function review(flow: { id?: string; nodes: FlowNode[]; edges: FlowEdge[] }, c: Loaded) {
  const issues = validateFlow(flow.nodes, flow.edges, c.known, flow.id);
  const of = (level: 'error' | 'warning') => issues.filter((i) => i.level === level).map((i) => (i.nodeId ? `${i.message} [bloco ${i.nodeId}]` : i.message));
  const errors = of('error');
  return {
    pode_publicar: errors.length === 0 && c.zernioOk,
    erros: errors,
    avisos: of('warning'),
    ...(c.zernioOk ? {} : { aviso_geral: 'A Zernio não respondeu agora, então contas e modelos não foram conferidos.' }),
  };
}

// ---- Consultar ----

/** O que existe para montar um fluxo, com os ids que os blocos pedem. */
export async function opcoesParaFluxos(ctx: McpContext) {
  needAdmin(ctx, 'mexer nos fluxos');
  const [c, team] = await Promise.all([loadContext(ctx), ctx.db.from('team_members').select('user_id, email, full_name, approved')]);
  dbFail(team.error, 'ler a equipe');
  const instagram = c.accounts.filter((a) => a.platform === 'instagram');
  const lists = await Promise.all(instagram.map(async (a) => ({ accountId: a._id, page: await listInstagramPosts(a._id).catch(() => null) })));
  const posts = lists.flatMap(({ accountId, page }) =>
    page && page !== 'denied' ? page.posts.map((p) => ({ id: p.id, accountId, legenda: p.caption, url: p.url, publicado_em: p.at ? formatDateTimePt(p.at) : '' })) : [],
  );
  const people = (team.data ?? []) as { user_id: string; email: string; full_name: string | null; approved: boolean }[];
  return {
    ...(c.zernioOk ? {} : { aviso: 'A Zernio não respondeu agora: contas e modelos podem estar faltando.' }),
    contas: c.accounts.map((a) => ({ id: a._id, nome: accountLabel(a), canal: a.platform })),
    etapas: c.open.map((s) => ({ id: s.id, nome: c.names.stage(s.id) })),
    etiquetas: c.tags.map((t) => ({ id: t.id, nome: t.name })),
    responsaveis: people.filter((p) => p.approved).map((p) => ({ id: p.user_id, nome: memberName(p) })),
    fluxos: c.flows.map((f) => ({ id: f.id, nome: f.name, situacao: SITUATION(f) })),
    modelos_aprovados: (c.templates ?? []).filter(usableInFlow).map((t) => ({ accountId: c.whatsapp, name: t.name, language: t.language, body: bodyOf(t), variaveis: variablesOf(bodyOf(t)).length })),
    posts_do_instagram: posts,
    ...(lists.some((l) => l.page === 'denied') ? { aviso_posts: NO_COMMENTS_ACCESS } : {}),
    tipos_de_bloco: (Object.keys(TYPE_LABEL) as NodeType[]).map((type) => ({ tipo: type, nome: TYPE_LABEL[type], para_que: BLOCK_HELP[type] })),
    regras: [
      'Do Instagram para o WhatsApp: bloco whatsapp, com a saída normal (Chegou) e timeout (Não chegou). Dali em diante o mesmo fluxo fala pelo WhatsApp, com as respostas guardadas. O bloco já põe o código e o link: não monte um botão com wa.me à mão.',
      'Os textos de message, question e whatsapp podem repetir uma resposta guardada com {{código_do_campo}}, e o primeiro nome com {{nome}}. Sem valor, o espaço some.',
      'Agente de IA vindo do Instagram: agent antes do bloco whatsapp conversa no Instagram; agent ligado em Chegou conversa no WhatsApp. O administrador liga cada caso na tela do agente (Flows > Agente de IA), e os dois começam desligados. Sem isso, o fluxo não começa e os outros atendem.',
      'Quem chega sem o código é reconhecido pelo phoneField, e o robô pergunta se é a pessoa antes de continuar.',
      'Todo fluxo tem pelo menos um bloco trigger, ligado ao primeiro bloco. Pode haver mais de um: por exemplo, um para comentário e outro para mensagem.',
      'Para guardar uma resposta: question → setField. O valor é o último texto da pessoa ou o nome da opção tocada.',
      'Retomada (follow-up): question ligada a uma saída timeout. variants (até 4) faz o texto variar de pessoa para pessoa. Em fluxo com agent, followMode ai faz a IA escrever a partir da conversa (followGuide orienta; messages fica de reserva). Cada retomada com IA usa créditos, e testar_fluxo não a aciona: o ensaio dela é no botão Testar da tela.',
      'Cada opção sem link tem a saída opt:<id>. Quem escreve outra coisa segue pela saída normal. Opção sem ligação própria também segue pela saída normal.',
      'O bloco lead mostra no card as respostas guardadas antes dele. Bloco lead antes da pergunta deixa a resposta de fora.',
      'Quem só comentou no Instagram recebe uma única mensagem até responder: use um botão ou uma pergunta nela.',
      'Comentário vale em todos os posts ou só nos marcados em posts; o anúncio feito a partir do post marcado também conta. Um fluxo com o post marcado ganha do que vale para todos.',
      'Quem clica em um anúncio de mensagem costuma escrever o que quiser: o trigger ad começa o fluxo sem depender de palavra, e ganha dos outros começos. Use ads para dizer quais anúncios.',
      'Comentário em live tem começo próprio (trigger live): o comment não vale para live. Em live não há resposta pública, só a mensagem no privado.',
      'Depois de 24 horas sem resposta, só sai message com via template, que precisa do telefone da pessoa.',
      'Modelo: até 3 em 24 horas por pessoa e por telefone, 2 telefones por pessoa em 30 dias e 1.500 por dia no total. Do nome vai só o primeiro.',
      'Telefone digitado que já é de outro card não altera esse card: quem digitou ganha o próprio, com aviso nas respostas.',
      'WhatsApp: até 3 opções viram botões; de 4 a 10, uma lista; um link sozinho vira botão; link junto de opções vai escrito no texto.',
      'Instagram: até 3 botões ou até 13 respostas rápidas. Botão de link pode ir junto dos outros.',
    ],
  };
}

const startOf = (n: FlowNode, c: Pick<Loaded, 'names'>) => {
  const w = (n.data.keywords ?? []).map((k) => k.value).filter(Boolean);
  const kind = { comment: 'comentário', live: 'comentário em live', ad: 'clique em anúncio', keyword: 'mensagem', first: 'primeira mensagem', any: 'qualquer mensagem' }[n.data.trigger ?? 'keyword'];
  const posts = n.data.trigger === 'comment' && n.data.posts ? `, em ${n.data.posts.length} post(s) marcado(s)` : '';
  return `${kind}${w.length ? `: ${w.join(', ')}` : ''}${posts} (${n.data.accountId ? (c.names.account(n.data.accountId) ?? 'conta não encontrada') : 'qualquer conta'})`;
};

export async function listarFluxos(ctx: McpContext) {
  needAdmin(ctx, 'ver os fluxos');
  const c = await loadContext(ctx);
  return {
    fluxos: c.flows.map((f) => ({
      id: f.id,
      nome: f.name,
      situacao: SITUATION(f),
      comeca_com: f.nodes.filter((n) => n.type === 'trigger').map((n) => startOf(n, c)),
      entradas: f.started,
      leads: f.leads,
      no_meio_agora: f.waiting,
      alterado_em: formatDateTimePt(f.updated_at),
      ...(f.published_at ? { publicado_em: formatDateTimePt(f.published_at) } : {}),
    })),
  };
}

export async function verFluxo(ctx: McpContext, args: { fluxo: string; versao?: Which }) {
  needAdmin(ctx, 'ver os fluxos');
  const c = await loadContext(ctx);
  const flow = await open(ctx, c.flows, args.fluxo, args.versao);
  const item = c.flows.find((f) => f.id === flow.id)!;
  return {
    id: flow.id,
    nome: flow.name,
    situacao: SITUATION(item),
    mostrando: args.versao === 'no_ar' ? `versão ${flow.live_version}, que está no ar` : 'rascunho',
    revisao: flow.updated_at,
    canais: channelsOf(flow.nodes, c.known.accounts),
    blocos: describeFlow(flow, c.names, c.known.accounts),
    conferencia: review(flow, c),
  };
}

const PERIOD_DAYS = { hoje: 0, '7_dias': 7, '30_dias': 30 } as const;
const TOTAL: Record<string, string> = {
  started: 'entradas', sent: 'mensagens_enviadas', lead: 'leads_criados_ou_atualizados', finished: 'chegaram_ao_fim', handoff: 'passaram_para_a_equipe',
  invalid: 'respostas_em_formato_errado', timeout: 'nao_responderam_no_prazo', blocked_window: 'mensagens_barradas_pelas_24_horas', failed: 'envios_que_falharam', opted_out: 'pediram_para_sair',
};

export async function resultadosDoFluxo(ctx: McpContext, args: { fluxo: string; periodo?: keyof typeof PERIOD_DAYS | 'tudo' }) {
  needAdmin(ctx, 'ver os resultados dos fluxos');
  const c = await loadContext(ctx);
  const draft = await open(ctx, c.flows, args.fluxo);
  // Quem passou pelos blocos passou pela versão publicada; sem ela, vale o rascunho.
  const flow = !draft.live_version ? draft : await loadLive(ctx, draft);
  const period = args.periodo ?? 'tudo';
  let since: string | null = null;
  if (period !== 'tudo') {
    // Meia-noite de Brasília, que não tem horário de verão.
    const day = new Date(ctx.now.getTime() - 3 * 3_600_000 - PERIOD_DAYS[period] * 86_400_000).toISOString().slice(0, 10);
    since = `${day}T00:00:00-03:00`;
  }
  const { data, error } = await ctx.db.rpc('flow_stats', { p_id: flow.id, p_since: since });
  dbFail(error, 'ler os resultados');
  const stats = data as { nodes: Record<string, number>; totals: Record<string, number> };
  const item = c.flows.find((f) => f.id === flow.id)!;
  return {
    fluxo: flow.name,
    situacao: SITUATION(item),
    periodo: period.replace('_', ' '),
    totais: Object.fromEntries(Object.entries(TOTAL).map(([k, label]) => [label, stats.totals[k] ?? 0])),
    esperando_agora: item.waiting,
    // O começo não registra passagem: quem entrou está em “entradas”.
    pessoas_por_bloco: describeFlow(flow, c.names, c.known.accounts, stats.nodes).filter((b) => b.tipo !== 'trigger').map(({ id, tipo, nome, pessoas }) => ({ id, tipo, nome, pessoas })),
  };
}

export interface TestarFluxoArgs {
  fluxo: string;
  versao?: Which;
  canal?: FlowPlatform;
  passos: { escreve?: string; escreve_pelo_anuncio?: string; comenta?: string; comenta_na_live?: string; toca?: string; espera?: boolean; chega_no_whatsapp?: 'com_codigo' | 'sem_codigo'; segue?: boolean }[];
}

const shown = (l: SimLine, platform: FlowPlatform) => {
  if (l.from === 'note') return { nota: l.text };
  if (l.from !== 'robot') return { [l.from === 'person' ? (l.ad ? 'pessoa_veio_do_anuncio' : 'pessoa') : l.live ? 'pessoa_comentou_na_live' : 'pessoa_comentou']: l.text };
  const taps = [...(l.message.buttons ?? []), ...(l.message.quickReplies ?? [])] as { title: string; url?: string }[];
  return {
    [l.public ? 'robo_no_comentario' : l.on === 'whatsapp' && platform === 'instagram' ? 'robo_no_whatsapp' : 'robo']: l.message.text ?? '',
    ...(l.message.mediaUrl ? { midia: l.message.mediaType ?? 'image' } : {}),
    ...(taps.length ? { aparece_como: shapeOf(l.on ?? platform, l.message), opcoes: taps.map((t) => (t.url ? `${t.title} (${t.url})` : t.title)) } : {}),
  };
};

/** O mesmo “Testar” da tela: roda o motor de verdade sem enviar nem gravar. */
export async function testarFluxo(ctx: McpContext, args: TestarFluxoArgs) {
  needAdmin(ctx, 'testar os fluxos');
  const c = await loadContext(ctx);
  const draft = await open(ctx, c.flows, args.fluxo, args.versao);
  const flow = { id: draft.id, name: draft.name, version: 0, nodes: draft.nodes, edges: draft.edges };
  const platform = args.canal ?? channelsOf(flow.nodes, c.known.accounts)[0] ?? 'instagram';
  const account = flow.nodes.filter((n) => n.type === 'trigger').map((n) => n.data.accountId).find((id) => id && c.known.accounts.find((a) => a.id === id)?.platform === platform);
  let sim: SimState = startSim(platform, account ?? '');
  for (const [i, step] of args.passos.entries()) {
    const where = `Passo ${i + 1}`;
    const { segue, ...act } = step;
    if (segue !== undefined) sim = { ...sim, follows: segue };
    const acts = Object.values(act).filter((v) => v !== undefined && v !== false).length;
    if (!acts && segue !== undefined) continue;
    if (acts !== 1) throw new McpToolError(`${where}: use um só entre escreve, escreve_pelo_anuncio, comenta, comenta_na_live, toca, chega_no_whatsapp e espera.`);
    if (step.espera) {
      if (!sim.wait?.wakeAt) throw new McpToolError(`${where}: o fluxo não está esperando nenhum prazo neste ponto.`);
      sim = await simWait(flow, sim, c.names);
    } else if (step.chega_no_whatsapp) {
      if (!sim.bridge || sim.bridge.asking) throw new McpToolError(`${where}: a pessoa ainda não recebeu o botão do WhatsApp neste ponto, ou já chegou.`);
      sim = await simArrive(flow, sim, step.chega_no_whatsapp === 'com_codigo', c.names);
    } else if (step.toca !== undefined) {
      const taps = sim.lines.flatMap((l) => (l.from === 'robot' ? ([...(l.message.buttons ?? []), ...(l.message.quickReplies ?? [])] as { title: string; payload?: string }[]) : [])).filter((t) => t.payload);
      const tap = taps.findLast((t) => plain(t.title) === plain(step.toca!));
      if (!tap) throw new McpToolError(`${where}: não há a opção "${step.toca}" para tocar. Apareceram: ${taps.map((t) => t.title).join(', ') || 'nenhuma'}.`);
      sim = await simSay(flow, sim, { text: tap.title, payload: tap.payload }, c.names);
    } else sim = await simSay(flow, sim, { text: (step.escreve ?? step.escreve_pelo_anuncio ?? step.comenta ?? step.comenta_na_live)!, kind: step.comenta === undefined && step.comenta_na_live === undefined ? 'message' : 'comment', ad: step.escreve_pelo_anuncio !== undefined, live: step.comenta_na_live !== undefined }, c.names);
  }
  return {
    aviso: 'Ensaio: nada foi enviado nem gravado.',
    canal: platform,
    conversa: sim.lines.map((l) => shown(l, platform)),
    respostas_guardadas: sim.person.fields,
    agora: sim.bridge && sim.wait?.nodeId === sim.bridge.nodeId ? 'esperando a pessoa chegar no WhatsApp' : sim.bridge?.asking ? 'esperando a pessoa confirmar que é ela' : sim.wait ? (sim.wait.waiting === 'time' ? 'esperando o tempo passar' : 'esperando a pessoa responder') : 'parado',
    passou_por: sim.visited,
  };
}

// ---- Alterar ----

export interface SalvarFluxoArgs extends FlowChange {
  fluxo?: string;
  revisao?: string;
  copiar_de?: string;
  nome?: string;
}

/** Cria ou muda o rascunho. O que está no ar só muda ao publicar. */
export async function salvarFluxo(ctx: McpContext, args: SalvarFluxoArgs) {
  await needWrite(ctx);
  needAdmin(ctx, 'mexer nos fluxos');
  const c = await loadContext(ctx);
  const name = args.nome?.trim().replace(/\s+/g, ' ');
  if (args.fluxo && args.copiar_de) throw new McpToolError('Use copiar_de só ao criar um fluxo novo.');

  let base: Pick<Draft, 'nodes' | 'edges'> & Partial<Draft> = { nodes: [], edges: [] };
  if (args.fluxo) {
    base = await open(ctx, c.flows, args.fluxo);
    if (!args.revisao) throw new McpToolError('Informe a revisao que ver_fluxo devolveu, para não gravar por cima da mudança de outra pessoa.');
    if (args.revisao !== base.updated_at) throw new McpToolError('O fluxo mudou depois que você o leu. Abra de novo com ver_fluxo e refaça a mudança.');
  } else {
    if (!name) throw new McpToolError('Dê um nome ao fluxo novo.');
    if (args.copiar_de) {
      const from = await open(ctx, c.flows, args.copiar_de);
      base = { nodes: from.nodes, edges: from.edges };
    }
  }

  const { nodes, edges, lost } = applyChange(base, args);
  const row = { name: name || base.name, nodes, edges };
  const saved = base.id
    ? await ctx.db.from('flows').update(row).eq('id', base.id).eq('updated_at', base.updated_at!).select(DRAFT).maybeSingle()
    : await ctx.db.from('flows').insert(row).select(DRAFT).single();
  dbFail(saved.error, 'salvar o fluxo');
  if (!saved.data) throw new McpToolError('O fluxo mudou em outra janela enquanto eu salvava. Abra de novo com ver_fluxo e refaça a mudança.');
  const flow = saved.data as Draft;
  return {
    salvo: true,
    id: flow.id,
    nome: flow.name,
    revisao: flow.updated_at,
    no_ar: !flow.live_version ? 'não: é um rascunho' : 'a versão publicada continua a mesma; esta mudança só vale depois de publicar',
    ...(lost ? { ligacoes_removidas: lost } : {}),
    blocos: describeFlow(flow, c.names, c.known.accounts).map(({ id, tipo, nome, saidas }) => ({ id, tipo, nome, saidas })),
    conferencia: review(flow, c),
  };
}

export async function tirarFluxoDoAr(ctx: McpContext, args: { fluxo: string }) {
  await needWrite(ctx);
  needAdmin(ctx, 'tirar fluxos do ar');
  const flow = pickFlow(await loadList(ctx), args.fluxo);
  if (!flow.live) return { alterado: false, aviso: `"${flow.name}" já está fora do ar.` };
  const { data, error } = await ctx.db.rpc('flow_unpublish', { p_id: flow.id });
  dbFail(error, 'tirar o fluxo do ar');
  return { alterado: true, fluxo: flow.name, pessoas_que_estavam_no_meio: data as number };
}

// ---- Pôr no ar ----

/** A partir daqui o robô responde gente de verdade: vale a chave de envio, a conferência e a revisão lida. */
export async function publicarFluxo(ctx: McpContext, args: { fluxo: string; revisao: string }) {
  await needSend(ctx, 'publicar um fluxo');
  needAdmin(ctx, 'publicar fluxos');
  const c = await loadContext(ctx, { fresh: true });
  const flow = await open(ctx, c.flows, args.fluxo);
  if (args.revisao !== flow.updated_at) throw new McpToolError('O fluxo mudou depois que você o leu. Abra de novo com ver_fluxo antes de publicar.');
  if (!c.zernioOk) throw new McpToolError('A Zernio não respondeu, então não dá para conferir as contas e os modelos. Tente de novo em instantes.');
  const check = review(flow, c);
  if (check.erros.length) throw new McpToolError(`O fluxo não foi publicado. Corrija antes: ${check.erros.join(' ')}`);
  const { data, error } = await ctx.db.rpc('flow_publish', { p_id: flow.id, p_expected: flow.updated_at });
  dbFail(error, 'publicar o fluxo');
  return {
    publicado: true,
    fluxo: flow.name,
    versao: data as number,
    comeca_com: flow.nodes.filter((n) => n.type === 'trigger').map((n) => startOf(n, c)),
    avisos: check.avisos,
  };
}
