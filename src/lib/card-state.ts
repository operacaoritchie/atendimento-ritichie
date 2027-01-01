import { dueState, formatDueLabel } from '@/lib/crm-format';
import type { Lead } from '@/lib/crm-types';
import type { DateType } from '@/lib/date-types';
import { formatTimeLeft, freeWindow } from '@/lib/free-window';
import { describeRadar, radarState } from '@/lib/radar';

/** A janela grátis só vira alerta no cartão quando falta pouco para responder. */
export const WINDOW_REPLY_ALERT_MS = 6 * 3_600_000;

/** Texto da linha de alerta quando a janela grátis da Meta está por fechar ou por abrir. */
function windowAlert(lead: Lead, now: Date): string | null {
  const w = freeWindow(lead, now);
  if (w.kind === 'open' && w.closingSoon) return `Janela grátis fecha em ${formatTimeLeft(w.msLeft)}`;
  if (w.kind === 'awaiting_reply' && w.msLeft <= WINDOW_REPLY_ALERT_MS) {
    return `Janela grátis: responda em ${formatTimeLeft(w.msLeft)}`;
  }
  return null;
}

export type CardLevel = 'amber' | 'red' | null;

export interface CardAlert {
  /** Cor da faixa lateral do cartão: nenhuma, atenção ou crítico. */
  level: CardLevel;
  /** A única linha de estado do cartão (vazia quando não há nada a dizer). */
  text: string;
  /** True quando a linha é um alerta; falso para o próximo compromisso, em cinza. */
  alert: boolean;
}

const NONE: CardAlert = { level: null, text: '', alert: false };

/**
 * Resume o estado do cartão em UMA linha e UMA cor. Ordem: o mais urgente ganha
 * (robô chamou a equipe, espera crítica, ação ou data marcada atrasada, janela grátis por fechar, espera em
 * atenção, ação de hoje, falta de data em etapa que exige data). Sem alerta, mostra o próximo compromisso em cinza. Só vale para leads em andamento.
 */
export function cardAlert(
  lead: Lead,
  open: boolean,
  now: Date = new Date(),
  dateType?: DateType,
  /** A etapa só conta com data marcada. */
  needsDate = false,
): CardAlert {
  if (!open) return NONE;
  const dateName = dateType?.name ?? 'Call';
  const dateOnly = dateType?.date_only ?? false;

  const state = radarState(lead, now);
  const radar = describeRadar(state);
  const action = lead.next_action ? dueState(lead.next_action_at, now) : null;
  const call = lead.call_at ? dueState(lead.call_at, now, dateOnly) : null;

  // Alguém prometido pelo robô vem antes de tudo.
  if (radar && state?.kind === 'called') return { level: radar.tone, text: radar.text, alert: true };
  if (radar?.tone === 'red') return { level: 'red', text: radar.text, alert: true };
  if (action === 'overdue') return { level: 'red', text: `${lead.next_action} · atrasada`, alert: true };
  if (call === 'overdue') {
    return { level: 'red', text: `${dateName} ${formatDueLabel(lead.call_at, now, dateOnly)}`, alert: true };
  }
  const freeAlert = windowAlert(lead, now);
  if (freeAlert) return { level: 'amber', text: freeAlert, alert: true };
  if (radar) return { level: 'amber', text: radar.text, alert: true };
  if (action === 'today') {
    return { level: 'amber', text: `${lead.next_action} · ${formatDueLabel(lead.next_action_at, now)}`, alert: true };
  }

  if (needsDate && !lead.call_at) return { level: 'amber', text: 'Sem data marcada', alert: true };

  if (lead.call_at && call) {
    return { level: null, text: `${dateName} ${formatDueLabel(lead.call_at, now, dateOnly)}`, alert: false };
  }
  if (lead.next_action) {
    const when = lead.next_action_at ? ` · ${formatDueLabel(lead.next_action_at, now)}` : '';
    return { level: null, text: `${lead.next_action}${when}`, alert: false };
  }
  return NONE;
}
