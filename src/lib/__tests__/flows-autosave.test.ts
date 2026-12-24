import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Autosave, SaveConflict, signature, type SaveState } from '@/lib/flows/autosave';

type Doc = { v: number };

/** Banco de mentira: demora, confere a revisão como o de verdade e pode falhar depois de gravar. */
function bank(delay = 400) {
  const row = { doc: { v: 0 } as Doc, rev: 0 };
  const fail = { before: 0, after: 0 };
  let together = 0;
  let most = 0;
  const save = vi.fn(async (doc: Doc, revision: string) => {
    most = Math.max(most, ++together);
    await new Promise((r) => setTimeout(r, delay));
    together--;
    if (fail.before-- > 0) throw new Error('sem rede');
    if (revision !== String(row.rev)) throw new SaveConflict();
    row.doc = doc;
    row.rev++;
    if (fail.after-- > 0) throw new Error('resposta perdida');
    return String(row.rev);
  });
  const states: SaveState[] = [];
  const auto = new Autosave<Doc>({
    doc: row.doc, revision: '0', save, load: async () => ({ doc: row.doc, revision: String(row.rev) }),
    same: (a, b) => signature(a) === signature(b), onState: (s) => states.push(s),
  });
  return { row, fail, auto, save, states, most: () => most };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('salvar sozinho', () => {
  it('rede lenta e várias mudanças seguidas: um envio por vez, sem conflito falso', async () => {
    const b = bank(3000);
    for (let v = 1; v <= 8; v++) {
      b.auto.set({ v });
      await vi.advanceTimersByTimeAsync(1000);
      void b.auto.flush();
    }
    await vi.advanceTimersByTimeAsync(20_000);
    expect(b.row.doc).toEqual({ v: 8 });
    expect(b.most()).toBe(1);
    expect(b.states).not.toContain('conflict');
    expect(b.states.at(-1)).toBe('saved');
  });
  it('desfazer durante o envio também é gravado', async () => {
    const b = bank();
    const first = { v: 0 };
    const start = new Autosave<Doc>({ doc: first, revision: '0', save: b.save, load: async () => null, same: () => false, onState: (s) => b.states.push(s) });
    start.set({ v: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    start.set(first);
    await vi.advanceTimersByTimeAsync(5000);
    expect(b.row.doc).toEqual({ v: 0 });
    expect(b.states.at(-1)).toBe('saved');
  });
  it('desfazer antes de enviar volta para Salvo, sem enviar nada', async () => {
    const b = bank();
    const first = { v: 0 };
    const auto = new Autosave<Doc>({ doc: first, revision: '0', save: b.save, load: async () => null, same: () => false, onState: (s) => b.states.push(s) });
    auto.set({ v: 1 });
    auto.set(first);
    await vi.advanceTimersByTimeAsync(5000);
    expect(b.save).not.toHaveBeenCalled();
    expect(b.states.at(-1)).toBe('saved');
  });
  it('sem rede tenta de novo; resposta perdida não vira conflito', async () => {
    const b = bank();
    b.fail.before = 1;
    b.auto.set({ v: 1 });
    await vi.advanceTimersByTimeAsync(1500);
    expect(b.states.at(-1)).toBe('error');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(b.row.doc).toEqual({ v: 1 });
    b.fail.after = 1;
    b.auto.set({ v: 2 });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(b.states.at(-1)).toBe('saved');
    expect(b.states).not.toContain('conflict');
    b.auto.set({ v: 3 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(b.row.doc).toEqual({ v: 3 });
  });
  it('mudança feita em outra janela continua protegida', async () => {
    const b = bank();
    b.row.doc = { v: 99 };
    b.row.rev = 7;
    b.auto.set({ v: 1 });
    expect(await Promise.all([b.auto.flush(), vi.advanceTimersByTimeAsync(3000)]).then(([ok]) => ok)).toBe(false);
    expect(b.states.at(-1)).toBe('conflict');
    b.auto.set({ v: 2 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(b.row.doc).toEqual({ v: 99 });
  });
  it('compara desenhos sem ligar para a ordem das chaves', () => {
    expect(signature({ b: 1, a: { d: [1, 2], c: undefined } })).toBe(signature({ a: { d: [1, 2] }, b: 1 }));
    expect(signature([1, 2])).not.toBe(signature([2, 1]));
  });
});
