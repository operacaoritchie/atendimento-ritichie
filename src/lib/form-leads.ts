/**
 * Formulário nativo da Meta que ainda não virou conversa: vira card no pipeline.
 *
 * Regras puras (sem rede e sem banco), para ficarem testadas:
 * - ler o formulário da Zernio (ignora lead de teste e telefone inválido);
 * - decidir o que fazer com cada formulário novo: ligar a um lead que já existe, criar um card
 *   "só formulário" ou deixar de lado (a pessoa já tem card);
 * - achar o card do formulário quando a conversa dela chega (o card passa a ter chat).
 *
 * O card do formulário usa uma conversa provisória (`form:<leadgenId>`), porque todo lead do
 * banco precisa de uma conversa. Quando a pessoa escreve, o card é encaixado na conversa real.
 */
import { isBlocked, type Blocklist } from './blocklist';
import type { FormAnswers } from './lead-form';
import { isMetaLeadId, matchFormLeads, phoneKey, type FormLeadLite } from './meta-capi';
import { hasConversation } from './person';

export const FORM_CONVERSATION_PREFIX = 'form:';

/** O card ainda não tem conversa (veio só do formulário)? */
export function isFormCard(conversationId: string | null | undefined): boolean {
  return !!conversationId && conversationId.startsWith(FORM_CONVERSATION_PREFIX);
}

export function formConversationId(leadgenId: string): string {
  return `${FORM_CONVERSATION_PREFIX}${leadgenId}`;
}

/** Lead de formulário como a Zernio devolve (`GET /v1/ads/leads`). */
export interface ZernioFormLead {
  leadgenId?: string;
  createdTime?: string;
  formId?: string;
  formName?: string;
  adId?: string;
  adsetId?: string;
  campaignId?: string;
  publisherPlatform?: string;
  isOrganic?: boolean;
  fields?: Record<string, unknown>;
}

/** Origem guardada no card. Sem `adId`: o lead do formulário não é conversa de anúncio. */
export interface FormSource {
  formId?: string;
  formName?: string;
  formAdId?: string;
  formAdSetId?: string;
  formCampaignId?: string;
  publisher?: string;
}

export interface FormLead {
  leadgenId: string;
  createdTime: string;
  /** No formato `+5511999999999`, igual ao das conversas. */
  phone: string;
  name: string | null;
  answers: FormAnswers;
  source: FormSource;
}

const BASE_KEYS: Record<string, string> = { email: 'Email', full_name: 'Full name', phone_number: 'Phone number' };

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** `qual_é_a_sua_formação?` vira `Qual é a sua formação?`. */
export function humanize(text: string): string {
  return capitalize(text.replace(/_/g, ' ').trim());
}

/** Telefone do formulário no formato das conversas (`+55` + DDD + número). */
export function normalizePhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (!phoneKey(raw)) return null;
  let digits = raw.replace(/\D/g, '');
  if (digits.length === 10 || digits.length === 11) digits = `55${digits}`;
  return `+${digits}`;
}

/** Respostas no mesmo formato dos cards que nascem da mensagem do WhatsApp. */
export function formAnswersFrom(fields: Record<string, unknown>): FormAnswers {
  const out: FormAnswers = {};
  for (const [rawKey, rawValue] of Object.entries(fields)) {
    const value = (Array.isArray(rawValue) ? rawValue.join(', ') : String(rawValue ?? '')).trim();
    if (!value) continue;
    const base = BASE_KEYS[rawKey];
    out[base ?? humanize(rawKey)] = base ? value : humanize(value);
  }
  return out;
}

function isTestLead(f: ZernioFormLead): boolean {
  return Object.values(f.fields ?? {}).some((v) => typeof v === 'string' && v.includes('<test lead'));
}

function nameOf(fields: Record<string, unknown>): string | null {
  const v = fields.full_name ?? fields.name;
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function clean<T extends Record<string, string | undefined>>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v)) as T;
}

/** Lê o formulário da Zernio. Devolve nulo para lead de teste, sem telefone ou sem Lead ID. */
export function readFormLead(raw: ZernioFormLead): FormLead | null {
  if (!isMetaLeadId(raw.leadgenId) || !raw.createdTime || Number.isNaN(Date.parse(raw.createdTime))) return null;
  if (isTestLead(raw)) return null;
  const fields = raw.fields ?? {};
  const phone = normalizePhone(fields.phone_number ?? fields.phone);
  if (!phone) return null;
  return {
    leadgenId: raw.leadgenId,
    createdTime: new Date(raw.createdTime).toISOString(),
    phone,
    name: nameOf(fields),
    answers: formAnswersFrom(fields),
    source: clean({
      formId: raw.formId,
      formName: raw.formName,
      formAdId: raw.adId,
      formAdSetId: raw.adsetId,
      formCampaignId: raw.campaignId,
      publisher: raw.publisherPlatform,
    }),
  };
}

// ---------- O que fazer com cada formulário novo ----------

