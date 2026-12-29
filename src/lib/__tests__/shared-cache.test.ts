import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Cache dividido entre os servidores da Vercel. Cada `import` depois de `resetModules` faz o papel de outro servidor.

const h = vi.hoisted(() => ({ store: new Map<string, unknown>(), down: false }));
vi.mock('@vercel/functions', () => ({
  getCache: () => ({
    get: async (k: string) => { if (h.down) throw new Error('fora'); return h.store.has(k) ? structuredClone(h.store.get(k)) : null; },
    set: async (k: string, v: unknown) => { if (h.down) throw new Error('fora'); h.store.set(k, structuredClone(v)); },
    delete: async (k: string) => { if (h.down) throw new Error('fora'); h.store.delete(k); },
  }),
}));

const server = async () => { vi.resetModules(); return import('@/lib/server/shared-cache'); };

beforeEach(() => { h.store.clear(); h.down = false; vi.useFakeTimers({ now: new Date('2026-12-29T14:00:00Z') }); });
afterEach(() => vi.useRealTimers());

describe('cache dividido', () => {
  it('o segundo servidor aproveita o que o primeiro leu', async () => {
    const load = vi.fn(async () => ['a']);
    await (await server()).remember('k', 300, load);
    expect(await (await server()).remember('k', 300, load)).toEqual(['a']);
    expect(load).toHaveBeenCalledTimes(1);
  });
  it('cache fora do ar: lê da fonte e guarda só na memória, por até 60 segundos', async () => {
    h.down = true;
    const load = vi.fn(async () => ['a']);
    const { remember } = await server();
    expect(await remember('k', 300, load)).toEqual(['a']);
    await remember('k', 300, load);
    expect(load).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_001);
    await remember('k', 300, load);
    expect(load).toHaveBeenCalledTimes(2);
  });
  it('dez pedidos ao mesmo tempo dividem uma leitura só', async () => {
    const load = vi.fn(async () => ['a']);
    const { remember } = await server();
    const all = await Promise.all(Array.from({ length: 10 }, () => remember('k', 300, load)));
    expect(all.every((v) => v?.[0] === 'a')).toBe(true);
    expect(load).toHaveBeenCalledTimes(1);
  });
  it('a leitura dividida falhou: quem esperava tenta por conta própria e recebe o próprio erro', async () => {
    const { remember } = await server();
    const first = remember('k', 300, async () => null);
    const second = vi.fn(async () => { throw new Error('meu erro'); });
    const waiting = remember('k', 300, second);
    expect(await first).toBeNull();
    await expect(waiting).rejects.toThrow('meu erro');
  });
  it('resposta nula não é guardada', async () => {
    const load = vi.fn<() => Promise<string[] | null>>().mockResolvedValueOnce(null).mockResolvedValueOnce(['b']);
    const { remember } = await server();
    expect(await remember('k', 300, load)).toBeNull();
    expect(await remember('k', 300, load)).toEqual(['b']);
  });
  it('fresh lê de novo e troca o que estava guardado', async () => {
    const { remember } = await server();
    await remember('k', 300, async () => 'velho');
    expect(await remember('k', 300, async () => 'novo', { fresh: true })).toBe('novo');
    expect(await (await server()).remember('k', 300, async () => 'outro')).toBe('novo');
  });
  it('forget apaga', async () => {
    const { remember, forget } = await server();
    await remember('k', 300, async () => 'velho');
    await forget('k');
    expect(await remember('k', 300, async () => 'novo')).toBe('novo');
  });
});
