import { plain } from './fields';
import { nextNode } from './match';
import { waitsForOption } from './run';
import { durationMs, INVALID, TIMEOUT, TYPE_LABEL, type FlowEdge, type FlowNode, type FlowPlatform } from './types';

/** Confere o fluxo antes de publicar. Erro impede; aviso só alerta. */
export interface FlowIssue {
  level: 'error' | 'warning';
  message: string;
  nodeId?: string;
}

export interface FlowKnown {
  /** Etapas em andamento, etiquetas e outros fluxos que existem. */
  stageIds: Set<string>;
  tagIds: Set<string>;
  liveFlows: { id: string; name: string; nodes: FlowNode[] }[];
  accounts: { id: string; platform: FlowPlatform | string }[];
}

export const nodeName = (n: FlowNode) => n.data.label?.trim() || TYPE_LABEL[n.type];

/** Saídas possíveis de um bloco, para desenhar as bolinhas e conferir as ligações. */
export function outputsOf(n: FlowNode): { handle?: string; label?: string }[] {
  switch (n.type) {
    case 'condition':
      return [{ handle: 'true', label: 'Sim' }, { handle: 'false', label: 'Não' }];
    case 'split':
      return (n.data.paths ?? []).map((p) => ({ handle: `path:${p.id}`, label: `${p.name} · ${p.weight}%` }));
    case 'setField':
      return [{}, ...(n.data.fieldType && n.data.fieldType !== 'text' ? [{ handle: INVALID, label: 'Não é válido' }] : [])];
    case 'message':
    case 'question': {
      const options = (n.data.options ?? []).filter((o) => !o.url).map((o) => ({ handle: `opt:${o.id}`, label: o.title || 'Botão' }));
      const main = options.length ? { label: 'Outra resposta' } : {};
      return [...options, main, ...(n.type === 'question' && n.data.amount ? [{ handle: TIMEOUT, label: 'Não respondeu' }] : [])];
    }
    case 'goTo':
    case 'handoff':
      return [];
    default:
      return [{}];
  }
}

const isUrl = (v: string | undefined) => !!v && /^https?:\/\/\S+\.\S+/i.test(v.trim());