export interface ExistingLead {
  id: string;
  phone: string | null;
  created_at: string;
  conversation_id: string;
  meta_lead_id: string | null;
  /** O card já tem as respostas do formulário? */
  has_answers: boolean;
}

export interface LinkAction {
  leadId: string;
  metaLeadId: string;
  metaLeadCreatedAt: string;
  /** Respostas a copiar para o lead; nulo quando ele já tem as dele. */
  answers: FormAnswers | null;
  source: FormSource;
}

export interface NewFormCard {
  conversation_id: string;
  name: string | null;
  phone: string;
  /** Hora em que a pessoa preencheu o formulário. */
  created_at: string;
  meta_lead_id: string;
  source: FormSource;
  form_answers: FormAnswers;
}

export interface FormImportPlan {
  link: LinkAction[];
  create: NewFormCard[];
}

/** O formulário foi escolhido para virar card? (nulo = todos os formulários). */
export function isFormAllowed(formId: string | undefined, allowedFormIds: string[] | null): boolean {
  return allowedFormIds === null || (!!formId && allowedFormIds.includes(formId));
}

/**
 * Para cada formulário que ainda não está no CRM:
 *  1. se existe um lead (conversa) com o mesmo telefone e sem Lead ID, liga os dois;
 *  2. se a pessoa já tem card (por qualquer formulário ou conversa), não cria outro;
 *  3. senão cria um card só com o formulário. Se a pessoa enviou mais de um, vale o mais recente.
 *
 * `blocked` (lista de bloqueio) impede recriar o card de quem foi excluído, até preencher um formulário novo.
 * `allowedFormIds` limita só a criação de cards (nulo = todos os formulários). Ligar o Lead ID a quem
 * já tem conversa vale para qualquer formulário, porque não traz lead novo.
 */
export function planFormImport(
  forms: FormLead[],
  leads: ExistingLead[],
  allowedFormIds: string[] | null = null,
  /** Telefones (phoneKey) de leads excluídos e quando: só voltam com um formulário preenchido depois da exclusão. */
  blocked: Blocklist = new Map(),
): FormImportPlan {
  const known = new Set(leads.map((l) => l.meta_lead_id).filter((x): x is string => !!x));
  const fresh = forms.filter((f) => !known.has(f.leadgenId));
  const byId = new Map(fresh.map((f) => [f.leadgenId, f]));
  const hasAnswers = new Map(leads.map((l) => [l.id, l.has_answers]));

  const candidates = leads.filter((l) => !l.meta_lead_id && hasConversation(l.conversation_id));
  const lite: FormLeadLite[] = fresh.map((f) => ({ leadgenId: f.leadgenId, createdTime: f.createdTime, phone: f.phone }));
  const link: LinkAction[] = [];
  const linked = new Set<string>();
  for (const m of matchFormLeads(candidates, lite)) {
    const form = byId.get(m.metaLeadId);
    if (!form) continue;
    linked.add(form.leadgenId);
    link.push({
      leadId: m.leadId,
      metaLeadId: m.metaLeadId,
      metaLeadCreatedAt: m.metaLeadCreatedAt,
      answers: hasAnswers.get(m.leadId) ? null : form.answers,
      source: form.source,
    });
  }

  const taken = new Set<string>();
  for (const l of leads) {
    const key = phoneKey(l.phone);
    if (key) taken.add(key);
  }
  const latest = new Map<string, FormLead>();
  for (const f of fresh) {
    if (linked.has(f.leadgenId)) continue;
    if (!isFormAllowed(f.source.formId, allowedFormIds)) continue;
    const key = phoneKey(f.phone);
    if (!key || taken.has(key) || isBlocked(blocked, f.phone, f.createdTime)) continue;
    const current = latest.get(key);
    if (!current || Date.parse(f.createdTime) > Date.parse(current.createdTime)) latest.set(key, f);
  }
  const create = [...latest.values()]
    .sort((a, b) => Date.parse(a.createdTime) - Date.parse(b.createdTime))
    .map<NewFormCard>((f) => ({
      conversation_id: formConversationId(f.leadgenId),
      name: f.name,
      phone: f.phone,
      created_at: f.createdTime,
      meta_lead_id: f.leadgenId,
      source: f.source,
      form_answers: f.answers,
    }));
  return { link, create };
}

// ---------- A conversa da pessoa chegou ----------

export interface FormCardRef {
  id: string;
  phone: string | null;
  conversation_id: string;
}

/**
 * Acha o card "só formulário" da pessoa que acabou de escrever, pelo telefone. Um card só serve
 * a uma conversa (`used` guarda os que já foram encaixados nesta rodada).
 */
export function pickFormCard(phone: string | null | undefined, cards: FormCardRef[], used: Set<string>): string | null {
  const key = phoneKey(phone);
  if (!key) return null;
  const card = cards.find((c) => isFormCard(c.conversation_id) && !used.has(c.id) && phoneKey(c.phone) === key);
  if (!card) return null;
  used.add(card.id);
  return card.id;
}
