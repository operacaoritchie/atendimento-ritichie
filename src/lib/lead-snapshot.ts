import type { Lead } from './crm-types';

/** De quanto em quanto tempo a lista vem inteira mesmo assim, por garantia. */
export const FULL_EVERY_MS = 5 * 60_000;
/** Folga para trás: uma gravação demorada pode aparecer com horário um pouco antigo. */
export const OVERLAP_MS = 30_000;

export interface LeadSource {
  /** Todos os leads que a pessoa vê. */
  full(): Promise<Lead[]>;
  /** Só os alterados desde `iso`, ou null quando são demais para uma página. */
  since(iso: string): Promise<Lead[] | null>;
  /** Quantos leads a pessoa vê agora. */
  total(): Promise<number>;
}

const ms = (iso: string | null) => (iso ? Date.parse(iso) : -Infinity);

/**
 * Lista de leads que baixa inteira uma vez e depois só o que mudou.
 * Lead excluído ou que saiu da vista da pessoa não aparece entre os alterados: quem denuncia é a contagem,
 * e aí a lista vem inteira de novo.
 */
export class LeadSnapshot {
  private rows = new Map<string, Lead>();
  private fullAt = -Infinity;

  constructor(
    private source: LeadSource,
    private now: () => number = Date.now,
  ) {}

  async load(): Promise<Lead[]> {
    if (this.rows.size === 0 || this.now() - this.fullAt >= FULL_EVERY_MS) return this.reload();
    const newest = Math.max(...[...this.rows.values()].map((r) => ms(r.updated_at)));
    const [changed, total] = await Promise.all([this.source.since(new Date(newest - OVERLAP_MS).toISOString()), this.source.total()]);
    if (!changed) return this.reload();
    const next = new Map(this.rows);
    for (const row of changed) next.set(row.id, this.newer(row));
    if (next.size !== total) return this.reload();
    this.rows = next;
    return this.list();
  }

  private async reload(): Promise<Lead[]> {
    const startedAt = this.now();
    const all = await this.source.full();
    this.rows = new Map(all.map((row) => [row.id, this.newer(row)]));
    this.fullAt = startedAt;
    return this.list();
  }

  /** Duas leituras podem terminar fora de ordem: a versão mais nova do lead fica. */
  private newer(row: Lead): Lead {
    const have = this.rows.get(row.id);
    return have && ms(have.updated_at) > ms(row.updated_at) ? have : row;
  }

  private list(): Lead[] {
    return [...this.rows.values()].sort((a, b) => {
      const [x, y] = [ms(a.last_message_at), ms(b.last_message_at)];
      return x === y ? 0 : y > x ? 1 : -1;
    });
  }
}
