import { AGENT_EXITS, AGENT_FIELDS } from '@/lib/agent/types';
import { onlyExactWord, placesOf } from './agent-at';
import { WA_TEXT, waNumber } from './bridge';
import { plain, slotsOf } from './fields';
import { keywordHit, nextNode } from './match';
import { WA_BUTTONS, WA_LIST } from './message';
import { before, channelsAt, momentsOf, onlyOnWhatsapp } from './moment';
import { waitsForOption } from './run';
import { durationMs, INVALID, MAX_REPLIES, optionHandle, replyTexts, startsByComment, TIMEOUT, TYPE_LABEL, GUIDE_MAX, MAX_VARIANTS, variantTexts, type FlowEdge, type FlowNode, type FlowPlatform } from './types';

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
  /** Modelos aprovados do WhatsApp. Sem nada: a lista ainda não carregou. */
  templates?: Set<string>;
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
      if (n.type === 'message' && n.data.via === 'template') return [{}];
      const options = (n.data.options ?? []).filter((o) => !o.url).map((o) => ({ handle: `opt:${o.id}`, label: o.title || 'Botão' }));
      const main = options.length ? { label: 'Outra resposta' } : {};
      return [...options, main, ...(n.type === 'question' && n.data.amount ? [{ handle: TIMEOUT, label: 'Não respondeu' }] : [])];
    }
    case 'whatsapp':
      return [{ label: 'Chegou' }, { handle: TIMEOUT, label: 'Não chegou' }];
    case 'agent':
      return [...AGENT_EXITS.map((x) => ({ handle: optionHandle(x.id), label: x.label })), ...(n.data.amount ? [{ handle: TIMEOUT, label: 'Não respondeu' }] : [])];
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
  const agents = nodes.filter((n) => n.type === 'agent');
  const fieldsSet = new Set([...nodes.filter((n) => n.type === 'setField' && n.data.field).map((n) => n.data.field!), ...(agents.length ? AGENT_FIELDS.map((f) => f.key) : [])]);
  const fromComment = triggers.length > 0 && triggers.every((t) => startsByComment(t.data.trigger));
  // Em live não há resposta pública: só conta quem comentou em um post.
  const onPost = new Set<string>();
  const spread = (id: string) => {
    if (onPost.has(id)) return;
    onPost.add(id);
    for (const e of edges) if (e.source === id) spread(e.target);
  };
  for (const t of triggers) if (t.data.trigger === 'comment') spread(t.id);

  const channels = channelsAt(nodes, edges, (id) => known.accounts.find((a) => a.id === id)?.platform);

  const moments = momentsOf(nodes, edges);

  for (const n of nodes) {
    const d = n.data;
    const onlyWhatsapp = onlyOnWhatsapp(channels.get(n.id));
    if (n.type !== 'trigger' && !reached.has(n.id)) {
      add('warning', `“${nodeName(n)}” está solto: ninguém chega nele.`, n);
      continue;
    }
    if (n.type === 'message' || n.type === 'question' || n.type === 'whatsapp' || n.type === 'setField') {
      const slots = new Set([d.text, d.retryText, ...(d.messages ?? []).map((m) => m.text), ...variantTexts(d)].flatMap(slotsOf));
      const past = slots.size ? before(edges, n.id) : new Set<string>();
      for (const key of slots)
        if (key !== 'nome' && !(AGENT_FIELDS.some((f) => f.key === key) && agents.some((a) => past.has(a.id))) && !nodes.some((x) => x.type === 'setField' && x.data.field === key && past.has(x.id))) add('error', `“${nodeName(n)}” repete {{${key}}}, que o fluxo ainda não guardou.`, n);
    }
    switch (n.type) {
      case 'trigger': {
        const kind = d.trigger ?? 'keyword';
        const words = (d.keywords ?? []).filter((k) => k.value.trim());
        if (kind === 'keyword' && !words.length) add('error', 'Escreva a palavra que começa o fluxo.', n);
        if (startsByComment(kind) && !words.length) add('warning', 'Sem palavra escolhida, qualquer comentário começa o fluxo.', n);
        if (kind === 'comment' && d.posts && !d.posts.length) add('error', 'Marque pelo menos um post, ou escolha “Todos os posts”.', n);
        for (const k of words) if (d.exclude?.some((x) => plain(x) === plain(k.value))) add('warning', `A palavra “${k.value}” está nas duas listas: ela nunca começa o fluxo.`, n);
        if (kind === 'ad' && d.ads && !d.ads.some((a) => a.trim())) add('error', 'Escreva parte do nome da campanha, ou escolha “Qualquer anúncio”.', n);
        if (kind === 'ad' && d.adList && !d.adList.length) add('error', 'Marque pelo menos uma campanha ou um anúncio, ou escolha “Qualquer anúncio”.', n);
        if (kind === 'ad' && !d.ads && !d.adList) add('warning', 'Vale para todos os anúncios que abrem conversa. Se você anuncia mais de uma coisa, escolha a campanha.', n);
        if (!nextNode({ nodes, edges }, n.id)) add('error', 'O começo do fluxo não está ligado a nenhum bloco.', n);
        const platform = known.accounts.find((a) => a.id === d.accountId)?.platform;
        if (startsByComment(kind) && platform === 'whatsapp') add('error', 'WhatsApp não tem comentários. Escolha outro começo ou outra conta.', n);
        if ((kind === 'any' || kind === 'first') && platform !== 'instagram')
          add('warning', 'Este começo também responde a quem chega por anúncio no WhatsApp. Se não for a ideia, escolha uma conta do Instagram ou uma palavra.', n);
        for (const other of known.liveFlows) {
          if (other.id === selfId) continue;
          for (const t of other.nodes.filter((x) => x.type === 'trigger' && (x.data.trigger ?? 'keyword') === kind)) {
            if (t.data.accountId && d.accountId && t.data.accountId !== d.accountId) continue;
            // Post marcado ganha de “todos”: só disputam os dois que valem para todos ou os que marcam o mesmo post.
            if (kind === 'comment' && (d.posts || t.data.posts) && !d.posts?.some((p) => t.data.posts?.some((o) => o.id === p.id))) continue;
            if (kind === 'ad') {
              // Da lista vale o código; o nome serve para achar disputa com quem escolheu por nome.
              const [mine, theirs] = [d, t.data].map((x) => (x.ads || x.adList ? [...(x.ads ?? []), ...(x.adList ?? []).map((a) => a.name)].map(plain).filter(Boolean) : null));
              // Anúncio escolhido ganha de “qualquer anúncio”: só disputam dois do mesmo tipo.
              if (mine && theirs ? mine.some((a) => theirs.some((b) => a.includes(b) || b.includes(a))) : !mine && !theirs)
                add('warning', `O fluxo “${other.name}”, que está no ar, já começa pelos mesmos anúncios. Só um dos dois vai responder.`, n);
              continue;
            }
            const same = words.find((k) => (t.data.keywords ?? []).some((o) => plain(o.value) === plain(k.value)));
            if (same) add('warning', `A palavra “${same.value}” já começa o fluxo “${other.name}”, que está no ar. Só um dos dois vai responder.`, n);
          }
        }
        break;
      }
      case 'message':
      case 'question': {
        if (n.type === 'message' && d.via === 'template') {
          const t = d.template;
          if (!t?.name) add('error', `“${nodeName(n)}”: escolha o modelo do WhatsApp.`, n);
          else {
            if (known.templates && !known.templates.has(`${t.name}:${t.language}`)) add('error', `“${nodeName(n)}”: o modelo “${t.name}” não está aprovado.`, n);
            if (t.params.some((p) => p.from !== 'name' && !p.value?.trim())) add('error', `“${nodeName(n)}”: diga o que vai em cada variável do modelo.`, n);
          }
          const past = before(edges, n.id);
          const saved = new Set(nodes.filter((x) => x.type === 'setField' && x.data.field && past.has(x.id)).map((x) => x.data.field!));
          if (!d.phoneField && !onlyWhatsapp) add('error', `“${nodeName(n)}”: escolha o telefone que o fluxo guardou.`, n);
          else if (d.phoneField && !saved.has(d.phoneField)) add('error', `“${nodeName(n)}”: neste ponto o fluxo ainda não tem o telefone da pessoa.`, n);
          for (const p of t?.params ?? [])
            if (p.from === 'field' && p.value && !saved.has(p.value)) add('error', `“${nodeName(n)}” usa uma resposta que o fluxo ainda não guardou.`, n);
          break;
        }
        const at = moments.get(n.id);
        if (at?.has('closed')) {
          if (at.size === 1) add('error', `“${nodeName(n)}” não vai sair: já passaram 24 horas da última resposta. Troque para Modelo do WhatsApp.`, n);
          else add('warning', `“${nodeName(n)}” não sai para quem chega depois de 24 horas sem responder.`, n);
        }
        if (n.type === 'question') {
          if (variantTexts(d).length > MAX_VARIANTS) add('error', `“${nodeName(n)}”: são até ${MAX_VARIANTS} variações.`, n);
          if (variantTexts(d).some((t) => t.length > 1000)) add('error', `“${nodeName(n)}”: a variação passa de 1.000 letras.`, n);
          if (d.followMode === 'ai') {
            if (!agents.length) add('error', `“${nodeName(n)}”: só dá para escrever com IA em um fluxo com o Agente de IA.`, n);
            const here = placesOf(nodes, edges);
            if (agents.length && ![...(here.get(n.id) ?? [])].some((p) => agents.some((a) => here.get(a.id)?.has(p))))
              add('warning', `“${nodeName(n)}”: a IA não conversa neste ponto do fluxo, então aqui sai o texto do bloco.`, n);
            if (edges.some((e) => e.target === n.id && e.sourceHandle !== TIMEOUT)) add('error', `“${nodeName(n)}”: a retomada com IA só pode vir de uma saída “Não respondeu”.`, n);
            if ((d.followGuide ?? '').length > GUIDE_MAX) add('error', `“${nodeName(n)}”: a orientação passa de ${GUIDE_MAX} letras.`, n);
          }
        }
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
        const max = d.optionStyle !== 'quick' ? WA_BUTTONS : onlyWhatsapp ? WA_LIST : 13;
        if (options.length > max) add('error', `“${nodeName(n)}”: são até ${max} ${d.optionStyle !== 'quick' ? 'botões' : onlyWhatsapp ? 'opções no WhatsApp' : 'respostas rápidas'}.`, n);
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
            if (o.url === undefined && !nextNode({ nodes, edges }, n.id, `opt:${o.id}`) && !nextNode({ nodes, edges }, n.id)) add('warning', `“${nodeName(n)}”: o botão “${o.title}” não leva a nenhum bloco.`, n);
          if (!nextNode({ nodes, edges }, n.id)) add('warning', `“${nodeName(n)}”: quem escrever outra coisa em vez de tocar no botão fica sem resposta. Ligue a saída “Outra resposta”.`, n);
        }
        break;
      }
      case 'commentReply':
        if (!replyTexts(d).length) add('error', 'Escreva a resposta do comentário.', n);
        if (replyTexts(d).length > MAX_REPLIES) add('error', `São até ${MAX_REPLIES} respostas para o comentário.`, n);
        if (!onPost.has(n.id)) add('warning', '“Responder comentário” só funciona para quem comentou em um post.', n);
        break;
      case 'whatsapp': {
        const at = moments.get(n.id);
        if (onlyWhatsapp) add('warning', `“${nodeName(n)}”: aqui a pessoa já está no WhatsApp, então este bloco não faz nada.`, n);
        if (at?.has('closed')) add(at.size === 1 ? 'error' : 'warning', `“${nodeName(n)}” não sai para quem está há 24 horas sem responder no Instagram.`, n);
        if (!d.text?.trim()) add('error', `“${nodeName(n)}” está sem texto.`, n);
        if ((d.text ?? '').length > 640) add('error', `“${nodeName(n)}”: no Instagram, o texto com botões pode ter até 640 letras.`, n);
        if ((d.buttonText ?? '').length > 20) add('error', `“${nodeName(n)}”: o nome do botão pode ter até 20 letras.`, n);
        if (!waNumber(d.waNumber)) add('error', `“${nodeName(n)}”: escreva o número do WhatsApp com DDD.`, n);
        if (!d.amount || durationMs(d.amount, d.unit) > 24 * 3_600_000) add('error', `“${nodeName(n)}”: diga quanto tempo esperar, até 24 horas. É o tempo que o código vale.`, n);
        if (!nextNode({ nodes, edges }, n.id)) add('error', `“${nodeName(n)}”: ligue a saída “Chegou”.`, n);
        if (!nextNode({ nodes, edges }, n.id, TIMEOUT)) add('warning', `“${nodeName(n)}”: quem não chegar no WhatsApp para aqui, sem lembrete e sem aviso para a equipe. Ligue a saída “Não chegou”.`, n);
        if (!d.phoneField) add('warning', `“${nodeName(n)}”: sem o telefone que a pessoa informou, quem apagar o código não é reconhecido.`, n);
        else if (!nodes.some((x) => x.type === 'setField' && x.data.field === d.phoneField && before(edges, n.id).has(x.id))) add('error', `“${nodeName(n)}” usa um telefone que o fluxo ainda não guardou.`, n);
        // Se a pessoa apagar o código, o texto pronto não pode acionar outro fluxo.
        for (const other of known.liveFlows)
          for (const t of other.nodes)
            if (t.type === 'trigger' && (t.data.trigger ?? 'keyword') === 'keyword' && known.accounts.find((a) => a.id === t.data.accountId)?.platform !== 'instagram' && keywordHit(t.data, d.waText || WA_TEXT))
              add('warning', `“${nodeName(n)}”: o texto pronto tem a palavra que começa o fluxo “${other.name}”. Quem apagar o código cai nele.`, n);
        break;
      }
      case 'agent': {
        const ways = triggers.map((t) => ({ exact: onlyExactWord([t]), instagram: known.accounts.find((a) => a.id === t.data.accountId)?.platform === 'instagram', places: placesOf(nodes, edges, t).get(n.id) })).filter((w) => w.places);
        const onWhatsapp = ways.filter((w) => !w.instagram);
        const onInstagram = ways.filter((w) => w.instagram && w.places!.has('direct'));
        // Direto no WhatsApp o agente atende só quem recebeu a palavra. Outro começo o abriria para todos os leads.
        if (onWhatsapp.some((w) => !w.exact)) add('error', 'O fluxo com o Agente de IA só pode começar por palavra-chave exata na mensagem, ou em uma conta do Instagram.', n);
        if (onWhatsapp.length) add('warning', 'O agente responde a qualquer pessoa que escrever a palavra-chave no WhatsApp, enquanto estiver ligado em Flows > Agente de IA.', n);
        if (onInstagram.length)
          add('warning', `“${nodeName(n)}” conversa no Instagram com ${onInstagram.every((w) => w.exact) ? 'qualquer pessoa que escrever a palavra-chave' : 'todos que começarem este fluxo'}. Só funciona com “Instagram” ligado em Flows > Agente de IA.`, n);
        if (ways.some((w) => w.instagram && w.places!.has('arrival')))
          add('warning', `“${nodeName(n)}” conversa no WhatsApp com todos que chegarem pelo botão deste fluxo. Só funciona com “Botão do Instagram” ligado em Flows > Agente de IA.`, n);
        if (!d.base?.trim()) add('error', `“${nodeName(n)}”: escreva a base aprovada. Sem ela, o agente não responde nada.`, n);
        for (const x of AGENT_EXITS)
          if (!nextNode({ nodes, edges }, n.id, optionHandle(x.id))) add(x.id === 'urgencia' ? 'error' : 'warning', `“${nodeName(n)}”: ligue a saída “${x.label}”. Sem ela, a conversa só vai para a equipe.`, n);
        if (d.interestStageId && !known.stageIds.has(d.interestStageId)) add('error', `“${nodeName(n)}”: a etapa escolhida não existe mais.`, n);
        break;
      }
      case 'delay':
        if (!d.amount || d.amount <= 0) add('error', 'Diga quanto tempo esperar.', n);
        break;
      case 'condition':
        if (!d.conditions?.length) add('error', `“${nodeName(n)}” está sem regra.`, n);
        if (d.conditions?.some((c) => c.field === 'follows')) {
          const at = moments.get(n.id);
          if (onlyWhatsapp) add('error', `“${nodeName(n)}”: “Segue a conta” só existe no Instagram.`, n);
          else if (at?.has('comment') || at?.has('used'))
            add('warning', `“${nodeName(n)}”: quem só comentou passa como quem segue. O Instagram só informa depois que a pessoa responde no Direct: coloque antes uma mensagem com botão.`, n);
        }
        for (const c of d.conditions ?? []) {
          if (c.field === 'follows') continue;
          if (c.field === 'tag' && !known.tagIds.has(c.value)) add('error', `“${nodeName(n)}”: escolha a etiqueta.`, n);
          else if (c.op !== 'exists' && c.op !== 'notExists' && !c.value.trim()) add('error', `“${nodeName(n)}” tem uma regra sem valor.`, n);
          if (c.field.startsWith('field:') && !fieldsSet.has(c.field.slice(6))) add('warning', `“${nodeName(n)}” usa um campo que este fluxo não guarda.`, n);
        }
        break;
      case 'split':
        if ((d.paths ?? []).reduce((s, p) => s + p.weight, 0) !== 100) add('error', 'A soma dos caminhos do teste A/B precisa dar 100%.', n);
        break;
      case 'setField':
        if ((d.retryText ?? '').length > 1000) add('error', `“${nodeName(n)}”: o texto passa de 1.000 letras.`, n);
        if (!d.field) add('error', 'Dê um nome ao campo que guarda a resposta.', n);
        else {
          const past = before(edges, n.id);
          if (nodes.some((x) => x.type === 'lead' && past.has(x.id)) && !nodes.some((x) => x.type === 'lead' && before(edges, x.id).has(n.id)))
            add('warning', `“${nodeName(n)}” vem depois do bloco de lead, então a resposta não aparece no card.`, n);
        }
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
        // Só passa de um fluxo de palavra exata para outro: senão o agente abriria para todos por este caminho.
        else if (!(agents.length && onlyExactWord(nodes)) && known.liveFlows.some((f) => f.id === d.flowId && f.nodes.some((x) => x.type === 'agent')))
          add('error', 'O fluxo de destino tem o Agente de IA, que por enquanto só começa pela palavra-chave dele.', n);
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
      const talks = (n.type === 'message' && n.data.via !== 'template') || n.type === 'question' || n.type === 'whatsapp' || n.type === 'agent';
      if (talks && sent && !warned.has(id)) {
        warned.add(id);
        add('warning', `“${nodeName(n)}” pode não sair: quem só comentou recebe uma mensagem até responder. Coloque um botão ou uma Pergunta antes.`, n);
      }
      const waits = n.type === 'question' || n.type === 'whatsapp' || n.type === 'agent' || waitsForOption({ nodes, edges }, id);
      for (const e of edges) if (e.source === id && (!waits || e.sourceHandle === TIMEOUT)) walk(e.target, sent || talks);
    };
    for (const t of triggers) walk(t.id, false);
  }

  // Volta sem pergunta nem espera no meio repetiria mensagens sem parar.
  const pauses = (n: FlowNode) => n.type === 'question' || n.type === 'delay' || n.type === 'whatsapp' || waitsForOption({ nodes, edges }, n.id);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const state = new Map<string, 1 | 2>();
  const loops = (id: string): boolean => {
    const n = byId.get(id);
    if (!n || state.get(id) === 2 || pauses(n)) return false;
    if (state.get(id) === 1) return true;
    state.set(id, 1);
    const hit = edges.some((e) => e.source === id && !(n.type === 'agent' && e.sourceHandle === TIMEOUT) && loops(e.target));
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

