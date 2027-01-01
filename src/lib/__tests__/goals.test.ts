import { describe, expect, it } from 'vitest';
import {
  goalName,
  goalStatus,
  goalUnit,
  monthBounds,
  monthLabel,
  openValueFor,
  pendingFor,
  realizedFor,
  type GoalProgressData,
} from '../goals';

describe('monthBounds', () => {
  it('pega o mês de calendário do Brasil e conta os dias', () => {
    const b = monthBounds(new Date('2026-12-21T13:00:00Z')); // 10h em Fortaleza
    expect(b.month).toBe('2026-12-01');
    expect(b.from).toBe('2026-12-01T03:00:00.000Z');
    expect(b.to).toBe('2027-01-01T03:00:00.000Z');
    expect(b.daysTotal).toBe(31);
    expect(b.daysElapsed).toBe(21);
    expect(b.daysLeft).toBe(11);
  });
  it('à 1h da manhã de 1º de janeiro no Brasil ainda é dezembro em UTC, mas já é janeiro aqui', () => {
    const b = monthBounds(new Date('2027-01-01T04:00:00Z')); // 01h no Brasil
    expect(b.month).toBe('2027-01-01');
    expect(b.daysElapsed).toBe(1);
  });
  it('à 1h de 30/11 UTC ainda é novembro no Brasil', () => {
    const b = monthBounds(new Date('2026-12-01T01:00:00Z')); // 22h de 30/11 no Brasil
    expect(b.month).toBe('2026-11-01');
    expect(b.daysTotal).toBe(30);
    expect(b.daysLeft).toBe(1);
  });
  it('fevereiro de ano bissexto tem 29 dias', () => {
    expect(monthBounds(new Date('2028-02-10T12:00:00Z')).daysTotal).toBe(29);
  });
});

describe('monthLabel', () => {
  it('escreve o mês por extenso', () => {
    expect(monthLabel('2026-12-01')).toBe('dezembro de 2026');
    expect(monthLabel('2027-03-01')).toBe('março de 2027');
  });
});

const base = { daysElapsed: 10, daysTotal: 30, daysLeft: 21 };

describe('goalStatus', () => {
  it('calcula percentual, falta e projeção no ritmo atual', () => {
    const s = goalStatus({ ...base, target: 30000, realized: 6700 });
    expect(s.percent).toBe(22);
    expect(s.barPercent).toBe(22);
    expect(s.remaining).toBe(23300);
    expect(s.achieved).toBe(false);
    expect(s.projection).toBe(20100);
    expect(s.onTrack).toBe(false);
    expect(s.neededPerDay).toBeCloseTo(1109.52, 2);
  });
  it('meta batida: barra para em 100, falta zero e some o que precisa por dia', () => {
    const s = goalStatus({ ...base, target: 5000, realized: 6000 });
    expect(s.percent).toBe(120);
    expect(s.barPercent).toBe(100);
    expect(s.remaining).toBe(0);
    expect(s.achieved).toBe(true);
    expect(s.neededPerDay).toBeNull();
    expect(s.coverage).toBeNull();
  });
  it('sem nada fechado não há projeção nem se diz que está no ritmo', () => {
    const s = goalStatus({ ...base, target: 10000, realized: 0 });
    expect(s.percent).toBe(0);
    expect(s.projection).toBeNull();
    expect(s.onTrack).toBeNull();
  });
  it('projeção acima da meta marca como no ritmo', () => {
    const s = goalStatus({ ...base, target: 15000, realized: 6000 });
    expect(s.projection).toBe(18000);
    expect(s.onTrack).toBe(true);
  });
  it('cobertura: quanto do que falta já está em negociação', () => {
    const s = goalStatus({ ...base, target: 30000, realized: 10000, open: 10000 });
    expect(s.coverage).toBe(0.5);
    expect(goalStatus({ ...base, target: 30000, realized: 10000, open: 40000 }).coverage).toBe(2);
    expect(goalStatus({ ...base, target: 30000, realized: 10000, open: 0 }).coverage).toBeNull();
    expect(goalStatus({ ...base, target: 30000, realized: 10000 }).coverage).toBeNull();
  });
  it('último dia do mês: precisa fechar tudo hoje', () => {
    const s = goalStatus({ daysElapsed: 31, daysTotal: 31, daysLeft: 1, target: 1000, realized: 400 });
    expect(s.neededPerDay).toBe(600);
  });
});

const data: GoalProgressData = {
  won: 5,
  won_value: 20000,
  open_count: 7,
  open_value: 50000,
  by_owner: [
    { owner_id: 'u1', won: 3, won_value: 12000, open_value: 30000 },
    { owner_id: 'u2', won: 2, won_value: 8000, open_value: 20000 },
  ],
  by_stage: [
    { stage_id: 'agendou', owner_id: 'u1', count: 4, value: 1000 },
    { stage_id: 'agendou', owner_id: 'u2', count: 2, value: 500 },
    { stage_id: 'agendou', owner_id: null, count: 1, value: 0 },
    { stage_id: 'call', owner_id: 'u1', count: 3, value: 900 },
  ],
};

const won = (kind: 'revenue' | 'enrollments', owner_id: string | null) => ({ kind, owner_id, stage_id: null });

