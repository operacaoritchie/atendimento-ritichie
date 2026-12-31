import { MAX_REPLIES_DEFAULT } from '@/lib/agent/types';
import { WA_TEXT } from './bridge';
import { asksAgain } from './run';
import { INVALID, replyTexts, RETRIES, TIMEOUT, TYPE_LABEL, type FlowCondition, type FlowEdge, type FlowNode, type FlowNodeData, type NodeType } from './types';
import { outputsOf } from './validate';

/** O que a tela precisa saber de cada bloco: cor, ajuda, resumo, tamanho e valores iniciais. */

/** Cor do topo do cartão. Todas aguentam letra branca. */
export const BLOCK_COLOR: Record<NodeType, string> = {
  trigger: '#0f7a55',
  agent: '#211d14',
  message: '#2563c9',
  question: '#2563c9',
  commentReply: '#2563c9',
  whatsapp: '#2563c9',
  delay: '#7046b8',
  condition: '#a35a00',
  split: '#7046b8',
  goTo: '#7046b8',
  setField: '#52606f',
  tag: '#52606f',
  handoff: '#b03a1c',
  optOut: '#b03a1c',
  lead: '#87661a',
};

export const BLOCK_HELP: Record<NodeType, string> = {
  agent: 'Conduz a conversa usando só a base aprovada. Quando não souber, chama a equipe.',
  trigger: 'O que faz o fluxo começar: uma palavra, um comentário ou o clique em um anúncio.',
  message: 'Fala com a pessoa no privado ou, depois das 24 horas, com um modelo do WhatsApp.',
  question: 'Envia a pergunta e espera a pessoa responder.',
  commentReply: 'Responde em público, embaixo do comentário da pessoa, com até 3 textos sorteados.',
  whatsapp: 'Manda no Instagram um botão para o WhatsApp e espera a pessoa chegar. O mesmo fluxo continua lá, com as respostas dela.',
  delay: 'Segura o fluxo por minutos, horas ou dias.',
  condition: 'Separa o caminho conforme a resposta, uma etiqueta, um campo guardado ou se a pessoa segue a conta.',
  split: 'Divide as pessoas em caminhos diferentes para comparar.',
  goTo: 'Continua em outro fluxo que esteja no ar.',
  setField: 'Guarda a última resposta da pessoa. Se for telefone ou e-mail, confere o formato.',
  tag: 'Coloca ou tira uma etiqueta.',
  handoff: 'Avisa a equipe e para o robô nesta conversa por 24 horas, ou só avisa e deixa os botões funcionando.',
  optOut: 'A pessoa deixa de receber mensagens automáticas.',
  lead: 'Cria o card no funil escolhido ou atualiza o card que já existe.',
};

/** A lista de blocos, por assunto. */
export const PALETTE_GROUPS: { name: string; types: NodeType[] }[] = [
  { name: 'Agente', types: ['agent'] },
  { name: 'Mensagens', types: ['message', 'question', 'commentReply', 'whatsapp'] },
  { name: 'Caminhos', types: ['condition', 'delay', 'split', 'goTo'] },
  { name: 'Ações', types: ['setField', 'tag', 'lead', 'handoff', 'optOut'] },
];

const DEFAULTS: Partial<Record<NodeType, FlowNodeData>> = {
  trigger: { trigger: 'keyword', keywords: [] },
  agent: { maxReplies: MAX_REPLIES_DEFAULT, amount: 2, unit: 'hours', can: { answers: true, buttons: true, notes: true } },
  message: { messages: [{ text: '' }] },
  question: { messages: [{ text: '' }] },
  whatsapp: { text: 'Para continuar, toque no botão e mande a mensagem que já vai pronta. 👇', buttonText: 'Abrir o WhatsApp', waText: WA_TEXT, amount: 2, unit: 'hours' },
  delay: { amount: 1, unit: 'hours' },
  condition: { logic: 'and', conditions: [{ field: 'message', op: 'contains', value: '' }] },
  split: { paths: [{ id: 'a', name: 'A', weight: 50 }, { id: 'b', name: 'B', weight: 50 }] },
  setField: { fieldType: 'text' },
  lead: { tagIds: [] },
};

/** O que a lista de blocos põe no arraste para o quadro reconhecer. */
export const DRAG_TYPE = 'application/x-zerncrm-bloco';

