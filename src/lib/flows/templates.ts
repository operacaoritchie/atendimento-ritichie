import { AGENT_EXITS } from '@/lib/agent/types';
import { BLOCK_W, COL_GAP, connect, newBlock } from './blocks';
import { INVALID, optionHandle, startsByComment, usesWords, type FlowEdge, type FlowNode, type FlowNodeData, type FlowPlatform, type NodeType, type TriggerKind } from './types';

/** Fluxos de partida do "Criar fluxo". Nascem como rascunho e já ligados; o texto é para a pessoa trocar. */

export type TemplateId = 'capture' | 'link' | 'agentOnWhatsapp' | 'agentOnInstagram' | 'blank';

export const TEMPLATES: { id: TemplateId; title: string; help: string; platform?: FlowPlatform }[] = [
  { id: 'capture', title: 'Captura de telefone', help: 'Convida, pede o WhatsApp, guarda o número e cria o lead.' },
  { id: 'link', title: 'Enviar link', help: 'Manda um link (pagamento, grupo) e etiqueta a pessoa.' },
  { id: 'agentOnWhatsapp', platform: 'instagram', title: 'IA no WhatsApp', help: 'Um botão leva do Instagram ao WhatsApp, e lá a IA faz a triagem.' },
  { id: 'agentOnInstagram', platform: 'instagram', title: 'IA no Instagram', help: 'A IA conversa no Direct, e a pessoa vai ao WhatsApp só para confirmar.' },
  { id: 'blank', title: 'Em branco', help: 'Monta do zero no editor.' },
];

export interface TemplateInput {
  template: TemplateId;
  platform: FlowPlatform;
  accountId: string;
  trigger: TriggerKind;
  word: string;
  link?: string;
  tagId?: string;
  lead: { stageId: string; ownerId: string } | null;
}

/** "SIM, QUERO" vira duas palavras-chave. */
export const parseWords = (text: string, match: 'contains' | 'exact' | 'startsWith' = 'contains') =>
  [...new Set(text.split(',').map((w) => w.trim()).filter(Boolean))].map((value) => ({ value, match }));

/** O que o fluxo diz em cada saída do agente. A reserva pode ter um caminho próprio. */
const AFTER_AGENT: Record<string, string> = {
  reservar: 'Anotado! Passei o seu pedido para a equipe, que confirma o horário por aqui. O horário só fica reservado depois dessa confirmação.',
  proxima: 'Tudo bem! Anotei o seu interesse, e a equipe avisa quando houver uma próxima edição.',
  urgencia: 'Isso precisa ser visto por um profissional de saúde agora. Procure um pronto atendimento ou ligue para o SAMU: 192. Já avisei a equipe.',
  equipe: 'Passei a sua mensagem para a equipe, que responde por aqui assim que possível.',
};

const COL = BLOCK_W + COL_GAP;
const ROW = 270;
const PER_ROW = 4;
/** Como um texto: da esquerda para a direita, quatro por linha. Assim toda ligação sai da direita e chega na esquerda. */
const spot = (i: number) => ({ x: (i % PER_ROW) * COL, y: Math.floor(i / PER_ROW) * ROW });

