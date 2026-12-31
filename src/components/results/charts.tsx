import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function Panel({
  title,
  subtitle,
  action,
  children,
  className,
}: {
  title: string;
  subtitle?: string;
  /** Botão no canto direito do cabeçalho. */
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        'rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface)] p-4',
        className,
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p>}
        </div>
        {action}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}

export function StatCard({
  label,
  value,
  hint,
}: {
  label: string;
  /** Um número, ou vários lado a lado, cada um com o que ele mede ao lado. */
  value: string | { value: string; of: string }[];
  hint?: string;
}) {
  return (
    <div className="rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface)] p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      {typeof value === 'string' ? (
        <div className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{value}</div>
      ) : (
        <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1">
          {value.map((v) => (
            <div key={v.of} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
              <span className="text-2xl font-semibold tracking-tight tabular-nums">{v.value}</span>
              <span className="text-xs text-muted-foreground">{v.of}</span>
            </div>
          ))}
        </div>
      )}
      {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return (
    <p className="grid min-h-20 place-items-center rounded-lg bg-muted/40 px-4 py-6 text-center text-sm text-muted-foreground">
      {children}
    </p>
  );
}

export interface BarRow {
  label: string;
  value: number;
  /** Text shown at the end of the row (defaults to the value). */
  display?: string;
  /** Secondary text under the label. */
  sub?: string;
  color?: string;
}

/** Horizontal bars, one row per category, bars scaled to the largest value. */
export function HBars({ rows, max }: { rows: BarRow[]; max?: number }) {
  const top = max ?? Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-2.5">
      {rows.map((r) => (
        <li key={r.label} title={`${r.label}: ${r.display ?? r.value}`}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 truncate">{r.label}</span>
            <span className="flex-none tabular-nums text-muted-foreground">{r.display ?? r.value}</span>
          </div>
          <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-r-[4px] bg-primary"
              style={{
                width: `${Math.max(r.value > 0 ? 2 : 0, (r.value / top) * 100)}%`,
                ...(r.color ? { backgroundColor: r.color } : {}),
              }}
            />
          </div>
          {r.sub && <div className="mt-0.5 text-xs text-muted-foreground">{r.sub}</div>}
        </li>
      ))}
    </ul>
  );
}

export interface Column {
  label: string;
  value: number;
  /** Second measure shown in the tooltip only. */
  note?: string;
}

/** Vertical columns over time. Labels are thinned so they never overlap. */
export function Columns({ data, ariaLabel }: { data: Column[]; ariaLabel: string }) {
  const top = Math.max(1, ...data.map((d) => d.value));
  const every = Math.ceil(data.length / 8);
  return (
    <div role="img" aria-label={ariaLabel} className="overflow-x-auto">
      <div className="flex h-40 min-w-0 items-end gap-1">
        {data.map((d) => (
          <div
            key={d.label}
            tabIndex={0}
            className="group flex h-full min-w-2 flex-1 flex-col justify-end rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            title={`${d.label}: ${d.value}${d.note ? ` (${d.note})` : ''}`}
          >
            <div className="mb-0.5 text-center text-xs tabular-nums text-muted-foreground opacity-0 group-hover:opacity-100 group-focus:opacity-100">
              {d.value}
            </div>
            <div
              className="w-full rounded-t-[4px] bg-primary"
              style={{ height: `${d.value > 0 ? Math.max(3, (d.value / top) * 100) : 0}%` }}
            />
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-1">
        {data.map((d, i) => (
          <div
            key={d.label}
            className="min-w-2 flex-1 truncate text-center text-xs text-muted-foreground"
          >
            {i % every === 0 ? d.label : ''}
          </div>
        ))}
      </div>
    </div>
  );
}
