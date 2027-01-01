/** Types and helpers for the Resultados page (the numbers come from the `crm_metrics` SQL function). */

export interface FunnelStage {
  id: string;
  slug: string;
  name: string;
  color: string;
  kind: string;
  /** A etapa só conta quem tem data marcada no card. */
  needs_date: boolean;
  /** Leads criados no período que passaram por esta etapa (na de ganho, os que estão nela) e contam. */
  reached: number;
  /** Os que passaram mas não contam, por não ter data marcada. */
  pending: number;
  /** Desses, quantos estão em ganho. */
  won: number;
  /** Quantos leads entraram na etapa no período e contam, qualquer que seja a data de criação. */
  entered: number;
  /** Os que entraram mas não contam, por não ter data marcada. */
  entered_pending: number;
  /** Quantos estão na etapa agora, e quantos deles sem valor. Só em etapas em andamento. */
  open_now: number;
  open_without_value: number;
}

export interface MetricsData {
  kpis: {
    leads: number;
    open_now: number;
    won: number;
    won_value: number;
    won_without_value: number;
    /** Soma do valor dos leads em etapas em andamento, agora (não depende do período). */
    open_value: number;
    open_with_value: number;
    avg_ticket: number | null;
    avg_days_to_close: number | null;
    lost: number;
    cohort_won: number;
    cohort_lost: number;
  };
  by_bucket: { day: string; leads: number; won: number }[];
  by_source: { campaign: string; leads: number; won: number; lost: number; won_value: number }[];
  by_owner: { owner: string; leads: number; won: number; lost: number; won_value: number }[];
  funnel: FunnelStage[];
  stage_time: {
    slug: string;
    name: string;
    color: string;
    n: number;
    avg_secs: number | null;
    median_secs: number | null;
  }[];
  loss_reasons: { reason: string; n: number }[];
  loss_stages: { stage: string; n: number }[];
  win_reasons: { reason: string; n: number }[];
  response: {
    leads: number;
    measured: number;
    with_inbound: number;
    answered: number;
    unanswered: number;
    avg_secs: number | null;
    median_secs: number | null;
    within_5m: number;
    within_1h: number;
    within_24h: number;
    over_24h: number;
    engaged: number;
  };
}

export type PeriodKey = 'today' | 'yesterday' | '7d' | '30d' | '90d' | 'month' | 'all';
export type Bucket = 'day' | 'week' | 'month';

export const PERIODS: { key: PeriodKey; label: string }[] = [
  { key: 'today', label: 'Hoje' },
  { key: 'yesterday', label: 'Ontem' },
  { key: '7d', label: '7 dias' },
  { key: '30d', label: '30 dias' },
  { key: '90d', label: '90 dias' },
  { key: 'month', label: 'Este mês' },
  { key: 'all', label: 'Tudo' },
];

const BR_OFFSET_MS = 3 * 3600_000; // America/Sao_Paulo and Fortaleza, UTC-3 all year

/** Start of the Brazilian calendar day that contains `ms`, as epoch ms. */
function startOfBrDay(ms: number): number {
  const shifted = ms - BR_OFFSET_MS;
  return shifted - (((shifted % 86_400_000) + 86_400_000) % 86_400_000) + BR_OFFSET_MS;
}

export function periodRange(
  key: PeriodKey,
  now: Date = new Date(),
): { from: string; to: string; bucket: Bucket } {
  const today = startOfBrDay(now.getTime());
  const tomorrow = today + 86_400_000;
  let from = today;
  let to = tomorrow;
  let bucket: Bucket = 'day';
  if (key === 'today') {
    // from e to já são o dia de hoje
  } else if (key === 'yesterday') {
    from = today - 86_400_000;
    to = today;
  } else if (key === '7d') from = today - 6 * 86_400_000;
  else if (key === '30d') from = today - 29 * 86_400_000;
  else if (key === '90d') {
    from = today - 89 * 86_400_000;
    bucket = 'week';
  } else if (key === 'month') {
    const d = new Date(today - BR_OFFSET_MS);
    from = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) + BR_OFFSET_MS;
  } else {
    from = Date.UTC(2024, 0, 1) + BR_OFFSET_MS;
    bucket = 'month';
  }
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString(), bucket };
}

export function formatDuration(secs: number | null | undefined): string {
  if (secs === null || secs === undefined || !Number.isFinite(secs)) return '—';
  if (secs < 60) return 'menos de 1 min';
  const minutes = Math.round(secs / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest ? `${hours} h ${rest} min` : `${hours} h`;
  }
  const days = secs / 86_400;
  return `${days.toFixed(days < 10 ? 1 : 0).replace('.', ',')} dias`;
}

/** Integer percentage, or null when the base is zero. */
export function pct(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 100) : null;
}

export function pctLabel(part: number, whole: number): string {
  const p = pct(part, whole);
  return p === null ? '—' : `${p}%`;
}

/** Label for a chart bucket ("2026-12-19" → "19/12"; months as "dez/26"). */
export function bucketLabel(iso: string, bucket: Bucket): string {
  const [y, m, d] = iso.split('-');
  if (bucket === 'month') {
    const names = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
    return `${names[Number(m) - 1]}/${y.slice(2)}`;
  }
  return `${d}/${m}`;
}