export const newId = (): string => Math.random().toString(36).slice(2, 10);

export const newBlock = (type: NodeType, position: { x: number; y: number }, data?: FlowNodeData): FlowNode => ({
  id: newId(),
  type,
  position,
  data: { ...structuredClone(DEFAULTS[type] ?? {}), ...data },
});

export const newEdge = (source: string, target: string, sourceHandle?: string | null): FlowEdge => ({
  id: newId(),
  source,
  target,
  sourceHandle: sourceHandle ?? null,
});

/** Liga dois blocos. Cada saída leva a um lugar só: a ligação nova substitui a antiga. */
export function connect(edges: FlowEdge[], source: string, target: string | null, handle?: string | null): FlowEdge[] {
  const rest = edges.filter((e) => e.source !== source || (e.sourceHandle || null) !== (handle || null));
  return target ? [...rest, newEdge(source, target, handle)] : rest;
}

/** Tira ligações de blocos ou saídas que não existem mais (botão apagado, por exemplo). */
export function cleanEdges(nodes: FlowNode[], edges: FlowEdge[]): FlowEdge[] {
  const outs = new Map(nodes.map((n) => [n.id, new Set(outputsOf(n).map((o) => o.handle ?? ''))]));
  return edges.filter((e) => outs.has(e.target) && outs.get(e.source)?.has(e.sourceHandle ?? ''));
}

// ── Conteúdo, tamanho e saídas, iguais no cartão e nas linhas ──

export const BLOCK_W = 260;
/** Topo colorido. A entrada, e a saída de quem só tem uma, ficam no meio dele. */
export const HEAD_H = 36;
export const OUT_H = 32;
/** Altura das linhas de texto, dos balões e das etiquetas do cartão. */
export const LINE_H = 18;
export const BUBBLE_PAD = 14;
export const CHIP_H = 26;
export const BODY_PAD = 10;
export const BODY_GAP = 6;

/** Uma parte do corpo do cartão. */
export type BodyPart =
  | { kind: 'bubble' | 'empty'; text: string; lines: number }
  | { kind: 'media' | 'link' | 'note' | 'wait' | 'text'; text: string };

