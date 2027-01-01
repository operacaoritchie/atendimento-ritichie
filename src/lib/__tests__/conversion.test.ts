import { describe, expect, it } from 'vitest';
import { conversionView, saleName } from '@/lib/conversion';
import type { FunnelStage } from '@/lib/crm-metrics';

const stage = (id: string, kind: string, name = id): FunnelStage => ({
  id, kind, name, slug: id, color: '#000',
  needs_date: false, reached: 0, pending: 0, won: 0, entered: 0, entered_pending: 0, open_now: 0, open_without_value: 0,
});
const FUNNEL = [stage('novo', 'open'), stage('agenda', 'open', 'Agendamento'), stage('compra', 'won', 'Compra efetuada')];
const ids = (goals: (string | null)[]) => {
  const v = conversionView(FUNNEL, goals.map((stage_id) => ({ stage_id })));
  return { stages: v.stages.map((s) => s.id), sale: v.sale };
};

describe('conversionView', () => {
  it('só meta de agendamento: mede quem agendou', () => {
    expect(ids(['agenda'])).toEqual({ stages: ['agenda'], sale: false });
  });
  it('só meta de faturamento: mede quem comprou, com ou sem etapa de venda escolhida', () => {
    expect(ids([null])).toEqual({ stages: [], sale: true });
    expect(ids(['compra'])).toEqual({ stages: [], sale: true });
  });
  it('as duas metas: mostra as duas', () => {
    expect(ids(['agenda', null])).toEqual({ stages: ['agenda'], sale: true });
  });
  it('sem meta: mede venda', () => {
    expect(ids([])).toEqual({ stages: [], sale: true });
  });
  it('a mesma etapa para duas pessoas aparece uma vez', () => {
    expect(ids(['agenda', 'agenda'])).toEqual({ stages: ['agenda'], sale: false });
  });
  it('meta de etapa de outro funil não entra', () => {
    expect(ids(['de-outro-funil'])).toEqual({ stages: [], sale: true });
  });
});

describe('saleName', () => {
  it('usa o nome da etapa de venda; sem uma única, diz Venda', () => {
    expect(saleName(FUNNEL)).toBe('Compra efetuada');
    expect(saleName([])).toBe('Venda');
    expect(saleName([...FUNNEL, stage('outra', 'won')])).toBe('Venda');
  });
});