describe('realizedFor e openValueFor', () => {
  it('empresa usa o total; pessoa usa a própria linha', () => {
    expect(realizedFor(won('revenue', null), data)).toBe(20000);
    expect(realizedFor(won('enrollments', null), data)).toBe(5);
    expect(realizedFor(won('revenue', 'u1'), data)).toBe(12000);
    expect(realizedFor(won('enrollments', 'u2'), data)).toBe(2);
  });
  it('pessoa sem nenhuma venda tem realizado zero', () => {
    expect(realizedFor(won('revenue', 'u9'), data)).toBe(0);
    expect(openValueFor(won('revenue', 'u9'), data)).toBe(0);
  });
  it('negociação da empresa e da pessoa, só nas metas de faturamento sem etapa', () => {
    expect(openValueFor(won('revenue', null), data)).toBe(50000);
    expect(openValueFor(won('revenue', 'u1'), data)).toBe(30000);
    expect(openValueFor(won('enrollments', null), data)).toBeNull();
    expect(openValueFor({ kind: 'revenue', owner_id: null, stage_id: 'agendou' }, data)).toBeNull();
  });
  it('números que chegam como texto do banco também funcionam', () => {
    const asText = { ...data, won_value: '20000.50' as unknown as number };
    expect(realizedFor(won('revenue', null), asText)).toBe(20000.5);
  });
});

describe('meta por etapa', () => {
  it('empresa soma todos os responsáveis, inclusive leads sem responsável', () => {
    expect(realizedFor({ kind: 'enrollments', owner_id: null, stage_id: 'agendou' }, data)).toBe(7);
  });
  it('pessoa conta só os leads dela', () => {
    expect(realizedFor({ kind: 'enrollments', owner_id: 'u1', stage_id: 'agendou' }, data)).toBe(4);
    expect(realizedFor({ kind: 'enrollments', owner_id: 'u2', stage_id: 'agendou' }, data)).toBe(2);
  });
  it('em R$ soma o valor dos leads que entraram na etapa', () => {
    expect(realizedFor({ kind: 'revenue', owner_id: null, stage_id: 'agendou' }, data)).toBe(1500);
  });
  it('etapa que ninguém alcançou no mês dá zero, e resposta antiga sem by_stage também', () => {
    expect(realizedFor({ kind: 'enrollments', owner_id: null, stage_id: 'outra' }, data)).toBe(0);
    const { by_stage: _ignored, ...old } = data;
    void _ignored;
    expect(realizedFor({ kind: 'enrollments', owner_id: null, stage_id: 'agendou' }, old)).toBe(0);
  });
  it('quem passou pela etapa e avançou continua contado: a conta não olha a etapa atual do lead', () => {
    // o banco devolve entradas por etapa, então a mesma pessoa aparece em "call" e em "agendou"
    expect(realizedFor({ kind: 'enrollments', owner_id: 'u1', stage_id: 'call' }, data)).toBe(3);
    expect(realizedFor({ kind: 'enrollments', owner_id: 'u1', stage_id: 'agendou' }, data)).toBe(4);
  });
});

describe('goalName e goalUnit', () => {
  it('usa o nome escolhido', () => {
    const g = { name: ' Agendamentos ', kind: 'enrollments' as const, stage_id: 'agendou' };
    expect(goalName(g)).toBe('Agendamentos');
    expect(goalUnit(g)).toBe('agendamentos');
  });
  it('meta antiga sem nome: padrão da medida', () => {
    expect(goalName({ name: null, kind: 'revenue', stage_id: null })).toBe('Faturamento');
    expect(goalName({ name: null, kind: 'enrollments', stage_id: null })).toBe('Vendas');
    expect(goalUnit({ name: null, kind: 'enrollments', stage_id: null })).toBe('vendas');
  });
  it('sem nome e com etapa: usa o nome da etapa', () => {
    expect(goalName({ name: null, kind: 'enrollments', stage_id: 's' }, 'Call agendada')).toBe('Call agendada');
    expect(goalName({ name: null, kind: 'revenue', stage_id: 's' }, 'Call agendada')).toBe('Valor em Call agendada');
  });
  it('meta em R$ não tem unidade', () => {
    expect(goalUnit({ name: 'Faturamento', kind: 'revenue', stage_id: null })).toBe('');
  });
});

describe('pendingFor', () => {
  const rows: GoalProgressData = {
    won: 0, won_value: 0, open_count: 0, open_value: 0, by_owner: [],
    by_stage: [
      { stage_id: 'agenda', owner_id: 'ana', count: 2, value: 0, pending: 5 },
      { stage_id: 'agenda', owner_id: 'bia', count: 1, value: 0, pending: 1 },
      { stage_id: 'outra', owner_id: 'ana', count: 9, value: 0 },
    ],
  };
  it('soma quem ficou sem data, da empresa ou de uma pessoa, sem contar no realizado', () => {
    expect(pendingFor({ stage_id: 'agenda', owner_id: null }, rows)).toBe(6);
    expect(pendingFor({ stage_id: 'agenda', owner_id: 'ana' }, rows)).toBe(5);
    expect(realizedFor({ stage_id: 'agenda', owner_id: null, kind: 'enrollments' }, rows)).toBe(3);
  });
  it('etapa que não exige data e meta de venda dão zero', () => {
    expect(pendingFor({ stage_id: 'outra', owner_id: null }, rows)).toBe(0);
    expect(pendingFor({ stage_id: null, owner_id: null }, rows)).toBe(0);
  });
});