const MAX_LINES = 6;
const MAX_MESSAGES = 3;
const MAX_RULES = 3;
const TEXT_W = 214;
/** Largura aproximada de cada letra, com 13px. Serve para reservar a altura sem medir na tela. */
const charWidth = (c: string): number =>
  /[iljtfr.,:;!'|()\[\] ]/.test(c) ? 4 : /[mwMW@%]/.test(c) ? 11 : /[A-Z0-9ÁÉÍÓÚÂÊÔÃÕÇ$]/.test(c) ? 8.6 : c.codePointAt(0)! > 0x2190 ? 17 : 7.2;

/** Linha em branco não ocupa lugar no cartão. */
export const compact = (text: string): string => text.trim().replace(/\s*\n\s*/g, '\n');

/** Quantas linhas o texto ocupa no balão, até o limite. */
export function textLines(text: string, max = MAX_LINES): number {
  let lines = 0;
  for (const part of compact(text).split('\n')) {
    lines++;
    let used = 0;
    for (const word of part.split(/(?<= )/)) {
      const width = [...word].reduce((w, c) => w + charWidth(c), 0);
      if (used && used + width > TEXT_W) {
        lines++;
        used = 0;
      }
      lines += Math.max(0, Math.ceil(width / TEXT_W) - 1);
      used = width > TEXT_W ? width % TEXT_W : used + width;
    }
    if (lines >= max) return max;
  }
  return lines;
}

const bubble = (text: string, max?: number): BodyPart => ({ kind: 'bubble', text: compact(text), lines: textLines(text, max) });
const MEDIA: Record<string, string> = { image: 'Imagem', video: 'Vídeo', audio: 'Áudio', file: 'PDF' };
const OP: Record<string, string> = { equals: 'é', notEquals: 'não é', contains: 'contém', exists: 'está preenchido', notExists: 'está vazio', gt: 'maior que', lt: 'menor que' };
const FIELD: Record<string, string> = { message: 'Resposta', name: 'Nome', platform: 'Canal' };
const PLATFORM: Record<string, string> = { instagram: 'Instagram', whatsapp: 'WhatsApp' };

function ruleText(c: FlowCondition, names?: Names): string {
  const not = c.op === 'notEquals';
  if (c.field === 'follows') return not ? 'Não segue a conta' : 'Segue a conta';
  if (c.field === 'tag') return `${not ? 'Não tem' : 'Tem'} a etiqueta ${names?.tag(c.value) ?? '…'}`;
  const field = FIELD[c.field] ?? c.field.replace(/^field:/, '').replaceAll('_', ' ');
  if (c.op === 'exists' || c.op === 'notExists') return `${field} ${OP[c.op]}`;
  return `${field} ${OP[c.op]} “${c.field === 'platform' ? (PLATFORM[c.value] ?? c.value) : c.value.trim() || '…'}”`;
}

/** O que o cartão mostra embaixo do topo. Os nomes só trocam o texto, nunca o tamanho. */
export function blockBody(n: FlowNode, names?: Names): BodyPart[] {
  const d = n.data;
  const summary = (): BodyPart => ({ kind: 'text', text: names ? blockSummary(n, names) : '…' });
  switch (n.type) {
    case 'trigger':
      return [bubble(startsWith(d), 3), ...(d.exclude?.length ? [{ kind: 'note' as const, text: `Menos: ${d.exclude.join(', ')}` }] : []), { ...summary(), kind: 'note' } as BodyPart];
    case 'message':
    case 'question': {
      if (n.type === 'message' && d.via === 'template')
        return d.template?.name ? [{ kind: 'note', text: `Modelo: ${d.template.name}` }, bubble(d.template.body || '…')] : [{ kind: 'empty', text: 'Escolha o modelo', lines: 1 }];
      const filled = (d.messages ?? []).filter((m) => m.text?.trim() || m.mediaUrl);
      const parts = filled.slice(0, MAX_MESSAGES).flatMap((m, i): BodyPart[] => [
        ...(i && m.pause ? [{ kind: 'wait' as const, text: `Espera ${durationLabel(m.pause, 'seconds')}` }] : []),
        ...(m.text?.trim() ? [bubble(m.text)] : []),
        ...(m.mediaUrl ? [{ kind: 'media' as const, text: MEDIA[m.mediaType ?? 'image'] }] : []),
      ]);
      if (!parts.length) parts.push({ kind: 'empty', text: 'Escreva o texto', lines: 1 });
      if (filled.length > MAX_MESSAGES) parts.push({ kind: 'note', text: `+ ${filled.length - MAX_MESSAGES} ${filled.length - MAX_MESSAGES === 1 ? 'mensagem' : 'mensagens'}` });
      for (const o of d.options ?? []) if (o.url !== undefined && o.url !== '') parts.push({ kind: 'link', text: o.title || 'Botão' });
      if (n.type === 'question') parts.push({ kind: 'wait', text: d.amount ? `Espera a resposta por ${durationLabel(d.amount, d.unit)}` : 'Espera a resposta' });
      return parts;
    }
    case 'commentReply': {
      const texts = replyTexts(d);
      if (!texts.length) return [{ kind: 'empty', text: 'Escreva a resposta', lines: 1 }];
      return [bubble(texts[0]), ...(texts.length > 1 ? [{ kind: 'note' as const, text: `Sorteia ${texts.length} respostas` }] : [])];
    }
    case 'whatsapp':
      return [
        d.text?.trim() ? bubble(d.text) : { kind: 'empty', text: 'Escreva o texto', lines: 1 },
        { kind: 'link', text: d.buttonText?.trim() || 'Abrir o WhatsApp' },
        { kind: 'wait', text: d.amount ? `Espera chegar por ${durationLabel(d.amount, d.unit)}` : 'Diga quanto esperar' },
      ];
    case 'condition': {
      const rules = d.conditions ?? [];
      if (!rules.length) return [{ kind: 'empty', text: 'Escolha a regra', lines: 1 }];
      const rest = rules.length - MAX_RULES;
      return [
        ...rules.slice(0, MAX_RULES).map((c, i): BodyPart => ({ kind: 'text', text: `${i ? (d.logic === 'or' ? 'ou ' : 'e ') : ''}${ruleText(c, names)}` })),
        ...(rest > 0 ? [{ kind: 'note' as const, text: `+ ${rest} ${rest === 1 ? 'regra' : 'regras'}` }] : []),
      ];
    }
    case 'agent':
      return [
        bubble(d.can?.answers ? 'Tira dúvidas, explica os valores, combina o dia e o horário e oferece a reserva.' : 'Combina o dia e o horário e oferece a reserva.'),
        ...(d.can?.notes ? [{ kind: 'text' as const, text: 'Anota no card: área, dia e horário' }] : []),
        { kind: 'note', text: `Até ${repliesLabel(d.maxReplies || MAX_REPLIES_DEFAULT)}` },
        { kind: 'wait', text: d.amount ? `Espera a resposta por ${durationLabel(d.amount, d.unit)}` : 'Espera a resposta' },
      ];
    case 'split':
      return [{ kind: 'text', text: 'Divide as pessoas' }];
    case 'setField':
      return [
        { kind: 'text', text: d.fieldLabel || d.field ? `Campo: ${d.fieldLabel || d.field}` : 'Escolha o campo' },
        ...(asksAgain(d) ? [{ kind: 'note' as const, text: `Pede de novo até ${d.retries || RETRIES} ${(d.retries || RETRIES) === 1 ? 'vez' : 'vezes'}` }] : []),
      ];
    default:
      return [summary()];
  }
}

export const partHeight = (p: BodyPart): number =>
  p.kind === 'bubble' || p.kind === 'empty' ? p.lines * LINE_H + BUBBLE_PAD : p.kind === 'media' || p.kind === 'link' || p.kind === 'wait' ? CHIP_H : LINE_H;
const measured = new WeakMap<FlowNodeData, { type: NodeType; top: number }>();
/** Do topo até a primeira saída. Guardado por conteúdo: arrastar um bloco refaz todas as linhas a cada quadro. */
const rowsTop = (n: FlowNode): number => {
  const known = measured.get(n.data);
  if (known?.type === n.type) return known.top;
  const parts = blockBody(n);
  const top = HEAD_H + BODY_PAD * 2 + parts.reduce((h, p) => h + partHeight(p), 0) + (parts.length - 1) * BODY_GAP;
  measured.set(n.data, { type: n.type, top });
  return top;
};
export const bodyHeight = (n: FlowNode): number => rowsTop(n) - HEAD_H;

export const hasRows = (n: FlowNode): boolean => outputsOf(n).some((o) => o.label);
export const blockHeight = (n: FlowNode): number => rowsTop(n) + (hasRows(n) ? outputsOf(n).length * OUT_H + 6 : 0);
export function outputY(n: FlowNode, handle?: string | null): number {
  if (!hasRows(n)) return HEAD_H / 2;
  const i = Math.max(0, outputsOf(n).findIndex((o) => (o.handle ?? '') === (handle ?? '')));
  return rowsTop(n) + i * OUT_H + OUT_H / 2;
}

/** Largura do cartão e das colunas antes do cartão que mostra a mensagem. */
const OLD_COL = 262;
export const COL_GAP = 72;
const TIGHT = 8;

/**
 * Abre espaço em um desenho feito com o cartão antigo, que era menor: afasta as colunas e desce quem ficaria coberto.
 * Se tudo já cabe, devolve a mesma lista. Só muda posições.
 */
export function spread(nodes: FlowNode[]): FlowNode[] {
  const touches = (a: FlowNode, p: At, b: FlowNode, q: At, pad: number) =>
    Math.abs(p.x - q.x) < BLOCK_W + pad && p.y < q.y + blockHeight(b) + pad && q.y < p.y + blockHeight(a) + pad;
  if (!nodes.some((a, i) => nodes.slice(i + 1).some((b) => touches(a, a.position, b, b.position, TIGHT)))) return nodes;
  const left = Math.min(...nodes.map((n) => n.position.x));
  const scale = (BLOCK_W + COL_GAP) / OLD_COL;
  const at = new Map<string, At>();
  const placed: FlowNode[] = [];
  for (const n of [...nodes].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)) {
    const p = { x: Math.round(left + (n.position.x - left) * scale), y: n.position.y };
    for (let hit = placed.find((m) => touches(n, p, m, at.get(m.id)!, 24)); hit; hit = placed.find((m) => touches(n, p, m, at.get(m.id)!, 24))) p.y = at.get(hit.id)!.y + blockHeight(hit) + 36;
    at.set(n.id, p);
    placed.push(n);
  }
  return nodes.map((n) => ({ ...n, position: at.get(n.id)! }));
}

