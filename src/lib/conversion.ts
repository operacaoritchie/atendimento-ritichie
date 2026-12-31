import type { FunnelStage } from '@/lib/crm-metrics';
import type { Goal } from '@/lib/goals';

/**
 * O que a conversão do Dashboard mede, conforme as metas do mês:
 * só meta de etapa (agendamento) → quem chegou à etapa; só meta de venda → quem comprou;
 * as duas → as duas taxas; nenhuma → venda.
 */
export interface ConversionView {
  /** Etapas em andamento que têm meta, na ordem do funil. */
  stages: FunnelStage[];
  /** Mostra a taxa de venda. */
  sale: boolean;
}

export function conversionView(funnel: FunnelStage[], goals: Pick<Goal, 'stage_id'>[]): ConversionView {
  const wanted = new Set(goals.map((g) => g.stage_id));
  // Etapa de outro funil não está na lista e fica de fora.
  const picked = funnel.filter((s) => wanted.has(s.id));
  const stages = picked.filter((s) => s.kind === 'open');
  // Meta sem etapa conta venda em qualquer etapa de ganho.
  const sale = wanted.has(null) || picked.some((s) => s.kind === 'won') || stages.length === 0;
  return { stages, sale };
}

/** Nome da etapa de venda deste funil ("Compra efetuada"); com mais de uma, ou nenhuma, "Venda". */
export function saleName(funnel: FunnelStage[]): string {
  const won = funnel.filter((s) => s.kind === 'won');
  return won.length === 1 ? won[0].name : 'Venda';
}
