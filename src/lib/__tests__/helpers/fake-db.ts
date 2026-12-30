/**
 * Banco de mentira para os testes do MCP: imita o pouco do cliente do Supabase que as ferramentas
 * usam (select, eq, order, range, limit, maybeSingle, insert, update, upsert, delete e rpc).
 * `tables` já deve conter só o que a pessoa enxergaria: é assim que os testes simulam as regras de
 * acesso do banco (RLS). `denyWrites` simula a regra do banco que não deixa gravar numa tabela
 * (a gravação "funciona" mas não atinge linha nenhuma, como na RLS de verdade).
 */
type Row = Record<string, unknown>;
type DbError = { message: string; code?: string };

export interface FakeDbData {
  tables: Record<string, Row[]>;
  rpc?: Record<string, (args: Row) => unknown>;
  /** Tabela ou função que deve falhar, para testar o tratamento de erro. */
  failOn?: string;
  /** Tabela em que só a gravação falha (a leitura continua funcionando). */
  failWritesOn?: string;
  /** Erro devolvido em `failOn` e `failWritesOn` (padrão: falha genérica). */
  failWith?: DbError;
  /** Tabelas em que a gravação não atinge nenhuma linha (RLS). */
  denyWrites?: string[];
}

export interface FakeWrite {
  table: string;
  op: 'insert' | 'update' | 'upsert' | 'delete';
  values?: unknown;
  filters: [string, unknown][];
}

class Query {
  private filters: [string, unknown][] = [];
  private excluded: [string, unknown][] = [];
  private from = 0;
  private to = Number.POSITIVE_INFINITY;
  private op: FakeWrite['op'] | null = null;
  private values: unknown;
  private wantsRows = false;
  private done: { data: Row[] | null; error: DbError | null } | null = null;

  constructor(
    private readonly data: FakeDbData,
    private readonly table: string,
    private readonly log: string[],
    private readonly writes: FakeWrite[],
  ) {}

  select(columns?: string) {
    if (this.op) this.wantsRows = true;
    else this.log.push(`${this.table}:${columns ?? '*'}`);
    return this;
  }
  insert(values: unknown) {
    this.op = 'insert';
    this.values = values;
    return this;
  }
  upsert(values: unknown) {
    this.op = 'upsert';
    this.values = values;
    return this;
  }
  update(values: unknown) {
    this.op = 'update';
    this.values = values;
    return this;
  }
  delete() {
    this.op = 'delete';
    return this;
  }
  eq(column: string, value: unknown) {
    this.filters.push([column, value]);
    return this;
  }
  neq(column: string, value: unknown) {
    this.excluded.push([column, value]);
    return this;
  }
  order() {
    return this;
  }
  range(from: number, to: number) {
    this.from = from;
    this.to = to;
    return this;
  }
  limit(n: number) {
    this.to = this.from + n - 1;
    return this;
  }

  private matches(row: Row): boolean {
    return this.filters.every(([c, v]) => row[c] === v) && this.excluded.every(([c, v]) => row[c] !== v);
  }

  private run(): { data: Row[] | null; error: DbError | null } {
    if (this.done) return this.done;
    this.done = this.compute();
    return this.done;
  }

  private compute(): { data: Row[] | null; error: DbError | null } {
    if (this.data.failOn === this.table) {
      return { data: null, error: this.data.failWith ?? { message: 'falha simulada' } };
    }
    const rows = (this.data.tables[this.table] ??= []);
    // Leitura devolve cópias, como o banco de verdade: mexer no resultado não muda a tabela.
    if (!this.op) {
      return { data: rows.filter((r) => this.matches(r)).slice(this.from, this.to + 1).map((r) => ({ ...r })), error: null };
    }

    this.writes.push({ table: this.table, op: this.op, values: this.values, filters: this.filters });
    if (this.data.failWritesOn === this.table) {
      return { data: null, error: this.data.failWith ?? { message: 'falha simulada' } };
    }
    if (this.data.denyWrites?.includes(this.table)) return { data: [], error: null };

    if (this.op === 'insert' || this.op === 'upsert') {
      const list = (Array.isArray(this.values) ? this.values : [this.values]) as Row[];
      const added = list.map((v, i) => ({ id: `novo-${rows.length + i + 1}`, ...v }));
      rows.push(...added);
      return { data: added, error: null };
    }
    const hit = rows.filter((r) => this.matches(r));
    if (this.op === 'update') {
      for (const row of hit) Object.assign(row, this.values as Row);
      return { data: hit, error: null };
    }
    this.data.tables[this.table] = rows.filter((r) => !this.matches(r));
    return { data: hit, error: null };
  }

  async maybeSingle() {
    const r = this.run();
    return r.error ? r : { data: (r.data as Row[])[0] ?? null, error: null };
  }
  async single() {
    const r = this.run();
    if (r.error) return r;
    const first = (r.data as Row[])[0];
    return first ? { data: first, error: null } : { data: null, error: { message: 'nenhuma linha', code: 'PGRST116' } };
  }
  then<T>(resolve: (value: { data: Row[] | null; error: DbError | null }) => T) {
    const r = this.run();
    // Sem .select(), uma gravação não devolve as linhas (como no Supabase).
    return Promise.resolve(this.op && !this.wantsRows ? { data: null, error: r.error } : r).then(resolve);
  }
}

export function fakeDb(data: FakeDbData) {
  const log: string[] = [];
  const writes: FakeWrite[] = [];
  return {
    log,
    writes,
    from: (table: string) => new Query(data, table, log, writes),
    rpc: async (name: string, args: Row) => {
      log.push(`rpc:${name}`);
      if (data.failOn === name) return { data: null, error: data.failWith ?? { message: 'falha simulada' } };
      const fn = data.rpc?.[name];
      return fn ? { data: fn(args), error: null } : { data: null, error: { message: `sem ${name}` } };
    },
  };
}