/** Menor zoom em que ainda dá para ler os blocos. */
export const READ_ZOOM = 0.55;
/** Desenho maior que a tela abre no começo do fluxo. Null: cabe inteiro. */
export function openAt(nodes: FlowNode[], screen: { width: number; height: number }): { x: number; y: number; zoom: number } | null {
  const start = nodes.find((n) => n.type === 'trigger') ?? nodes[0];
  if (!start) return null;
  const size = (from: (n: FlowNode) => number, to: (n: FlowNode) => number) => Math.max(...nodes.map(to)) - Math.min(...nodes.map(from));
  const width = size((n) => n.position.x, (n) => n.position.x + BLOCK_W);
  const height = size((n) => n.position.y, (n) => n.position.y + blockHeight(n));
  if (width * READ_ZOOM <= screen.width - 90 && height * READ_ZOOM <= screen.height - 60) return null;
  const zoom = 0.8;
  return { x: 28 - start.position.x * zoom, y: Math.min(160, screen.height / 4) - start.position.y * zoom, zoom };
}

/** Até onde dá para afastar: o bastante para o desenho inteiro caber na tela, por mais comprido que seja. */
export function farthestZoom(nodes: FlowNode[]): number {
  if (!nodes.length) return 0.25;
  const [xs, ys] = [nodes.map((n) => n.position.x), nodes.map((n) => n.position.y)];
  const width = Math.max(...xs) - Math.min(...xs) + BLOCK_W;
  const height = Math.max(...nodes.map((n) => n.position.y + blockHeight(n))) - Math.min(...ys);
  return Math.min(0.25, 280 / Math.max(width, height));
}

