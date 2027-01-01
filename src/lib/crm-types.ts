import type { LeadReading } from './agent/reading';
import type { FormAnswers } from './lead-form';

/** Um funil com as suas próprias etapas. O lead pertence ao pipeline da etapa em que está. */
export interface Pipeline {
  id: string;
  name: string;
  position: number;
  /** O padrão recebe os leads novos e não pode ser excluído. */
  is_default: boolean;
}

export interface PipelineStage {
  id: string;
  /** Pipeline a que a etapa pertence. */
  pipeline_id: string;
  slug: string;
  name: string;
  position: number;
  color: string;
  /** open = em andamento; won = matriculado; lost = perdido. */
  kind: StageKind;
  /** Só conta na meta e no Dashboard com data marcada no card. Vale em etapa em andamento. */
  needs_date?: boolean;
  /** Evento enviado à Meta pelo caminho do formulário quando o lead chega aqui (nulo = nenhum). */
  meta_event: 'QualifiedLead' | 'Purchase' | null;
  /** Mesmo, pelo caminho do WhatsApp (clique no anúncio). Pode ser diferente do formulário. */
  meta_event_whatsapp?: 'LeadSubmitted' | 'QualifiedLead' | 'InitiateCheckout' | 'Purchase' | null;
}

export type StageKind = 'open' | 'won' | 'lost';

export interface LeadSource {
  campaignName?: string;
  adSetName?: string;
  adName?: string;
  adId?: string;
  sourceUrl?: string;
  /** Formulário nativo da Meta que o lead preencheu (card criado a partir dele). */
  formId?: string;
  formName?: string;
  formAdId?: string;
  formAdSetId?: string;
  formCampaignId?: string;
  publisher?: string;
  /** Fluxo (menu Flows) por onde a pessoa passou e quando deixou o telefone. */
  flowId?: string;
  flowName?: string;
  flowAt?: string;
}

/**
 * Um negócio: a pessoa em um funil. Quem está em dois funis tem duas linhas, com o mesmo `person_id`.
 * Ver src/lib/person.ts.
 */
export interface Lead {
  id: string;
  person_id: string;
  account_id: string;
  conversation_id: string;
  platform: string;
  name: string | null;
  phone: string | null;
  username: string | null;
  stage_id: string;
  owner_id: string | null;
  source: LeadSource;
  form_answers: FormAnswers;
  /** O que o Agente de IA percebeu na conversa. Palpite: só aparece no Pipeline. */
  ai_reading?: LeadReading | null;
  picture_url: string | null;
  last_message: string | null;
  last_message_at: string | null;
  stage_changed_at: string;
  deal_value: number | null;
  closed_reason: string | null;
  call_at: string | null;
  /** Tipo da data acima (Call, Reunião, Evento...); nulo = o primeiro tipo da lista. */
  date_type_id: string | null;
  next_action: string | null;
  next_action_at: string | null;
  first_inbound_at: string | null;
  first_reply_at: string | null;
  engaged_at: string | null;
  last_direction: 'incoming' | 'outgoing' | null;
  /** O robô chamou a equipe nesta hora e ninguém respondeu ainda. */
  team_called_at?: string | null;
  messages_synced_at: string | null;
  ledger_synced_at: string | null;
  /** Lead ID da Meta (formulário do anúncio), achado pelo telefone. */
  meta_lead_id: string | null;
  meta_lead_created_at: string | null;
  /** Quando a Zernio registrou o clique do anúncio de WhatsApp (ctwa_clid); nulo = sem clique. */
  ctwa_captured_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface LeadNote {
  id: string;
  lead_id: string;
  author_id: string | null;
  body: string;
  created_at: string;
}

export interface LeadEvent {
  id: string;
  lead_id: string;
  user_id: string | null;
  kind: string;
  from_stage_id: string | null;
  to_stage_id: string | null;
  reason: string | null;
  value: number | null;
  created_at: string;
}

export interface TeamMember {
  user_id: string;
  email: string;
  role: 'admin' | 'member';
  approved: boolean;
  created_at: string;
  full_name: string | null;
  job_title: string | null;
  only_own_leads: boolean;
  can_send_messages: boolean;
  can_move_leads: boolean;
  can_view_results: boolean;
  can_see_whatsapp: boolean;
  can_see_instagram: boolean;
}

/** Convite de quem ainda não se cadastrou (entra aprovado ao confirmar o e-mail). */
export interface TeamInvite {
  email: string;
  full_name: string | null;
  job_title: string | null;
  role: 'admin' | 'member';
  only_own_leads: boolean;
  can_send_messages: boolean;
  can_move_leads: boolean;
  can_view_results: boolean;
  can_see_whatsapp: boolean;
  can_see_instagram: boolean;
  created_at: string;
}

export interface Tag {
  id: string;
  name: string;
  color: string;
}

export interface LeadTag {
  lead_id: string;
  tag_id: string;
}
