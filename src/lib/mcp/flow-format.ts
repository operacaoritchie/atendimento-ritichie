import { z } from 'zod';
import { BLOCK_W, blockHeight, blockSummary, blockTitle, cleanEdges, COL_GAP, connect, freeSpot, newBlock, newId, type Names } from '@/lib/flows/blocks';
import { BASE_MAX, MAX_REPLIES_LIMIT } from '@/lib/agent/types';
import { fieldSlug } from '@/lib/flows/fields';
import { forChannel, LIST_BUTTON, WA_BUTTONS } from '@/lib/flows/message';
import { channelsAt } from '@/lib/flows/moment';
import type { OutMessage } from '@/lib/flows/run';
import { MAX_PAUSE, MAX_RETRIES, TYPE_LABEL, type FlowEdge, type FlowNode, type FlowNodeData, type FlowPlatform, type NodeType } from '@/lib/flows/types';
import { outputsOf } from '@/lib/flows/validate';
import { McpToolError } from './tools';

/** Como um fluxo entra e sai pelo assistente (MCP): os mesmos campos que o editor grava, sem perda na ida e volta. */

const text = (max: number) => z.string().max(max);

/** Campo desconhecido é recusado: um nome errado não pode sumir calado. */
export const blockData = z.strictObject({
  label: text(80).optional().describe('Nome do bloco no quadro.'),
  trigger: z.enum(['comment', 'live', 'ad', 'keyword', 'first', 'any']).optional().describe('trigger: começa por palavra em comentário de post (comment), em comentário de live (live), primeira mensagem depois de clicar em um anúncio, com qualquer texto (ad), palavra na mensagem, primeira mensagem ou qualquer mensagem.'),
  accountId: text(100).optional().describe('trigger: conta do Instagram ou do WhatsApp (id em opcoes_para_fluxos).'),
  keywords: z.array(z.strictObject({ value: text(80), match: z.enum(['contains', 'exact', 'startsWith']) })).max(30).optional().describe('trigger: palavras. Maiúscula e acento não importam.'),
  ads: z.array(text(200)).min(1).max(30).optional().describe('trigger ad: só estes anúncios; parte do nome, ou o código, da campanha, do conjunto ou do anúncio. Sem isto, vale para qualquer anúncio.'),
  adList: z.array(z.strictObject({ id: text(60), name: text(300) })).min(1).max(100).optional().describe('trigger ad: só estes, escolhidos pelo código da campanha, do conjunto ou do anúncio. Campanha vale para todos os anúncios dela. Use ads ou adList.'),
  manual: z.boolean().optional().describe('trigger: a equipe pode iniciar este fluxo pelo botão Iniciar fluxo da conversa. Basta em um dos começos.'),
  exclude: z.array(text(80)).max(30).optional().describe('trigger: palavras que não ativam; a mensagem ou o comentário com uma delas não começa o fluxo.'),
  messages: z.array(z.strictObject({ text: text(1000).optional(), mediaUrl: text(2000).optional(), mediaType: z.enum(['image', 'video', 'audio', 'file']).optional(), pause: z.number().int().min(0).max(MAX_PAUSE).optional() })).max(10).optional().describe('message e question: mensagens, na ordem. mediaType file é PDF (no Instagram vai como link). pause: segundos de espera antes da mensagem, a partir da segunda.'),
  options: z.array(z.strictObject({ id: text(40).optional(), title: text(20), url: text(2000).optional() })).max(13).optional()
    .describe('message e question: opções de tocar, até 20 letras. Com url, abre um link; sem url, tem a sua própria saída. No WhatsApp: até 3 viram botões, de 4 a 10 viram lista, e um link sozinho vira botão.'),
  optionStyle: z.enum(['buttons', 'quick']).optional().describe('message e question: buttons (até 3) ou quick (respostas rápidas do Instagram, até 13, ou lista do WhatsApp, até 10). Sem isto, é escolhido pela quantidade.'),
  via: z.literal('template').optional().describe('message: manda um modelo aprovado do WhatsApp, que sai mesmo depois de 24 horas. Sem isto, é mensagem no privado.'),
  template: z
    .strictObject({
      accountId: text(100), name: text(200), language: text(20), body: text(1100),
      params: z.array(z.strictObject({ from: z.enum(['name', 'field', 'text']), value: text(1000).optional() })).max(20),
    })
    .optional()
    .describe('message com via template: um dos modelos de opcoes_para_fluxos e de onde sai cada variável, na ordem (name, field com o código do campo, ou text fixo).'),
  amount: z.number().min(0).max(100_000).optional().describe('delay: quanto esperar. question: prazo para responder (0 ou vazio: sem prazo). whatsapp: quanto esperar a pessoa chegar, até 24 horas.'),
  unit: z.enum(['seconds', 'minutes', 'hours', 'days']).optional(),
  posts: z.array(z.strictObject({ id: text(60), caption: text(80).optional(), url: text(500).optional() })).max(50).optional().describe('trigger por comentário: só nestes posts (id em posts_do_instagram, de opcoes_para_fluxos). Sem isto, vale para todos os posts.'),
  text: text(1000).optional().describe('commentReply: resposta pública no comentário. whatsapp: mensagem que vai no Instagram com o botão, até 640 letras.'),
  buttonText: text(20).optional().describe('whatsapp: nome do botão que abre o WhatsApp.'),
  waNumber: text(30).optional().describe('whatsapp: número com DDD que recebe a pessoa. Precisa ser o WhatsApp conectado ao CRM.'),
  waText: text(500).optional().describe('whatsapp: texto pronto que a pessoa manda. O código que a identifica entra sozinho no fim.'),
  moreTexts: z.array(text(1000)).max(2).optional().describe('commentReply: até 2 outras respostas; o robô sorteia uma para cada pessoa.'),
  variants: z.array(text(1000)).max(4).optional().describe('question: outras formas de dizer a pergunta, para a retomada não sair igual para todos; o robô sorteia entre elas e o texto do bloco.'),
  followMode: z.literal('ai').optional().describe('question na saída “Não respondeu”, em fluxo com agent: a IA escreve a retomada a partir da conversa. messages fica de reserva.'),
  followGuide: text(1000).optional().describe('question com followMode ai: orientação da clínica para a retomada.'),
  logic: z.enum(['and', 'or']).optional().describe('condition: todas as regras ou qualquer uma.'),
  conditions: z.array(z.strictObject({ field: text(60), op: z.enum(['equals', 'notEquals', 'contains', 'exists', 'notExists', 'gt', 'lt']), value: text(500) })).max(10).optional().describe('condition: field é message, name, platform, tag (value é o id da etiqueta), follows (segue a conta no Instagram; op equals ou notEquals, value vazio) ou field:<código>. follows só dá resposta depois que a pessoa responde no Direct; antes disso vale como quem segue.'),
  paths: z.array(z.strictObject({ id: text(40), name: text(40), weight: z.number().min(0).max(100) })).max(6).optional().describe('split: caminhos do teste A/B; a soma dos pesos é 100.'),
  field: text(40).optional().describe('setField: código do campo. Sem isto, sai do fieldLabel.'),
  fieldLabel: text(60).optional().describe('setField: nome do campo. É assim que a resposta aparece no card.'),
  fieldType: z.enum(['text', 'phone', 'email', 'number', 'cpf']).optional().describe('setField: tipo; fora de text, o formato é conferido e existe a saída invalid.'),
  retryText: text(1000).optional().describe('setField com formato conferido: o que dizer para pedir de novo quando a resposta não vale. Sem isto, sai direto por invalid.'),
  retries: z.number().int().min(1).max(MAX_RETRIES).optional().describe('setField: quantas vezes pedir de novo antes de sair por invalid (padrão 2).'),
  tagId: text(60).optional().describe('tag: id da etiqueta.'),
  remove: z.boolean().optional().describe('tag: tirar em vez de colocar.'),
  stageId: text(60).optional().describe('lead: id da etapa em andamento.'),
  ownerId: text(60).optional().describe('lead: id do responsável.'),
  tagIds: z.array(text(60)).max(20).optional().describe('lead: ids das etiquetas do card.'),
  nameField: text(40).optional().describe('lead: campo que guarda o nome.'),
  phoneField: text(40).optional().describe('lead, message com via template ou whatsapp: campo que guarda o telefone. No whatsapp, reconhece quem apagou o código.'),
  moveExisting: z.boolean().optional().describe('lead: mover quem já está no CRM para esta etapa.'),
  keepButtons: z.boolean().optional().describe('handoff: avisa a equipe sem parar o robô; quem toca em um botão continua o fluxo até alguém da equipe responder. Sem isto, o robô para por 24 horas.'),
  base: text(BASE_MAX).optional().describe('agent: base aprovada (preços, datas, endereço, regras). O agente só responde o que está aqui. Onde ele conversa depende da posição: em fluxo que começa em conta do Instagram, antes do bloco whatsapp ele atende no Instagram, e depois de Chegou, no WhatsApp; cada caso só funciona com a chave dele ligada na tela do agente. Em fluxo que começa no WhatsApp, só palavra-chave exata. No ensaio (testar_fluxo) a IA não responde.'),
  maxReplies: z.number().int().min(1).max(MAX_REPLIES_LIMIT).optional().describe('agent: quantas respostas dá à mesma pessoa antes de passar para a equipe.'),
  can: z.strictObject({ answers: z.boolean().optional(), buttons: z.boolean().optional(), notes: z.boolean().optional() }).optional().describe('agent: o que está liberado. answers: responder dúvidas e valores; buttons: mandar botões; notes: anotar área, dia e horário.'),
  stages: z.array(text(60)).max(50).optional().describe('agent: ids das etapas em que ele responde. Sem isto, todas.'),
  interestStageId: text(60).optional().describe('agent: id da etapa para onde o card vai quando a pessoa escolhe o dia.'),
  flowId: text(60).optional().describe('goTo: id do fluxo de destino.'),
});