type At = { x: number; y: number };
/**
 * Pontas de uma ligação: sai sempre da bolinha da saída e chega sempre na entrada, à esquerda do outro bloco.
 * `centerX` e `centerY` dizem onde a linha dobra: logo depois da bolinha e, quando ela volta para trás, no vão entre os blocos.
 */
export function lineEnds(a: FlowNode, from: At, b: FlowNode, to: At, handle?: string | null) {
  const i = Math.max(0, outputsOf(a).findIndex((o) => (o.handle ?? '') === (handle ?? '')));
  const sx = from.x + BLOCK_W;
  const tx = to.x;
  // Saídas do mesmo bloco dobram em pontos diferentes para uma linha não cobrir a outra.
  const offset = 18 + (i % 4) * 8;
  const aBottom = from.y + blockHeight(a);
  const bBottom = to.y + blockHeight(b);
  // No mesmo vão, quem sobe passa por baixo de quem desce.
  const lane = (top: number, bottom: number, shift: number) => (top + bottom) / 2 + shift * Math.min(8, (bottom - top) / 4);
  const centerY =
    to.y >= aBottom ? lane(aBottom, to.y, (i % 3) - 1) : from.y >= bBottom ? lane(bBottom, from.y, 1) : Math.max(aBottom, bBottom) + offset;
  return { sx, sy: from.y + outputY(a, handle), tx, ty: to.y + HEAD_H / 2, offset, centerX: sx + Math.min(offset, Math.max(0, tx - sx) / 2), centerY };
}

const SHORT = 24;
/**
 * Caminho da ligação, em retas. O jeito simples vem primeiro; se ele passaria por trás de algum bloco,
 * a linha dá a volta por cima ou por baixo. Uma linha escondida parece terminar no bloco errado.
 */
