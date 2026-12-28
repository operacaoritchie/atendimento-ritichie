/** Brasília, UTC-3 o ano todo. */
const OFFSET_MS = 3 * 3_600_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
export const NIGHT = { from: 21, to: 8 };
/** Folga antes de fechar a janela de 24 horas da pessoa. */
const WINDOW_MS = DAY_MS - 15 * 60_000;

/**
 * Lembrete não sai de madrugada: o prazo que vence entre 21h e 8h espera até as 8h.
 * Se às 8h a janela de 24 horas já tiver fechado, sai na noite anterior, antes das 21h.
 */
export function afterNight(due: number, now: number, lastInboundAt: string | null): number {
  const local = due - OFFSET_MS;
  const midnight = Math.floor(local / DAY_MS) * DAY_MS;
  const hour = (local - midnight) / HOUR_MS;
  if (hour >= NIGHT.to && hour < NIGHT.from) return due;
  const morning = midnight + (hour < NIGHT.to ? 0 : DAY_MS) + NIGHT.to * HOUR_MS + OFFSET_MS;
  if (!lastInboundAt || morning <= Date.parse(lastInboundAt) + WINDOW_MS) return morning;
  const evening = morning - (NIGHT.to + 24 - NIGHT.from) * HOUR_MS - 60_000;
  return evening > now ? evening : due;
}