const TYPES = Object.keys(TYPE_LABEL) as [NodeType, ...NodeType[]];
const ID = /^[\w-]{1,60}$/;
const blockId = text(60).regex(ID).describe('Código do bloco: letras, números, _ e -.');
const exit = text(60).optional().describe('Saída: vazio (a normal, ou “Outra resposta” quando há opções), opt:<id da opção>, timeout, invalid, true, false ou path:<id>.');

export const blocksInput = z
  .array(z.strictObject({ id: blockId, tipo: z.enum(TYPES), dados: blockData }))
  .max(60)
  .optional()
  .describe('Blocos a criar ou trocar. Um bloco que já existe é trocado inteiro: mande todos os dados dele.');
export const linksInput = z
  .array(z.strictObject({ de: blockId, saida: exit, para: blockId.nullable().describe('Bloco de destino; null desliga a saída.') }))
  .max(200)
  .optional()
  .describe('Ligações a criar ou trocar. Cada saída leva a um bloco só.');

export interface FlowChange {
  blocos?: { id: string; tipo: NodeType; dados: z.infer<typeof blockData> }[];
  remover_blocos?: string[];
  ligacoes?: { de: string; saida?: string; para: string | null }[];
}

/** Completa o que a tela preencheria sozinha: código do campo, id e formato das opções. */
function complete(type: NodeType, raw: z.infer<typeof blockData>): FlowNodeData {
  const data = structuredClone(raw) as FlowNodeData;
  if (type === 'setField' && !data.field && data.fieldLabel) data.field = fieldSlug(data.fieldLabel);
  if (data.options) {
    const used = new Set(data.options.map((o) => o.id).filter(Boolean));
    data.options = data.options.map((o) => {
      if (o.id) return o;
      const base = fieldSlug(o.title) || newId();
      let id = base;
      for (let i = 2; used.has(id); i++) id = `${base.slice(0, 36)}_${i}`;
      used.add(id);
      return { ...o, id };
    });
    if (data.options.some((o) => !ID.test(o.id))) throw new McpToolError('O id de uma opção só pode ter letras, números, _ e -.');
    data.optionStyle ??= data.options.length > WA_BUTTONS && data.options.every((o) => o.url === undefined) ? 'quick' : 'buttons';
  }
  return data;
}

