import { describe, expect, it } from 'vitest';
import type { Lead, LeadEvent, PipelineStage } from '../crm-types';
import { attendanceOf, buildHistory, type HistoryRow, type LeadHistory } from '../lead-history';

const stages: PipelineStage[] = [
  { id: 'a', pipeline_id: 'p', slug: 'novo', name: 'Novo lead', position: 1, color: '#000', kind: 'open', meta_event: null },
  { id: 'b', pipeline_id: 'p', slug: 'agendamento', name: 'Agendamento', position: 2, color: '#000', kind: 'open', meta_event: null },
];
const lead = { id: 'l1', stage_id: 'a', created_at: '2026-01-01T09:59:00Z', stage_changed_at: '2026-01-01T09:59:00Z', source: null, last_direction: 'outgoing', call_at: null, team_called_at: null } as unknown as Lead;
const who = (id: string | null) => (id === 'u1' ? 'Bia' : 'Equipe');

/** '10:00:05 sent ia' → uma linha do histórico; o dia é o mesmo, salvo `D2 `. */
const rows = (...lines: string[]): HistoryRow[] =>
  lines.map((l) => {
    const [, day, time, kind, mark, detail] = /^(?:D(\d+) )?(\S+) (\S+)(?: (ia|robo))?(?: “(.+)”)?$/.exec(l)!;
    return { at: `2026-01-0${day ?? 1}T${time}Z`, kind: kind as HistoryRow['kind'], ...(mark && { flow: 'Fluxo A' }), ...(mark === 'ia' && { ai: true }), ...(detail && { detail }) };
  });
const hist = (items: HistoryRow[], extra: Partial<LeadHistory> = {}): LeadHistory => ({ paused: false, optedOut: false, session: null, items, ...extra });
const back = (at: string): LeadEvent => ({ id: 'rb', lead_id: 'l1', user_id: 'u1', kind: 'robot_back', from_stage_id: null, to_stage_id: null, reason: null, value: null, created_at: at });
const lines = (items: HistoryRow[], events: LeadEvent[] = [], l = lead) =>
  buildHistory(l, events, hist(items), stages, who, new Date('2026-01-05T00:00:00Z')).map((i) => (i.detail ? `${i.title} | ${i.detail}` : i.title)).slice(1);

describe('histórico completo', () => {
  it('junta a conversa com a IA em uma linha e conta os dois lados', () => {
    expect(lines(rows(
      '10:00:00 lead', '10:00:10 started robo', '10:00:10 sent robo', '10:00:10 sent robo',
      '10:00:30 lead', '10:01:00 sent ia', '10:01:00 sent ia', '10:02:00 lead', '10:02:30 sent ia',
    ))).toEqual(['Lead escreveu', 'Robô começou: Fluxo A', 'Robô respondeu | 2 mensagens nossas e 1 da pessoa', 'IA atendeu | 3 mensagens nossas e 1 da pessoa']);
  });

  it('IA chama a equipe com o motivo, a equipe assume e a conversa volta ao robô', () => {
    expect(lines(
      rows('10:00:00 sent ia', '10:05:00 handoff ia “Pediu para falar com uma pessoa”', '10:17:00 team', '10:18:00 lead', '10:19:00 team', 'D2 09:00:00 lead', 'D2 09:00:20 sent ia'),
      [back('2026-01-01T12:00:00Z')],
    )).toEqual([
      'IA atendeu',
      'IA chamou a equipe | Pediu para falar com uma pessoa',
      'Equipe atendeu | Respondeu em 12 min · 2 mensagens nossas e 1 da pessoa',
      'Conversa devolvida ao robô | Bia',
      'Lead escreveu',
      'IA atendeu',
    ]);
  });

  it('chamada antiga, sem motivo guardado: usa o que aconteceu no mesmo passo', () => {
    const reason = (...l: string[]) => lines(rows(...l)).at(-1);
    expect(reason('10:00:00 choice robo “Falar com a equipe”', '10:00:00 handoff robo')).toBe('Robô chamou a equipe | Escolheu “Falar com a equipe”');
    expect(reason('10:00:00 timeout robo', '10:00:00 handoff robo')).toBe('Robô chamou a equipe | Não respondeu no prazo');
    expect(reason('10:00:00 unknown robo', '10:00:00 handoff robo')).toBe('Robô chamou a equipe | Escreveu algo que o robô não entendeu');
    expect(reason('10:00:00 handoff robo')).toBe('Robô chamou a equipe');
  });

  it('separa follow-up, disparo, modelo da conversa e envio automático', () => {
    expect(lines(rows(
      '10:00:00 sent robo', '12:00:00 timeout robo', '12:00:00 sent robo', '12:00:00 sent robo',
      '13:00:00 broadcast “modelo_x”', '14:00:00 team_template “modelo_y”', '15:00:00 auto', '16:00:00 timeout robo',
    ))).toEqual(['Robô respondeu', 'Follow-up enviado pelo robô', 'Disparo: modelo_x', 'Equipe enviou o modelo modelo_y', 'Mensagem automática', 'Não respondeu no prazo']);
  });

  it('toque em botão aparece uma vez, como escolha', () => {
    expect(lines(rows('10:00:00 sent robo', '10:00:16 lead', '10:00:23 choice robo “Ver valores”', '10:00:23 sent robo'))).toEqual(['Robô respondeu', 'Escolheu “Ver valores”', 'Robô respondeu']);
  });

  it('conversa que volta depois de horas é outra linha', () => {
    expect(lines(rows('10:00:00 team', '10:10:00 team', 'D2 10:00:00 team'))).toEqual(['Equipe atendeu | 2 mensagens nossas', 'Equipe atendeu']);
  });

  it('mantém etapa no lugar certo e não repete as linhas do resumo antigo', () => {
    const moved: LeadEvent = { ...back('2026-01-01T10:30:00Z'), id: 'e1', kind: 'stage_change', from_stage_id: 'a', to_stage_id: 'b' };
    const l = { ...lead, stage_id: 'b', first_inbound_at: '2026-01-01T10:00:00Z', first_reply_at: '2026-01-01T10:01:00Z', engaged_at: '2026-01-01T10:00:00Z' } as Lead;
    const out = lines(rows('10:00:00 lead', '10:01:00 team', '11:00:00 team'), [moved], l);
    expect(out).toHaveLength(3);
    expect(out[0]).toBe('Lead escreveu');
    expect(out.at(-1)).toContain('Agendamento');
    expect(out.at(-1)).toContain('Bia');
    expect(lines([], [{ ...moved, user_id: null }], l).at(-1)).toMatch(/· Robô$/);
  });
});

