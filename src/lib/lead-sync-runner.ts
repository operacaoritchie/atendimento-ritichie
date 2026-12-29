export type SyncScope = 'full' | 'recent';

/** A leitura completa acha o que a curta não vê. Bem menor que a janela da curta (1 hora, em /api/leads/sync). */
export const FULL_SYNC_MS = 10 * 60_000;

/** Uma sincronização por vez: tudo ao abrir, a cada 10 minutos e no botão; no resto do tempo, só o recente. */
export class LeadSyncRunner<T> {
  private running: { scope: SyncScope; done: Promise<T> } | null = null;
  private lastFull: number | null = null;

  constructor(
    private readonly post: (scope: SyncScope) => Promise<T>,
    private readonly now: () => number = Date.now,
  ) {}

  run(opts?: { full?: boolean }): Promise<T> {
    const due = this.lastFull === null || this.now() - this.lastFull >= FULL_SYNC_MS;
    const scope: SyncScope = opts?.full || due ? 'full' : 'recent';
    const current = this.running;
    // Quem chega no meio divide a rodada, a não ser que peça a completa e a de agora seja curta: aí espera a vez.
    if (current && (current.scope === 'full' || scope === 'recent')) return current.done;
    const started = this.now();
    const before = current ? current.done.catch(() => {}) : Promise.resolve();
    const done = before
      .then(() => this.post(scope))
      .then((result) => {
        if (scope === 'full') this.lastFull = started;
        return result;
      })
      .finally(() => {
        if (this.running?.done === done) this.running = null;
      });
    this.running = { scope, done };
    return done;
  }
}
