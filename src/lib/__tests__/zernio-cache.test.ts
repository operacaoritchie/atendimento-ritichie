import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_DRAFT } from '@/lib/whatsapp/template-draft';

// Contas, perfis e modelos quase nunca mudam: um servidor lê da Zernio e os outros aproveitam.

const h = vi.hoisted(() => ({ store: new Map<string, unknown>() }));
vi.mock('@vercel/functions', () => ({
  getCache: () => ({
    get: async (k: string) => h.store.get(k) ?? null,
    set: async (k: string, v: unknown) => { h.store.set(k, structuredClone(v)); },
    delete: async (k: string) => { h.store.delete(k); },
  }),
}));

let calls: string[];
let status: number;
let accounts: Record<string, unknown>[];
const settings = async () => { vi.resetModules(); return import('@/lib/server/settings'); };
const templates = async () => { vi.resetModules(); return import('@/lib/server/templates'); };
const count = (path: string) => calls.filter((c) => c === path).length;

beforeEach(() => {
  h.store.clear(); calls = []; status = 200;
  accounts = [{ _id: 'WA', platform: 'whatsapp' }, { _id: 'FB', platform: 'facebook' }];
  process.env.ZERNIO_API_KEY = 'k';
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const path = new URL(String(input)).pathname.replace('/api', '');
    calls.push(`${init?.method ?? 'GET'} ${path}`);
    if (status !== 200) return Response.json({ error: 'cheio' }, { status });
    return Response.json({ accounts, profiles: [{ _id: 'p' }], templates: [{ name: 'm1' }] });
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('contas e perfis', () => {
  it('três servidores, uma leitura só', async () => {
    for (let i = 0; i < 3; i++) {
      const r = await (await settings()).fetchMessageAccounts();
      expect(r).toEqual({ accounts: [{ _id: 'WA', platform: 'whatsapp' }], profiles: [{ _id: 'p' }] });
    }
    expect(count('GET /v1/accounts')).toBe(1);
    expect(count('GET /v1/profiles')).toBe(1);
  });
  it('atualizar pela tela lê de novo, e os outros servidores já veem a conta nova', async () => {
    await (await settings()).fetchMessageAccounts();
    accounts = [...accounts, { _id: 'IG', platform: 'instagram' }];
    await (await settings()).fetchMessageAccounts({ forceRefresh: true });
    const r = await (await settings()).fetchMessageAccounts();
    expect(r).toMatchObject({ accounts: [{ _id: 'WA' }, { _id: 'IG' }] });
    expect(count('GET /v1/accounts')).toBe(2);
  });
  it('erro da Zernio chega a quem pediu e não fica guardado', async () => {
    status = 429;
    const r = await (await settings()).fetchMessageAccounts();
    expect((r as Response).status).toBe(429);
    status = 200;
    expect(await (await settings()).fetchMessageAccounts()).toMatchObject({ accounts: [{ _id: 'WA' }] });
  });
});

describe('modelos do WhatsApp', () => {
  it('leituras seguidas do assistente gastam uma chamada', async () => {
    for (let i = 0; i < 3; i++) expect(await (await templates()).recentTemplates('WA')).toEqual([{ name: 'm1' }]);
    expect(count('GET /v1/whatsapp/templates')).toBe(1);
  });
  it('listTemplates sempre lê da Zernio', async () => {
    const { listTemplates } = await templates();
    await listTemplates('WA'); await listTemplates('WA');
    expect(count('GET /v1/whatsapp/templates')).toBe(2);
  });
  it('mandar um modelo para análise apaga a lista guardada', async () => {
    const t = await templates();
    await t.recentTemplates('WA');
    await t.submitTemplate('WA', { ...EMPTY_DRAFT, name: 'novo', body: 'oi' });
    await t.recentTemplates('WA');
    expect(count('GET /v1/whatsapp/templates')).toBe(2);
  });
  it('erro da Zernio devolve nulo e não fica guardado', async () => {
    status = 429;
    expect(await (await templates()).recentTemplates('WA')).toBeNull();
    status = 200;
    expect(await (await templates()).recentTemplates('WA')).toEqual([{ name: 'm1' }]);
  });
});
