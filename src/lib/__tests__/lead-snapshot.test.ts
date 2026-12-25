import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Lead } from '../crm-types';
import { FULL_EVERY_MS, LeadSnapshot } from '../lead-snapshot';

const T0 = Date.parse('2026-12-25T10:00:00Z');
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const lead = (id: string, updated: number, over: Partial<Lead> = {}) => ({ id, updated_at: at(updated), last_message_at: at(updated), name: id, ...over }) as Lead;

/** Banco de mentira: guarda o que a pessoa vê e conta quantas vezes cada leitura foi feita. */
let db: Lead[];
let now: number;
const calls = { full: vi.fn(), since: vi.fn() };
const make = () =>
  new LeadSnapshot(
    {
      full: async () => (calls.full(), [...db]),
      since: async (iso) => (calls.since(iso), db.filter((r) => Date.parse(r.updated_at) >= Date.parse(iso))),
      total: async () => db.length,
    },
    () => now,
  );
const ids = (l: Lead[]) => l.map((x) => x.id);

beforeEach(() => {
  now = T0 + 600_000;
  db = [lead('a', 0), lead('b', 100), lead('c', 200)];
  calls.full.mockReset();
  calls.since.mockReset();
});

describe('lista de leads', () => {
  it('primeira vez vem inteira, com a conversa mais recente em cima', async () => {
    expect(ids(await make().load())).toEqual(['c', 'b', 'a']);
    expect(calls.full).toHaveBeenCalledTimes(1);
  });
  it('depois só pede o que mudou, com 30 s de folga', async () => {
    const s = make();
    await s.load();
    db[0] = lead('a', 300, { name: 'novo nome' });
    const list = await s.load();
    expect(calls.full).toHaveBeenCalledTimes(1);
    expect(calls.since).toHaveBeenCalledWith(at(170));
    expect(ids(list)).toEqual(['a', 'c', 'b']);
    expect(list[0].name).toBe('novo nome');
  });
  it('lead novo entra sem baixar tudo', async () => {
    const s = make();
    await s.load();
    db.push(lead('d', 400));
    expect(ids(await s.load())).toEqual(['d', 'c', 'b', 'a']);
    expect(calls.full).toHaveBeenCalledTimes(1);
  });
  it('lead excluído some', async () => {
    const s = make();
    await s.load();
    db = db.filter((r) => r.id !== 'b');
    expect(ids(await s.load())).toEqual(['c', 'a']);
  });
  it('um saiu e outro entrou ao mesmo tempo: a contagem empata, mas a lista fica certa', async () => {
    const s = make();
    await s.load();
    db = [...db.filter((r) => r.id !== 'b'), lead('d', 400)];
    expect(ids(await s.load())).toEqual(['d', 'c', 'a']);
  });
  it('a pessoa passou a ver mais leads, sem nenhum ter mudado', async () => {
    const s = make();
    await s.load();
    db.push(lead('antigo', -5000));
    expect(ids(await s.load())).toContain('antigo');
  });
  it('de tempos em tempos vem inteira de novo', async () => {
    const s = make();
    await s.load();
    now += FULL_EVERY_MS;
    await s.load();
    expect(calls.full).toHaveBeenCalledTimes(2);
  });
  it('mudança demais para uma página: baixa tudo', async () => {
    const full = vi.fn(async () => [...db]);
    const s = new LeadSnapshot({ full, since: async () => null, total: async () => db.length }, () => now);
    await s.load();
    await s.load();
    expect(full).toHaveBeenCalledTimes(2);
  });
  it('resposta atrasada não traz de volta a versão antiga', async () => {
    let slow: (v: Lead[]) => void = () => {};
    const answers = [Promise.resolve([lead('a', 0)]), new Promise<Lead[]>((r) => (slow = r)), Promise.resolve([lead('a', 50, { name: 'nova' })])];
    const s = new LeadSnapshot({ full: async () => answers.shift()!, since: async () => answers.shift()!, total: async () => 1 }, () => now);
    await s.load();
    const late = s.load();
    await s.load();
    slow([lead('a', 0, { name: 'velha' })]);
    expect((await late)[0].name).toBe('nova');
  });
  it('sem nenhum lead e erro na leitura: não inventa nada', async () => {
    db = [];
    expect(await make().load()).toEqual([]);
    const s = new LeadSnapshot({ full: async () => Promise.reject(new Error('sem rede')), since: async () => [], total: async () => 0 });
    await expect(s.load()).rejects.toThrow('sem rede');
  });
});
