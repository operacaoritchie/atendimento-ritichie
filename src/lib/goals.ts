/** Meta do mês: contas puras (percentual, falta, projeção, cobertura do pipeline) e o mês no fuso do Brasil. */

export type GoalKind = 'revenue' | 'enrollments';

export interface Goal {
  id: string;
  /** 1º dia do mês, `YYYY-MM-01`. */
  month: string;
  kind: GoalKind;
  /** Nulo = meta da empresa inteira. */
  owner_id: string | null;
  target: number;
  /** Nome que a equipe dá à meta (Agendamentos, Pacientes…). Nulo nas metas antigas. */
  name: string | null;
  /** Etapa do funil que conta. Nulo = leads fechados em qualquer etapa de ganho no mês. */
  stage_id: string | null;
}

/** Resposta de `crm_goal_progress`: o que já fechou e o que está em negociação. */
export interface GoalProgressData {
  won: number;
  won_value: number;
  open_count: number;
  open_value: number;
  by_owner: { owner_id: string | null; won: number; won_value: number; open_value: number }[];
  /**
   * Quantos leads entraram em cada etapa no período, por responsável (e o valor deles hoje).
   * `pending`: entraram sem data marcada em etapa que exige data; não estão em `count`.
   */
  by_stage?: { stage_id: string; owner_id: string | null; count: number; value: number; pending?: number }[];
}

const BR_OFFSET_MS = 3 * 3600_000; // Brasília e Fortaleza: UTC-3 o ano todo
const DAY_MS = 86_400_000;

export const GOAL_KIND_LABEL: Record<GoalKind, string> = {
  revenue: 'Faturamento',
  enrollments: 'Vendas',
};

export interface MonthBounds {
  /** `YYYY-MM-01`, a chave da meta. */
  month: string;
  /** Início e fim do mês no fuso do Brasil, em ISO. */
  from: string;
  to: string;
  daysTotal: number;
  /** Dias já corridos, contando hoje (mínimo 1). */
  daysElapsed: number;
  /** Dias que faltam, contando hoje (mínimo 1). */
  daysLeft: number;
}

/** O mês de calendário (fuso do Brasil) que contém `now`. */
export function monthBounds(now: Date = new Date()): MonthBounds {
  const local = new Date(now.getTime() - BR_OFFSET_MS);
  const year = local.getUTCFullYear();
  const monthIndex = local.getUTCMonth();
  const startMs = Date.UTC(year, monthIndex, 1) + BR_OFFSET_MS;
  const endMs = Date.UTC(year, monthIndex + 1, 1) + BR_OFFSET_MS;
  const daysTotal = Math.round((endMs - startMs) / DAY_MS);
  const day = local.getUTCDate();
  return {
    month: `${year}-${String(monthIndex + 1).padStart(2, '0')}-01`,
    from: new Date(startMs).toISOString(),
    to: new Date(endMs).toISOString(),
    daysTotal,
    daysElapsed: Math.min(daysTotal, Math.max(1, day)),
    daysLeft: Math.max(1, daysTotal - day + 1),
  };
}

const MONTH_NAMES = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];

/** "2026-12-01" → "dezembro de 2026". */
export function monthLabel(month: string): string {
  const [year, m] = month.split('-').map(Number);
  const name = MONTH_NAMES[(m ?? 1) - 1] ?? '';
  return `${name} de ${year}`;
}

export interface GoalStatus {
  target: number;
  realized: number;
  /** Percentual inteiro, sem teto (110 = passou da meta). */
  percent: number;
  /** Percentual para a barra: de 0 a 100. */
  barPercent: number;
  /** O que falta, nunca negativo. */
  remaining: number;
  achieved: boolean;
  /** Quanto fecharia no fim do mês se o ritmo até hoje continuar; nulo se ainda não fechou nada. */
  projection: number | null;
  /** A projeção alcança a meta. Nulo quando não há projeção. */
  onTrack: boolean | null;
  /** Quanto precisa fechar por dia, a partir de hoje; nulo se já bateu. */
  neededPerDay: number | null;
  /** Quanto do que falta o que está em negociação cobre (1 = 100%); nulo sem o que cobrir. */
  coverage: number | null;
}