export function buildTemplate(v: TemplateInput): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const nodes: FlowNode[] = [];
  let edges: FlowEdge[] = [];
  let from: { id: string; handle?: string } | null = null;
  const add = (type: NodeType, data: FlowNodeData = {}, exit?: string): FlowNode => {
    const node = newBlock(type, spot(nodes.length), data);
    nodes.push(node);
    if (from) edges = connect(edges, from.id, node.id, from.handle);
    from = { id: node.id, handle: exit };
    return node;
  };

  add('trigger', { trigger: v.trigger, accountId: v.accountId || undefined, keywords: usesWords(v.trigger) ? parseWords(v.word) : [] });

  const ending = (data: FlowNodeData) => {
    if (v.tagId) add('tag', { label: 'Marca a pessoa', tagId: v.tagId });
    if (v.lead) add('lead', { label: 'Cria o card', stageId: v.lead.stageId, ownerId: v.lead.ownerId || undefined, tagIds: [], ...data });
  };

  if (v.template === 'capture' && v.platform === 'instagram') {
    // Quem só comentou recebe uma mensagem até responder: o botão abre a conversa para a pergunta poder sair.
    add('message', {
      label: 'Convite no Direct',
      messages: [{
        text: startsByComment(v.trigger)
          ? 'Oi! Vi o seu comentário. Quer receber as informações por aqui?'
          : 'Oi! Que bom ter você por aqui. Quer receber as informações?',
      }],
      options: [{ id: 'quero', title: 'Quero sim' }],
    }, 'opt:quero');
    add('question', { label: 'Pede o WhatsApp', messages: [{ text: 'Qual é o seu WhatsApp com DDD? Exemplo: 11 90000-0000' }] });
    // Quem escreve em vez de tocar no botão também recebe a pergunta.
    edges = connect(edges, nodes[1].id, nodes[2].id);
    const save = add('setField', { label: 'Telefone', field: 'telefone', fieldLabel: 'Telefone', fieldType: 'phone' });
    ending({ phoneField: 'telefone' });
    add('message', { label: 'Confirmação', messages: [{ text: 'Pronto! Recebemos o seu contato e a equipe vai chamar você.' }] });
    const again = newBlock('question', { x: save.position.x, y: save.position.y + ROW }, {
      label: 'Número não conferiu',
      messages: [{ text: 'Esse número não parece completo. Pode mandar de novo, com o DDD?' }],
    });
    nodes.push(again);
    edges = connect(connect(edges, save.id, again.id, INVALID), again.id, save.id);
  } else if (v.template === 'capture') {
    // No WhatsApp o número já veio na conversa.
    add('message', { label: 'Boas-vindas', messages: [{ text: 'Oi! Que bom ter você por aqui.' }] });
    add('question', { label: 'Pergunta o nome', messages: [{ text: 'Como você se chama?' }] });
    add('setField', { label: 'Nome', field: 'nome', fieldLabel: 'Nome', fieldType: 'text' });
    ending({ nameField: 'nome' });
    add('message', { label: 'Confirmação', messages: [{ text: 'Obrigado! A equipe já vai falar com você.' }] });
  } else if (v.template === 'link') {
    add('message', {
      label: 'Envia o link',
      messages: [{ text: 'Oi! Aqui está o link que você pediu:' }],
      options: [{ id: 'link', title: 'Abrir', url: v.link?.trim() ?? '' }],
    });
    ending({});
  } else if (v.template === 'agentOnWhatsapp' || v.template === 'agentOnInstagram') {
    ending({});
    const onInstagram = v.template === 'agentOnInstagram';
    if (!onInstagram) add('whatsapp', { label: 'Vai para o WhatsApp' });
    const agent = add('agent', { label: onInstagram ? 'IA conversa no Instagram' : 'IA conversa no WhatsApp' });
    const at = (col: number, row: number) => ({ x: agent.position.x + col * COL, y: agent.position.y + row * ROW });
    const put = (type: NodeType, pos: { x: number; y: number }, data: FlowNodeData, source: string, handle?: string) => {
      const node = newBlock(type, pos, data);
      nodes.push(node);
      edges = connect(edges, source, node.id, handle);
      return node;
    };
    AGENT_EXITS.forEach((x, row) => {
      const handle = optionHandle(x.id);
      if (!onInstagram || x.id !== 'reservar') {
        const says = put('message', at(1, row), { label: x.label, messages: [{ text: AFTER_AGENT[x.id] }] }, agent.id, handle);
        put('handoff', at(2, row), {}, says.id);
        return;
      }
      const go = put('whatsapp', at(1, row), { label: 'Confirmar no WhatsApp', text: 'Falta só confirmar pelo WhatsApp. Toque no botão e mande a mensagem que já vai pronta. 👇' }, agent.id, handle);
      const ask = put('question', at(2, row), {
        label: 'Confirma os dados',
        messages: [{ text: 'Oi, {{nome}}! Seu pedido: {{dia_preferido}}, às {{horario_preferido}}. Está certo?' }],
        options: [{ id: 'sim', title: 'Confirmar' }],
      }, go.id);
      const done = put('message', at(3, row), { label: 'Pedido confirmado', messages: [{ text: AFTER_AGENT.reservar }] }, ask.id, 'opt:sim');
      const team = put('handoff', at(4, row), {}, done.id);
      // Escreveu outra coisa: a equipe lê e responde.
      edges = connect(edges, ask.id, team.id);
    });
  } else {
    ending({});
  }
  return { nodes, edges };
}
