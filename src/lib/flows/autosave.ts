export type SaveState = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict';

/** Lançado por quem grava quando a revisão não é mais a que abrimos. */
export class SaveConflict extends Error {}

interface Options<T> {
  doc: T;
  revision: string;
  /** Grava e devolve a nova revisão. */
  save: (doc: T, revision: string) => Promise<string>;
  /** O que está gravado agora, para tirar a dúvida de um conflito. */
  load: () => Promise<{ doc: unknown; revision: string } | null>;
  same: (stored: unknown, doc: T) => boolean;
  onState: (state: SaveState) => void;
  delay?: number;
  retry?: number;
}

/** Salva sozinho: um envio de cada vez, sempre com o desenho mais novo, até não faltar nada. */
export class Autosave<T> {
  private doc: T;
  private saved: T;
  /** Último envio que deu erro: pode ter chegado ao banco mesmo assim. */
  private unsure: T | null = null;
  private running: Promise<boolean> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  revision: string;

  constructor(private readonly o: Options<T>) {
    this.doc = this.saved = o.doc;
    this.revision = o.revision;
  }

  get dirty(): boolean {
    return this.doc !== this.saved;
  }

  set(doc: T): void {
    if (doc === this.doc) return;
    this.doc = doc;
    if (this.stopped) return;
    if (!this.dirty && !this.running && !this.unsure) {
      this.wait(null);
      this.o.onState('saved');
      return;
    }
    this.o.onState('dirty');
    this.wait(this.o.delay ?? 900);
  }

  /** Grava agora. Devolve false se algo ficou sem gravar. */
  flush(): Promise<boolean> {
    this.wait(null);
    this.running ??= this.work().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** Nada mais a salvar (o fluxo foi excluído). */
  stop(): void {
    this.stopped = true;
    this.saved = this.doc;
    this.wait(null);
  }

  private wait(ms: number | null): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = ms === null ? null : setTimeout(() => void this.flush(), ms);
  }

  private async work(): Promise<boolean> {
    let doubts = 0;
    while (this.dirty || this.unsure) {
      if (this.stopped) return !this.dirty;
      const now = this.doc;
      this.o.onState('saving');
      try {
        this.revision = await this.o.save(now, this.revision);
        this.saved = now;
        this.unsure = null;
      } catch (err) {
        if (!(err instanceof SaveConflict)) {
          this.unsure = now;
          this.o.onState('error');
          this.wait(this.o.retry ?? 5000);
          return false;
        }
        // Só é conflito de verdade se o que está gravado não saiu desta janela.
        const stored = await this.o.load().catch(() => null);
        const mine = stored && [now, this.unsure, this.saved].some((d) => d !== null && this.o.same(stored.doc, d));
        if (!mine || ++doubts > 3) {
          this.stopped = true;
          this.o.onState('conflict');
          return false;
        }
        this.revision = stored.revision;
      }
    }
    this.o.onState('saved');
    return true;
  }
}

/** Texto igual para desenhos iguais, mesmo que o banco devolva as chaves em outra ordem. */
export function signature(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v,
  );
}
