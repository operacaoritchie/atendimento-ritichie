import { describe, expect, it } from 'vitest';
import { afterNight } from '@/lib/flows/night';

/** Horário de Brasília em 28 e 29/12. */
const br = (at: string) => Date.parse(`2026-12-${at}:00-03:00`);
const said = (at: string) => new Date(br(at)).toISOString();

describe('lembrete não sai de madrugada', () => {
  it.each([
    ['de dia fica como está', '28T14:00', '28T12:00', '28T14:00'],
    ['às 20h59 ainda sai', '28T20:59', '28T18:59', '28T20:59'],
    ['a partir das 21h vai para as 8h do dia seguinte', '28T21:00', '28T19:00', '29T08:00'],
    ['de madrugada vai para as 8h do mesmo dia', '29T04:32', '29T02:32', '29T08:00'],
    ['às 8h em ponto sai', '29T08:00', '29T06:00', '29T08:00'],
  ])('%s', (_, due, last, out) => {
    expect(new Date(afterNight(br(due), br(last), said(last))).toISOString()).toBe(new Date(br(out)).toISOString());
  });
  it('se às 8h as 24 horas já tiverem fechado, sai na noite anterior, antes das 21h', () => {
    // Falou às 5h; o segundo lembrete venceria às 23h, e às 8h a mensagem não sairia mais.
    expect(afterNight(br('28T23:00'), br('28T19:00'), said('28T05:00'))).toBe(br('28T20:59'));
  });
  it('sem tempo antes das 21h, fica na hora marcada', () => {
    expect(afterNight(br('28T23:00'), br('28T21:30'), said('28T05:00'))).toBe(br('28T23:00'));
  });
});
