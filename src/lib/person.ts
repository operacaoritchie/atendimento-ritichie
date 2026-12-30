import type { Lead, PipelineStage } from './crm-types';
import { phoneKey } from './meta-capi';

/**
 * Uma pessoa, vários negócios. Cada linha de `leads` é um negócio (funil, etapa, valor, responsável), e
 * `person_id` diz de quem é. A conversa fica em um negócio só: o segundo guarda `deal:<id>` no lugar dela,
 * como o card de formulário guarda `form:<id>`, e a tela acha as conversas pela pessoa (função lead_links).
 */
export const DEAL_CONVERSATION_PREFIX = 'deal:';

/** Conversa de verdade na Zernio, e não a provisória do formulário ou do segundo negócio. */
export function hasConversation(conversationId: string | null | undefined): boolean {
  return !!conversationId && !conversationId.startsWith('form:') && !conversationId.startsWith(DEAL_CONVERSATION_PREFIX);
}

type Deal = Pick<Lead, 'id' | 'person_id' | 'stage_id' | 'created_at'>;
type StageRef = Pick<PipelineStage, 'id' | 'pipeline_id' | 'kind'>;

/** Os outros negócios da mesma pessoa, do mais novo para o mais antigo. */
export function otherDeals<T extends Deal>(lead: Deal, leads: T[]): T[] {
  return leads
    .filter((l) => l.person_id === lead.person_id && l.id !== lead.id)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

export function dealCounts(leads: Pick<Lead, 'person_id'>[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of leads) out.set(l.person_id, (out.get(l.person_id) ?? 0) + 1);
  return out;
}

/** Uma linha por pessoa: fica o primeiro negócio dela na ordem recebida. */
export function onePerPerson<T extends Pick<Lead, 'person_id'>>(leads: T[]): T[] {
  const seen = new Set<string>();
  return leads.filter((l) => !seen.has(l.person_id) && !!seen.add(l.person_id));
}

/** O negócio que a conversa mostra: o aberto mais novo; sem aberto, o mais novo. Igual a private.current_deal. */
export function currentDeal<T extends Deal & Pick<Lead, 'conversation_id'>>(
  deals: T[],
  isOpen: (stageId: string) => boolean,
  ownConversationId?: string,
): T | null {
  const rank = (l: T) =>
    (isOpen(l.stage_id) ? 2 : 0) +
    (l.conversation_id === ownConversationId || l.conversation_id.startsWith(DEAL_CONVERSATION_PREFIX) ? 1 : 0);
  return [...deals].sort((a, b) => rank(b) - rank(a) || Date.parse(b.created_at) - Date.parse(a.created_at))[0] ?? null;
}

/** Etapas em que dá para abrir outro negócio: a primeira em andamento de cada funil onde a pessoa não tem um aberto. */
export function newDealStages<S extends StageRef & Pick<PipelineStage, 'position'>>(lead: Deal, leads: Deal[], stages: S[]): S[] {
  const byId = new Map(stages.map((s) => [s.id, s]));
  const busy = new Set(
    leads
      .filter((l) => l.person_id === lead.person_id)
      .map((l) => byId.get(l.stage_id))
      .filter((s) => s?.kind === 'open')
      .map((s) => s!.pipeline_id),
  );
  const first = new Map<string, S>();
  for (const s of [...stages].sort((a, b) => a.position - b.position)) {
    if (s.kind === 'open' && !busy.has(s.pipeline_id) && !first.has(s.pipeline_id)) first.set(s.pipeline_id, s);
  }
  return [...first.values()];
}

type Contact = Deal & Pick<Lead, 'phone' | 'platform' | 'conversation_id' | 'form_answers'>;

export interface Duplicate<T> {
  lead: T;
  /** phone: outra pessoa com o mesmo telefone. funnel: a mesma pessoa com dois cards abertos neste funil. */
  reason: 'phone' | 'funnel';
}

/** O telefone do card e o que a pessoa digitou em um fluxo ("Telefone informado", com o aviso entre parênteses). */
function phoneKeys(l: Contact): string[] {
  const typed = l.form_answers?.['Telefone informado'];
  return [phoneKey(l.phone), phoneKey(typeof typed === 'string' ? typed.split('(já')[0].split('(número')[0] : null)].filter(
    (k): k is string => !!k,
  );
}

const sameFunnel = (a: Deal, b: Deal, stages: Map<string, StageRef>) => {
  const [x, y] = [stages.get(a.stage_id), stages.get(b.stage_id)];
  return x?.kind === 'open' && y?.kind === 'open' && x.pipeline_id === y.pipeline_id;
};

/** Telefone digitado não prova quem é: aqui só se sugere, e alguém da equipe confirma. */
export function possibleDuplicates<T extends Contact>(lead: Contact, leads: T[], stages: StageRef[]): Duplicate<T>[] {
  const byId = new Map(stages.map((s) => [s.id, s]));
  const keys = new Set(phoneKeys(lead));
  const out: Duplicate<T>[] = [];
  for (const other of leads) {
    if (other.id === lead.id) continue;
    if (other.person_id === lead.person_id) {
      if (sameFunnel(lead, other, byId)) out.push({ lead: other, reason: 'funnel' });
    } else if (phoneKeys(other).some((k) => keys.has(k))) {
      out.push({ lead: other, reason: 'phone' });
    }
  }
  return out;
}

/** Juntar vira um card só? Só com os dois abertos no mesmo funil; nos outros casos os dois negócios continuam. */
export function mergesIntoOne(a: Deal, b: Deal, stages: StageRef[]): boolean {
  return sameFunnel(a, b, new Map(stages.map((s) => [s.id, s])));
}

/** O card que fica: o que tem a conversa do WhatsApp (o telefone é confirmado), depois o mais antigo. */
export function cardToKeep<T extends Contact>(a: T, b: T): [keep: T, other: T] {
  const wa = (l: T) => l.platform === 'whatsapp' && hasConversation(l.conversation_id);
  if (wa(a) !== wa(b)) return wa(a) ? [a, b] : [b, a];
  return Date.parse(a.created_at) <= Date.parse(b.created_at) ? [a, b] : [b, a];
}