export function validateFlow(nodes: FlowNode[], edges: FlowEdge[], known: FlowKnown, selfId?: string): FlowIssue[] {
  const issues: FlowIssue[] = [];
  const add = (level: FlowIssue['level'], message: string, n?: FlowNode) => issues.push({ level, message, nodeId: n?.id });
  const triggers = nodes.filter((n) => n.type === 'trigger');
  if (!triggers.length) add('error', 'Falta o bloco “Começa quando”.');

  // Quem é alcançado a partir de um gatilho.
  const reached = new Set<string>();
  const queue = triggers.map((n) => n.id);
  while (queue.length) {
    const id = queue.pop()!;
    if (reached.has(id)) continue;
    reached.add(id);
    for (const e of edges) if (e.source === id) queue.push(e.target);
  }
  const fieldsSet = new Set(nodes.filter((n) => n.type === 'setField' && n.data.field).map((n) => n.data.field!));
  const fromComment = triggers.length > 0 && triggers.every((t) => t.data.trigger === 'comment');

  const onlyWhatsapp = triggers.length > 0 && triggers.every((t) => known.accounts.find((a) => a.id === t.data.accountId)?.platform === 'whatsapp');

  for (const n of nodes) {
    const d = n.data;
    if (n.type !== 'trigger' && !reached.has(n.id)) {
      add('warning', `“${nodeName(n)}” está solto: ninguém chega nele.`, n);
      continue;
    }
    switch (n.type) {
      case 'trigger': {
        const kind = d.trigger ?? 'keyword';
        const words = (d.keywords ?? []).filter((k) => k.value.trim());
        if (kind === 'keyword' && !words.length) add('error', 'Escreva a palavra que começa o fluxo.', n);
        if (kind === 'comment' && !words.length) add('warning', 'Sem palavra escolhida, qualquer comentário começa o fluxo.', n);
        if (!nextNode({ nodes, edges }, n.id)) add('error', 'O começo do fluxo não está ligado a nenhum bloco.', n);
        const platform = known.accounts.find((a) => a.id === d.accountId)?.platform;
        if (kind === 'comment' && platform === 'whatsapp') add('error', 'WhatsApp não tem comentários. Escolha outro começo ou outra conta.', n);
        if ((kind === 'any' || kind === 'first') && platform !== 'instagram')
          add('warning', 'Este começo também responde a quem chega por anúncio no WhatsApp. Se não for a ideia, escolha uma conta do Instagram ou uma palavra.', n);
        for (const other of known.liveFlows) {
          if (other.id === selfId) continue;
          for (const t of other.nodes.filter((x) => x.type === 'trigger' && (x.data.trigger ?? 'keyword') === kind)) {
            if (t.data.accountId && d.accountId && t.data.accountId !== d.accountId) continue;
            const same = words.find((k) => (t.data.keywords ?? []).some((o) => plain(o.value) === plain(k.value)));
            if (same) add('warning', `A palavra “${same.value}” já começa o fluxo “${other.name}”, que está no ar. Só um dos dois vai responder.`, n);
          }
        }
        break;
      }
      case 'message':
      case 'question': {
        const filled = (d.messages ?? []).filter((m) => m.text?.trim() || m.mediaUrl?.trim());
        if (!filled.length) add('error', `“${nodeName(n)}” está sem texto.`, n);
        for (const m of filled) {
          if (m.mediaUrl && !isUrl(m.mediaUrl)) add('error', `“${nodeName(n)}”: o endereço da mídia precisa começar com https://.`, n);
          if ((m.text ?? '').length > 1000) add('error', `“${nodeName(n)}”: o texto passa de 1.000 letras.`, n);
        }
        const options = d.options ?? [];
        if (options.some((o) => !o.title.trim())) add('error', `“${nodeName(n)}” tem um botão sem nome.`, n);
        if (options.some((o) => o.title.length > 20)) add('error', `“${nodeName(n)}”: o nome do botão pode ter até 20 letras.`, n);
        if (options.some((o) => o.url !== undefined && !isUrl(o.url))) add('error', `“${nodeName(n)}” tem um botão com link inválido.`, n);
        const max = d.optionStyle === 'quick' ? 13 : 3;
        if (options.length > max) add('error', `“${nodeName(n)}”: são até ${max} ${d.optionStyle === 'quick' ? 'respostas rápidas' : 'botões'}.`, n);
        const last = filled.at(-1);
        if (options.length && last && !last.text?.trim()) add('error', `“${nodeName(n)}”: a mensagem com botões precisa de um texto.`, n);
        if (options.length && d.optionStyle !== 'quick' && (last?.text ?? '').length > 640 && !onlyWhatsapp)
          add('error', `“${nodeName(n)}”: no Instagram, o texto com botões pode ter até 640 letras.`, n);
        if (fromComment && filled.some((m) => m.mediaUrl) && triggers.some((t) => nextNode({ nodes, edges }, t.id)?.id === n.id))
          add('warning', `“${nodeName(n)}”: a mídia não chega para quem só comentou. O Instagram aceita texto e botões até a pessoa responder.`, n);
        if (fromComment && filled.length > 1 && triggers.some((t) => nextNode({ nodes, edges }, t.id)?.id === n.id))
          add('warning', `“${nodeName(n)}”: quem só comentou recebe apenas a primeira mensagem, até responder no Direct.`, n);
        if (waitsForOption({ nodes, edges }, n.id)) {
          for (const o of options)
            if (o.url === undefined && !nextNode({ nodes, edges }, n.id, `opt:${o.id}`)) add('warning', `“${nodeName(n)}”: o botão “${o.title}” não leva a nenhum bloco.`, n);
          if (!nextNode({ nodes, edges }, n.id)) add('warning', `“${nodeName(n)}”: quem escrever outra coisa em vez de tocar no botão fica sem resposta. Ligue a saída “Outra resposta”.`, n);
        }
        break;
      }
      case 'commentReply':
        if (!d.text?.trim()) add('error', 'Escreva a resposta do comentário.', n);
        if (!fromComment) add('warning', '“Responder comentário” só funciona quando o fluxo começa por comentário.', n);
        break;
      case 'delay':
        if (!d.amount || d.amount <= 0) add('error', 'Diga quanto tempo esperar.', n);
        else if (durationMs(d.amount, d.unit) >= 24 * 3_600_000)
          add('warning', 'Depois de 24 horas sem a pessoa escrever, as mensagens seguintes não saem (regra do Instagram e do WhatsApp).', n);
        break;
      case 'condition':
        if (!d.conditions?.length) add('error', `“${nodeName(n)}” está sem regra.`, n);
        for (const c of d.conditions ?? []) {
          if (c.field === 'tag' && !known.tagIds.has(c.value)) add('error', `“${nodeName(n)}”: escolha a etiqueta.`, n);
          else if (c.op !== 'exists' && c.op !== 'notExists' && !c.value.trim()) add('error', `“${nodeName(n)}” tem uma regra sem valor.`, n);
          if (c.field.startsWith('field:') && !fieldsSet.has(c.field.slice(6))) add('warning', `“${nodeName(n)}” usa um campo que este fluxo não guarda.`, n);
        }
        break;
      case 'split':
        if ((d.paths ?? []).reduce((s, p) => s + p.weight, 0) !== 100) add('error', 'A soma dos caminhos do teste A/B precisa dar 100%.', n);
        break;
      case 'setField':
        if (!d.field) add('error', 'Dê um nome ao campo que guarda a resposta.', n);
        break;
      case 'tag':
        if (!d.tagId || !known.tagIds.has(d.tagId)) add('error', 'Escolha a etiqueta.', n);
        break;
      case 'lead':
        if (!d.stageId || !known.stageIds.has(d.stageId)) add('error', 'Escolha o funil e a etapa do lead.', n);
        if (d.phoneField && !fieldsSet.has(d.phoneField)) add('warning', 'O bloco de lead usa um telefone que este fluxo não guarda.', n);
        break;
      case 'goTo':
        if (!d.flowId) add('error', 'Escolha para qual fluxo ir.', n);
        else if (d.flowId === selfId) add('error', 'Um fluxo não pode ir para ele mesmo.', n);
        else if (!known.liveFlows.some((f) => f.id === d.flowId)) add('warning', 'O fluxo de destino não está no ar.', n);
        break;
      case 'handoff':
      case 'optOut':
        break;
    }
  }

  // Quem só comentou recebe uma mensagem até responder: a segunda, sem resposta no meio, não sai.
  if (fromComment) {
    const seen = new Set<string>();
    const warned = new Set<string>();
    const walk = (id: string, sent: boolean) => {
      const n = nodes.find((x) => x.id === id);
      if (!n || seen.has(`${id}:${sent}`)) return;
      seen.add(`${id}:${sent}`);
      const talks = n.type === 'message' || n.type === 'question';
      if (talks && sent && !warned.has(id)) {
        warned.add(id);
        add('warning', `“${nodeName(n)}” pode não sair: quem só comentou recebe uma mensagem até responder. Coloque um botão ou uma Pergunta antes.`, n);
      }
      const waits = n.type === 'question' || waitsForOption({ nodes, edges }, id);
      for (const e of edges) if (e.source === id && (!waits || e.sourceHandle === TIMEOUT)) walk(e.target, sent || talks);
    };
    for (const t of triggers) walk(t.id, false);
  }

  // Volta sem pergunta nem espera no meio repetiria mensagens sem parar.
  const pauses = (n: FlowNode) => n.type === 'question' || n.type === 'delay' || waitsForOption({ nodes, edges }, n.id);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const state = new Map<string, 1 | 2>();
  const loops = (id: string): boolean => {
    const n = byId.get(id);
    if (!n || state.get(id) === 2 || pauses(n)) return false;
    if (state.get(id) === 1) return true;
    state.set(id, 1);
    const hit = edges.some((e) => e.source === id && loops(e.target));
    state.set(id, 2);
    return hit;
  };
  for (const n of nodes) {
    if (reached.has(n.id) && loops(n.id)) {
      add('error', 'O fluxo dá voltas sem esperar a pessoa. Coloque uma Pergunta ou um Esperar no meio.', n);
      break;
    }
  }
  return issues;
}