const COL = BLOCK_W + COL_GAP;
/** Desenho novo: uma coluna por passo, da esquerda para a direita. */
function arrange(nodes: FlowNode[], edges: FlowEdge[]): FlowNode[] {
  const depth = new Map(nodes.filter((n) => n.type === 'trigger').map((n) => [n.id, 0]));
  const queue = [...depth.keys()];
  for (let i = 0; i < queue.length; i++)
    for (const e of edges)
      if (e.source === queue[i] && !depth.has(e.target)) {
        depth.set(e.target, depth.get(queue[i])! + 1);
        queue.push(e.target);
      }
  const bottom = new Map<number, number>();
  return nodes.map((n) => {
    const col = depth.get(n.id) ?? 0;
    const y = bottom.get(col) ?? 0;
    bottom.set(col, y + blockHeight(n) + 40);
    return { ...n, position: { x: col * COL, y } };
  });
}

/** Aplica as mudanças sobre o desenho. O que não foi citado fica como está. */
export function applyChange(now: { nodes: FlowNode[]; edges: FlowEdge[] }, change: FlowChange): { nodes: FlowNode[]; edges: FlowEdge[]; lost: number } {
  const fresh = now.nodes.length === 0;
  let nodes = [...now.nodes];
  let edges = [...now.edges];
  for (const id of change.remover_blocos ?? []) {
    if (!nodes.some((n) => n.id === id)) throw new McpToolError(`Não existe o bloco "${id}" para remover.`);
    nodes = nodes.filter((n) => n.id !== id);
  }
  const added: string[] = [];
  const seen = new Set<string>();
  for (const b of change.blocos ?? []) {
    if (seen.has(b.id)) throw new McpToolError(`O bloco "${b.id}" veio duas vezes.`);
    seen.add(b.id);
    const data = complete(b.tipo, b.dados);
    const old = nodes.find((n) => n.id === b.id);
    if (old && old.type !== b.tipo) throw new McpToolError(`O bloco "${b.id}" é do tipo ${old.type}. Para trocar o tipo, remova e crie outro com outro código.`);
    if (old) nodes = nodes.map((n) => (n.id === b.id ? { ...n, data } : n));
    else {
      nodes.push({ ...newBlock(b.tipo, { x: 0, y: 0 }, data), id: b.id });
      added.push(b.id);
    }
  }
  for (const l of change.ligacoes ?? []) {
    const from = nodes.find((n) => n.id === l.de);
    if (!from) throw new McpToolError(`A ligação sai de "${l.de}", que não existe.`);
    if (l.para !== null && !nodes.some((n) => n.id === l.para)) throw new McpToolError(`A ligação leva a "${l.para}", que não existe.`);
    if (l.para !== null && nodes.find((n) => n.id === l.para)!.type === 'trigger') throw new McpToolError('Nenhuma ligação pode chegar em um bloco de começo.');
    const outs = outputsOf(from).map((o) => o.handle ?? '');
    if (l.para !== null && !outs.includes(l.saida ?? '')) {
      throw new McpToolError(`O bloco "${l.de}" não tem a saída "${l.saida ?? ''}". Saídas: ${outs.map((o) => o || '(normal)').join(', ') || 'nenhuma'}.`);
    }
    edges = connect(edges, l.de, l.para, l.saida || null);
  }
  const kept = cleanEdges(nodes, edges);
  if (fresh) nodes = arrange(nodes, kept);
  else
    for (const id of added) {
      const source = nodes.find((n) => n.id === kept.find((e) => e.target === id)?.source);
      const others = nodes.filter((n) => n.id !== id);
      const right = Math.max(0, ...others.map((n) => n.position.x));
      const want = source ? { x: source.position.x + COL, y: source.position.y } : { x: right + COL, y: 0 };
      nodes = nodes.map((n) => (n.id === id ? { ...n, position: freeSpot(others, want) } : n));
    }
  return { nodes, edges: kept, lost: edges.length - kept.length };
}