export function goalStatus(input: {
  target: number;
  realized: number;
  daysElapsed: number;
  daysTotal: number;
  daysLeft: number;
  /** O que está em negociação agora, na mesma unidade (só faz sentido em R$). */
  open?: number | null;
}): GoalStatus {
  const { target, realized, daysElapsed, daysTotal, daysLeft, open } = input;
  const percent = target > 0 ? Math.round((realized / target) * 100) : 0;
  const remaining = Math.max(0, target - realized);
  const achieved = target > 0 && realized >= target;
  const projection =
    realized > 0 && daysElapsed > 0 ? Math.round((realized / daysElapsed) * daysTotal * 100) / 100 : null;
  return {
    target,
    realized,
    percent,
    barPercent: Math.min(100, Math.max(0, percent)),
    remaining,
    achieved,
    projection,
    onTrack: projection === null ? null : projection >= target,
    neededPerDay: achieved ? null : Math.round((remaining / Math.max(1, daysLeft)) * 100) / 100,
    coverage: !achieved && remaining > 0 && open != null && open > 0 ? open / remaining : null,
  };
}

/** Realizado de uma meta: da empresa (total) ou de uma pessoa. */
export function realizedFor(
  goal: Pick<Goal, 'kind' | 'owner_id' | 'stage_id'>,
  data: GoalProgressData,
): number {
  if (goal.stage_id) {
    const rows = (data.by_stage ?? []).filter(
      (r) => r.stage_id === goal.stage_id && (goal.owner_id === null || r.owner_id === goal.owner_id),
    );
    return rows.reduce((sum, r) => sum + Number(goal.kind === 'revenue' ? r.value : r.count), 0);
  }
  const source =
    goal.owner_id === null
      ? { won: data.won, won_value: data.won_value }
      : (data.by_owner.find((o) => o.owner_id === goal.owner_id) ?? { won: 0, won_value: 0 });
  return goal.kind === 'revenue' ? Number(source.won_value) : Number(source.won);
}

/** Entraram na etapa da meta sem data marcada, e por isso não contam. */
export function pendingFor(goal: Pick<Goal, 'owner_id' | 'stage_id'>, data: GoalProgressData): number {
  return (data.by_stage ?? [])
    .filter((r) => r.stage_id === goal.stage_id && (goal.owner_id === null || r.owner_id === goal.owner_id))
    .reduce((sum, r) => sum + Number(r.pending ?? 0), 0);
}

/**
 * O que está em negociação no escopo da meta (empresa ou pessoa).
 * Só cobre metas de fechamento (sem etapa escolhida); nas metas de etapa não faz sentido.
 */
export function openValueFor(
  goal: Pick<Goal, 'owner_id' | 'stage_id' | 'kind'>,
  data: GoalProgressData,
): number | null {
  if (goal.stage_id || goal.kind !== 'revenue') return null;
  if (goal.owner_id === null) return Number(data.open_value);
  return Number(data.by_owner.find((o) => o.owner_id === goal.owner_id)?.open_value ?? 0);
}

/** Nome da meta na tela: o que a equipe escreveu ou, nas antigas, o padrão da medida. */
export function goalName(goal: Pick<Goal, 'name' | 'kind' | 'stage_id'>, stageName?: string | null): string {
  const own = goal.name?.trim();
  if (own) return own;
  if (goal.stage_id && stageName) return goal.kind === 'revenue' ? `Valor em ${stageName}` : stageName;
  return GOAL_KIND_LABEL[goal.kind];
}

/** Palavra que acompanha a quantidade ("2 de 5 agendamentos"); vazia nas metas em R$. */
export function goalUnit(goal: Pick<Goal, 'name' | 'kind' | 'stage_id'>, stageName?: string | null): string {
  return goal.kind === 'revenue' ? '' : goalName(goal, stageName).toLocaleLowerCase('pt-BR');
}
