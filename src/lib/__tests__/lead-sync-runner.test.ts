import { describe, expect, it, vi } from 'vitest';
import { FULL_SYNC_MS, LeadSyncRunner } from '@/lib/lead-sync-runner';

// Quem decide se a rodada lê tudo ou só o que mexeu na última hora.

function setup() {
  const clock = { now: 1_000_000 };
  const pending: { scope: string; ok: () => void; fail: () => void }[] = [];
  const post = vi.fn((scope: 'full' | 'recent') => new Promise<string>((resolve, reject) => {
    pending.push({ scope, ok: () => resolve(scope), fail: () => reject(new Error('caiu')) });
  }));
  return { clock, pending, post, runner: new LeadSyncRunner(post, () => clock.now) };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('rodadas da sincronização', () => {
  it('ao abrir lê tudo; depois só o recente; passados 10 minutos, tudo de novo', async () => {
    const { clock, pending, post, runner } = setup();
    const go = async () => { const p = runner.run(); await tick(); pending.at(-1)!.ok(); await p; };
    await go(); clock.now += 45_000; await go(); clock.now += FULL_SYNC_MS; await go();
    expect(post.mock.calls.map(([s]) => s)).toEqual(['full', 'recent', 'full']);
  });
  it('leitura completa que falhou não conta: a próxima também é completa', async () => {
    const { pending, post, runner } = setup();
    const p = runner.run(); await tick(); pending[0].fail();
    await expect(p).rejects.toThrow('caiu');
    void runner.run(); await tick();
    expect(post.mock.calls.map(([s]) => s)).toEqual(['full', 'full']);
  });
  it('botão de atualizar sempre lê tudo', async () => {
    const { pending, post, runner } = setup();
    const p = runner.run(); await tick(); pending[0].ok(); await p;
    void runner.run({ full: true }); await tick();
    expect(post).toHaveBeenLastCalledWith('full');
  });
  it('quem chega durante uma rodada divide a mesma', async () => {
    const { pending, post, runner } = setup();
    const a = runner.run(); const b = runner.run(); await tick(); pending[0].ok();
    expect(await Promise.all([a, b])).toEqual(['full', 'full']);
    expect(post).toHaveBeenCalledTimes(1);
  });
  it('botão durante uma rodada curta espera ela acabar e lê tudo, sem duas ao mesmo tempo', async () => {
    const { pending, post, runner } = setup();
    const first = runner.run(); await tick(); pending[0].ok(); await first;
    const short = runner.run(); const manual = runner.run({ full: true }); await tick();
    expect(post.mock.calls.map(([s]) => s)).toEqual(['full', 'recent']);
    pending[1].ok(); await short; await tick();
    expect(post.mock.calls.map(([s]) => s)).toEqual(['full', 'recent', 'full']);
    pending[2].ok();
    expect(await manual).toBe('full');
  });
});