export function lineRoute(a: FlowNode, from: At, b: FlowNode, to: At, handle: string | null, blocks: FlowNode[]): At[] {
  const { sx, sy, tx, ty, offset, centerX, centerY } = lineEnds(a, from, b, to, handle);
  const start = { x: sx, y: sy };
  const end = { x: tx, y: ty };
  const box = (n: FlowNode, at: At, pad: number) => ({ left: at.x - pad, right: at.x + BLOCK_W + pad, top: at.y - pad, bottom: at.y + blockHeight(n) + pad });
  // Nas próprias pontas a linha encosta na borda; dos outros blocos ela guarda distância.
  const boxes = [box(a, from, -1), box(b, to, -1), ...blocks.filter((n) => n.id !== a.id && n.id !== b.id).map((n) => box(n, n.position, 4))];
  const clear = (points: At[]) =>
    points.slice(1).every((q, i) => {
      const p = points[i];
      return !boxes.some((r) => Math.max(p.x, q.x) > r.left && Math.min(p.x, q.x) < r.right && Math.max(p.y, q.y) > r.top && Math.min(p.y, q.y) < r.bottom);
    });
  const ahead = tx - sx >= SHORT;
  const before = ahead ? Math.max(centerX, tx - offset) : tx - offset;
  const bend = (x: number): At[] => [start, { x, y: sy }, { x, y: ty }, end];
  const around = (y: number): At[] => {
    const x = ahead ? centerX : sx + offset;
    return [start, { x, y: sy }, { x, y }, { x: before, y }, { x: before, y: ty }, end];
  };
  const simple = ahead ? [bend(centerX), bend(before)] : [around(centerY)];
  const lanes = boxes.flatMap((r) => [r.top - offset, r.bottom + offset]).sort((p, q) => Math.abs(sy - p) + Math.abs(p - ty) - Math.abs(sy - q) - Math.abs(q - ty));
  return simple.find(clear) ?? lanes.map(around).find(clear) ?? simple[0];
}

/**
 * Linha para um bloco à direita: uma curva leve, que sai e chega na horizontal.
 * Null quando o destino não está à direita: aí ela dá a volta, por `lineRoute`.
 */
export function lineCurve(from: At, to: At): string | null {
  const dx = to.x - from.x;
  if (dx < SHORT) return null;
  const pull = Math.min(dx / 2, 160);
  return `M ${from.x} ${from.y} C ${from.x + pull} ${from.y} ${to.x - pull} ${to.y} ${to.x} ${to.y}`;
}

/** Retas com os cantos arredondados, no formato do SVG. */
export function linePath(points: At[], radius = 10): string {
  const list = points.filter((p, i) => !i || p.x !== points[i - 1].x || p.y !== points[i - 1].y);
  const toward = (p: At, q: At, d: number) => {
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    return `${p.x + ((q.x - p.x) * d) / len} ${p.y + ((q.y - p.y) * d) / len}`;
  };
  return list
    .map((p, i) => {
      const [prev, next] = [list[i - 1], list[i + 1]];
      if (!prev) return `M ${p.x} ${p.y}`;
      if (!next) return `L ${p.x} ${p.y}`;
      const r = Math.min(radius, Math.hypot(p.x - prev.x, p.y - prev.y) / 2, Math.hypot(next.x - p.x, next.y - p.y) / 2);
      return `L ${toward(p, prev, r)} Q ${p.x} ${p.y} ${toward(p, next, r)}`;
    })
    .join(' ');
}

/** Último bloco do caminho principal: a saída normal ou, se não houver, o primeiro botão ligado. */
export function lastInLine(nodes: FlowNode[], edges: FlowEdge[]): FlowNode | undefined {
  let at = nodes.find((n) => n.type === 'trigger');
  const seen = new Set<string>();
  while (at && !seen.has(at.id)) {
    seen.add(at.id);
    const outs = edges.filter((e) => e.source === at!.id && e.sourceHandle !== TIMEOUT && e.sourceHandle !== INVALID);
    const edge = outs.find((e) => !e.sourceHandle) ?? outs[0];
    const next = edge && nodes.find((n) => n.id === edge.target);
    if (!next) break;
    at = next;
  }
  return at;
}

/** Altura reservada para um bloco que acabou de nascer. */
const NEW_H = 140;
/** Lugar livre perto de onde o bloco deveria entrar. */
export function freeSpot(nodes: FlowNode[], want: { x: number; y: number }): { x: number; y: number } {
  const spot = { ...want };
  const hit = () =>
    nodes.find((n) => Math.abs(n.position.x - spot.x) < BLOCK_W + 10 && spot.y < n.position.y + blockHeight(n) + 10 && spot.y + NEW_H + 10 > n.position.y);
  for (let i = 0, n = hit(); n && i < 200; i++, n = hit()) spot.y = n.position.y + blockHeight(n) + 40;
  return spot;
}

// ── Resumo de uma linha no cartão ──

