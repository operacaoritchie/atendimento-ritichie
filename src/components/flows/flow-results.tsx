'use client';

import { useMemo, useState } from 'react';
import { selectClass } from '@/components/pipeline/lead-sections';
import { Skeleton } from '@/components/ui/skeleton';
import { useFlowList, useFlowStats } from '@/hooks/useFlows';
import { BLOCK_COLOR, blockTitle } from '@/lib/flows/blocks';
import { TYPE_LABEL, type FlowNode } from '@/lib/flows/types';
import { cn } from '@/lib/utils';

const PERIODS = [
  { days: 7, label: '7 dias' },
  { days: 30, label: '30 dias' },
  { days: 0, label: 'Desde o começo' },
];
const fmt = (n: number) => n.toLocaleString('pt-BR');

/** Números de um fluxo: o resumo e quantas pessoas passaram em cada bloco. */
export function FlowResults() {
  const list = useFlowList();
  const flows = list.data ?? [];
  const [picked, setPicked] = useState('');
  const [days, setDays] = useState(30);
  const flow = flows.find((f) => f.id === picked) ?? flows[0];
  // Começo do dia, para o período não mudar a cada segundo.
  const since = useMemo(() => {
    if (!days) return null;
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - days + 1);
    return d.toISOString();
  }, [days]);
  const stats = useFlowStats(flow?.id ?? null, since);

  if (list.isLoading) return <Skeleton className="h-64 w-full rounded-xl" />;
  if (list.isError) return <p className="py-10 text-center text-sm">Não foi possível carregar os resultados. Recarregue a página.</p>;
  if (!flow) return <p className="rounded-xl border border-dashed border-[var(--chat-border)] px-6 py-12 text-center text-sm text-muted-foreground">Os números aparecem depois que um fluxo for ao ar.</p>;

  const totals = stats.data?.totals ?? {};
  const people = stats.data?.nodes ?? {};
  const rows = flow.nodes.filter((n: FlowNode) => n.type !== 'trigger').map((n) => ({ n, value: people[n.id] ?? 0 })).sort((a, b) => b.value - a.value);
  const max = Math.max(1, ...rows.map((r) => r.value));
  const tiles = [
    ['Entradas no fluxo', totals.started ?? 0],
    ['Passagens pelo card', totals.lead ?? 0],
    ['Mensagens enviadas', totals.sent ?? 0],
    ['Entregues à equipe', totals.handoff ?? 0],
    ['Não saíram', (totals.failed ?? 0) + (totals.blocked_window ?? 0)],
  ] as const;

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Fluxo" className={cn(selectClass, 'h-10 w-auto max-w-full bg-[var(--chat-surface)]')} value={flow.id} onChange={(e) => setPicked(e.target.value)}>
          {flows.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
        <div role="group" aria-label="Período" className="flex rounded-lg bg-muted p-[3px]">
          {PERIODS.map((p) => (
            <button key={p.days} type="button" aria-pressed={days === p.days} onClick={() => setDays(p.days)} className={cn('h-9 rounded-md px-3 text-sm', days === p.days ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground')}>
              {p.label}
            </button>
          ))}
        </div>
      </div>
      {stats.isError ? (
        <p className="py-10 text-center text-sm">Não foi possível carregar os números deste fluxo.</p>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {tiles.map(([label, value]) => (
              <div key={label} className="rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface)] p-3.5">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="mt-1 text-xl font-semibold tabular-nums">{stats.isLoading ? '…' : fmt(value)}</dd>
              </div>
            ))}
          </dl>
          <div className="rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface)] p-4">
            <h2 className="text-sm font-semibold">Pessoas em cada bloco</h2>
            <ul className="mt-3 space-y-2.5">
              {rows.map(({ n, value }) => (
                <li key={n.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 sm:grid-cols-[220px_1fr_56px]">
                  <span className="min-w-0 truncate text-[13px]">
                    <span className="font-medium">{blockTitle(n)}</span>
                    {n.data.label && <span className="text-muted-foreground"> · {TYPE_LABEL[n.type]}</span>}
                  </span>
                  <span className="order-3 col-span-2 h-2.5 rounded-r bg-muted sm:order-none sm:col-span-1">
                    <span className="block h-full rounded-r" style={{ width: `${(value / max) * 100}%`, background: BLOCK_COLOR.lead }} />
                  </span>
                  <span className="text-right text-[13px] tabular-nums">{fmt(value)}</span>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </section>
  );
}