/** Canais em que o fluxo pode falar, pelas contas dos começos. */
export function channelsOf(nodes: FlowNode[], accounts: { id: string; platform: string }[]): FlowPlatform[] {
  const found = nodes
    .filter((n) => n.type === 'trigger')
    .flatMap((n): FlowPlatform[] => {
      if (!n.data.accountId) return ['instagram', 'whatsapp'];
      const p = accounts.find((a) => a.id === n.data.accountId)?.platform;
      return p === 'instagram' || p === 'whatsapp' ? [p] : [];
    });
  return [...new Set(found)];
}

/** Como as opções de uma mensagem chegam na tela da pessoa. */
export function shapeOf(platform: FlowPlatform, m: OutMessage): string | null {
  if (m.as === 'list') return `lista de tocar, aberta pelo botão “${LIST_BUTTON}”`;
  if (m.as === 'link') return 'um botão que abre o link';
  if (m.quickReplies?.length) return platform === 'instagram' ? 'respostas rápidas' : 'botões';
  return m.buttons?.length ? 'botões' : null;
}

function looks(n: FlowNode, platform: FlowPlatform): string | null {
  const options = (n.data.options ?? []).filter((o) => o.title.trim());
  if (!options.length || n.data.via === 'template') return null;
  const quick = n.data.optionStyle === 'quick' && options.every((o) => !o.url);
  const last = { text: n.data.messages?.at(-1)?.text ?? ' ' };
  const taps = options.map((o) => ({ title: o.title, url: o.url || undefined, payload: o.id }));
  return shapeOf(platform, forChannel(platform, quick ? { ...last, quickReplies: taps } : { ...last, buttons: taps })) ?? 'escritas no texto';
}

/** O desenho em palavras: cada bloco com os dados completos e para onde vai cada saída. */
export function describeFlow(flow: { nodes: FlowNode[]; edges: FlowEdge[] }, names: Names, accounts: { id: string; platform: string }[], people?: Record<string, number>) {
  const channels = channelsAt(flow.nodes, flow.edges, (id) => accounts.find((a) => a.id === id)?.platform);
  return flow.nodes.map((n) => {
    const shapes = [...(channels.get(n.id) ?? [])].flatMap((c) => {
      const s = looks(n, c);
      return s ? [`${c === 'whatsapp' ? 'WhatsApp' : 'Instagram'}: ${s}`] : [];
    });
    return {
      id: n.id,
      tipo: n.type,
      nome: blockTitle(n),
      resumo: blockSummary(n, names),
      ...(shapes.length ? { opcoes_aparecem_como: shapes } : {}),
      ...(people ? { pessoas: people[n.id] ?? 0 } : {}),
      dados: n.data,
      saidas: outputsOf(n).map((o) => ({
        saida: o.handle ?? '',
        ...(o.label ? { quando: o.label } : {}),
        para: flow.edges.find((e) => e.source === n.id && (e.sourceHandle ?? '') === (o.handle ?? ''))?.target ?? null,
      })),
    };
  });
}