export interface Names {
  stage: (id?: string) => string | undefined;
  tag: (id?: string) => string | undefined;
  flow: (id?: string) => string | undefined;
  account: (id?: string) => string | undefined;
}

const UNIT: Record<string, [string, string]> = {
  seconds: ['segundo', 'segundos'],
  minutes: ['minuto', 'minutos'],
  hours: ['hora', 'horas'],
  days: ['dia', 'dias'],
};
export const durationLabel = (amount?: number, unit?: string): string => {
  const [one, many] = UNIT[unit ?? 'minutes'];
  return `${amount ?? 0} ${amount === 1 ? one : many}`;
};

const repliesLabel = (n: number) => `${n} ${n === 1 ? 'resposta' : 'respostas'}`;

const words = (d: FlowNodeData) => (d.keywords ?? []).map((k) => k.value.trim()).filter(Boolean).join(', ');

/** O que faz o fluxo começar, em uma frase. */
function startsWith(d: FlowNodeData): string {
  const w = words(d);
  switch (d.trigger ?? 'keyword') {
    case 'comment':
      return w ? `Comentou ${w}` : 'Comentou qualquer coisa';
    case 'live':
      return w ? `Comentou ${w} na live` : 'Comentou qualquer coisa na live';
    case 'ad':
      return 'Clicou no anúncio';
    case 'first':
      return 'Primeira mensagem';
    case 'any':
      return 'Qualquer mensagem';
    default:
      return w ? `Escreveu ${w}` : 'Escreveu a palavra';
  }
}

export function blockTitle(n: FlowNode): string {
  return n.data.label?.trim() || (n.type === 'trigger' ? startsWith(n.data) : TYPE_LABEL[n.type]);
}

export function blockSummary(n: FlowNode, names: Names): string {
  const d = n.data;
  switch (n.type) {
    case 'trigger':
      if (d.trigger === 'comment' && d.posts) return d.posts.length === 1 ? 'Em 1 post marcado' : `Em ${d.posts.length} posts marcados`;
      if (d.trigger === 'ad' && d.adList) return d.adList.length === 1 ? d.adList[0].name : `${d.adList.length} escolhidos na lista`;
      if (d.trigger === 'ad' && d.ads) return `Anúncios com: ${d.ads.join(', ') || 'nada escolhido'}`;
      return d.accountId ? (names.account(d.accountId) ?? 'Conta não encontrada') : 'Qualquer conta';
    case 'message':
    case 'question': {
      if (n.type === 'message' && d.via === 'template') return d.template?.name ? `Modelo: ${d.template.name}` : 'Escolha o modelo';
      const first = d.messages?.find((m) => m.text?.trim() || m.mediaUrl);
      return first ? first.text?.trim() || 'Mídia' : 'Escreva o texto';
    }
    case 'commentReply':
      return replyTexts(d).length > 1 ? `Sorteia ${replyTexts(d).length} respostas` : replyTexts(d)[0] || 'Escreva a resposta';
    case 'agent':
      return `Até ${repliesLabel(d.maxReplies || MAX_REPLIES_DEFAULT)}`;
    case 'whatsapp':
      return d.waNumber?.trim() ? `Para ${d.waNumber.trim()}` : 'Escreva o número do WhatsApp';
    case 'delay':
      return durationLabel(d.amount, d.unit);
    case 'condition':
      if (d.conditions?.length === 1 && d.conditions[0].field === 'follows') return d.conditions[0].op === 'notEquals' ? 'Não segue a conta' : 'Segue a conta';
      return `${d.conditions?.length ?? 0} ${d.conditions?.length === 1 ? 'regra' : 'regras'}`;
    case 'split':
      return (d.paths ?? []).map((p) => `${p.weight}%`).join(' / ');
    case 'setField':
      return d.fieldLabel || d.field || 'Escolha o campo';
    case 'tag':
      return `${d.remove ? 'Tira' : 'Coloca'}: ${names.tag(d.tagId) ?? 'escolha a etiqueta'}`;
    case 'lead':
      return names.stage(d.stageId) ?? 'Escolha o funil';
    case 'goTo':
      return names.flow(d.flowId) ?? 'Escolha o fluxo';
    case 'handoff':
      return d.keepButtons ? 'Avisa a equipe, botões continuam' : 'Robô para por 24 horas';
    case 'optOut':
      return 'Até escrever VOLTAR';
  }
}