describe('resumo do card', () => {
  const now = (items: HistoryRow[], extra: Partial<LeadHistory> = {}, l: Partial<Lead> = {}, events: LeadEvent[] = []) => attendanceOf({ ...lead, ...l }, events, hist(items, extra), who);

  it('esperando a equipe, com o motivo', () => {
    expect(now(rows('10:00:00 sent ia', '10:05:00 handoff ia “Quer reservar”'), { paused: true }, { team_called_at: '2026-01-01T10:05:00Z' })).toEqual({
      who: 'Esperando a equipe', waiting: true, since: '2026-01-01T10:05:00Z', why: 'Quer reservar', last: { what: 'IA', at: '2026-01-01T10:00:00Z' },
    });
  });

  it('a equipe assumiu: desde quando e pelo chamado', () => {
    expect(now(rows('10:05:00 handoff ia “Quer reservar”', '10:10:00 team', '10:20:00 team'), { paused: true })).toMatchObject({ who: 'Equipe', waiting: false, since: '2026-01-01T10:10:00Z', why: 'Quer reservar', last: { what: 'Equipe', at: '2026-01-01T10:20:00Z' } });
    expect(now(rows('10:10:00 team'), { paused: true }).why).toBe('A equipe assumiu a conversa');
  });

  it('com a IA: pelo fluxo, ou porque alguém devolveu', () => {
    const items = rows('10:00:00 started robo', '10:00:00 sent robo', '10:05:00 sent ia');
    const session = { flow: 'Fluxo A', ai: true };
    expect(now(items, { session })).toMatchObject({ who: 'IA', since: '2026-01-01T10:00:00Z', why: 'Fluxo Fluxo A' });
    expect(now(items, { session }, {}, [back('2026-01-01T11:00:00Z')])).toMatchObject({ who: 'IA', since: '2026-01-01T11:00:00Z', why: 'Bia devolveu ao robô' });
  });

  it('disparo é o último contato, e não vira atendimento da equipe', () => {
    expect(now(rows('10:00:00 team', 'D2 10:00:00 broadcast “modelo_x”'))).toMatchObject({ who: 'Ninguém agora', waiting: false, last: { what: 'Disparo', at: '2026-01-02T10:00:00Z' } });
  });

  it('a pessoa falou por último e nada está em andamento: destaca', () => {
    expect(now(rows('10:00:00 team', '10:30:00 lead'))).toMatchObject({ who: 'Ninguém agora', waiting: true, why: 'A pessoa falou por último', last: { what: 'Equipe', at: '2026-01-01T10:00:00Z' } });
    expect(now([])).toMatchObject({ waiting: false, why: 'Ainda não há conversa registrada' });
  });

  it('pediu para parar', () => {
    expect(now(rows('10:00:00 opted_out robo'), { optedOut: true }).why).toBe('Pediu para não receber mensagens');
  });
});
