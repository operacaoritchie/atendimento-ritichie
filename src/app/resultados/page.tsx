'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { MobileTabBar } from '@/components/mobile-tab-bar';
import { CrmNav } from '@/components/pipeline/crm-nav';
import { selectClass } from '@/components/pipeline/lead-sections';
import { LeadAvatar } from '@/components/pipeline/lead-avatar';
import { Empty, HBars, Columns, Panel, StatCard } from '@/components/results/charts';
import { GoalCard } from '@/components/results/goal-card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { UsagePanel } from '@/components/usage/usage-panel';
import { useGoals, useLeads, useLeadSync, useMe, useMetrics, usePipelines, useStages, useTeam } from '@/hooks/useCrm';
import { useSelectedPipeline } from '@/hooks/useSelectedPipeline';
import { canViewResults, memberName } from '@/lib/crm-access';
import { conversionView, saleName } from '@/lib/conversion';
import { dueState, formatBRL, formatDueLabel } from '@/lib/crm-format';
import {
  bucketLabel,
  formatDuration,
  pctLabel,
  PERIODS,
  periodRange,
  type FunnelStage,
  type MetricsData,
  type PeriodKey,
} from '@/lib/crm-metrics';
import type { Lead } from '@/lib/crm-types';
import { monthBounds, type Goal } from '@/lib/goals';
import { hasConversation } from '@/lib/person';
import { cn, plural } from '@/lib/utils';

function convLink(lead: Lead) {
  if (!hasConversation(lead.conversation_id)) return '/pipeline';
  return `/?conversation=${encodeURIComponent(`${lead.account_id}:${lead.conversation_id}`)}`;
}

/** O que o número da etapa conta, quem ficou de fora e quantos estão nela agora (o que o Pipeline mostra). */
function stageHint(s: FunnelStage): string {
  return [
    s.needs_date ? 'com data marcada, no período' : 'entraram no período',
    ...(s.entered_pending > 0 ? [`${s.entered_pending} sem data, não contam`] : []),
    `${s.open_now} na etapa agora`,
  ].join(' · ');
}

function Overview({
  m,
  bucket,
  goals,
}: {
  m: MetricsData;
  bucket: 'day' | 'week' | 'month';
  goals: Pick<Goal, 'stage_id'>[];
}) {
  const k = m.kpis;
  const r = m.response;
  const sale = saleName(m.funnel);
  const view = conversionView(m.funnel, goals);
  const rates = [
    ...view.stages.map((s) => ({ value: pctLabel(s.reached, k.leads), of: s.name })),
    ...(view.sale ? [{ value: pctLabel(k.cohort_won, k.leads), of: sale }] : []),
  ];
  const last = view.stages.at(-1);
  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Leads novos" value={String(k.leads)} hint={`${k.open_now} em andamento agora`} />
        {view.stages.map((s) => (
          <StatCard key={s.id} label={s.name} value={String(s.entered)} hint={stageHint(s)} />
        ))}
        <StatCard
          label="Faturamento"
          value={formatBRL(k.won_value)}
          hint={`${k.won} em ${sale}${k.won_without_value ? ` · ${k.won_without_value} sem valor` : ''}`}
        />
        <StatCard
          label="Em negociação"
          value={formatBRL(k.open_value ?? 0)}
          hint={[
            `${plural(k.open_with_value ?? 0, 'lead', 'leads')} com valor agora`,
            ...view.stages
              .filter((s) => s.open_without_value > 0)
              .map((s) => `${s.open_without_value} de ${s.open_now} em ${s.name} sem valor`),
          ].join(' · ')}
        />
        <StatCard
          label="Ticket médio"
          value={k.avg_ticket === null ? '—' : formatBRL(k.avg_ticket)}
          hint={
            k.avg_days_to_close === null
              ? undefined
              : `${k.avg_days_to_close.toFixed(1).replace('.', ',')} dias até fechar`
          }
        />
        <StatCard
          label="Conversão"
          value={rates}
          hint={
            last && last.reached > 0 && view.sale
              ? `${last.won} de ${last.reached} de ${last.name} compraram`
              : `${last ? last.reached : k.cohort_won} de ${k.leads} leads do período`
          }
        />
        <StatCard
          label="1ª resposta (mediana)"
          value={formatDuration(r.median_secs)}
          hint={r.answered ? 'conta também a resposta automática' : 'ainda sem leads medidos'}
        />
        <StatCard
          label="Engajamento"
          value={pctLabel(r.engaged, r.answered)}
          hint="voltaram a escrever após a resposta"
        />
      </div>

      <Panel
        title="Leads por período"
        subtitle={`Leads criados por ${bucket === 'day' ? 'dia' : bucket === 'week' ? 'semana' : 'mês'}. Passe o mouse para ver as vendas.`}
      >
        {m.by_bucket.length === 0 ? (
          <Empty>Sem dados no período.</Empty>
        ) : (
          <Columns
            ariaLabel="Leads por período"
            data={m.by_bucket.map((b) => ({
              label: bucketLabel(b.day, bucket),
              value: b.leads,
              note: plural(b.won, 'venda', 'vendas'),
            }))}
          />
        )}
      </Panel>
    </>
  );
}

function FunnelPanel({ m }: { m: MetricsData }) {
  const top = m.kpis.leads;
  return (
    <Panel title="Funil" subtitle="Dos leads criados no período, quantos passaram por cada etapa. Quem pulou uma etapa não conta nela.">
      {top === 0 ? (
        <Empty>Sem leads no período.</Empty>
      ) : (
        <HBars
          max={top}
          rows={m.funnel.map((s) => ({
            label: s.name,
            value: s.reached,
            color: s.color,
            display: `${s.reached} · ${pctLabel(s.reached, top)}`,
            sub: s.pending > 0 ? `${s.pending} sem data marcada, não contam` : undefined,
          }))}
        />
      )}
    </Panel>
  );
}

function StageTimePanel({ m }: { m: MetricsData }) {
  const rows = m.stage_time.filter((s) => s.n > 0 && s.avg_secs !== null);
  const top = Math.max(1, ...rows.map((s) => s.avg_secs ?? 0));
  return (
    <Panel
      title="Tempo em cada etapa"
      subtitle="Média por etapa em andamento. A etapa atual conta até agora."
    >
      {rows.length === 0 ? (
        <Empty>Sem movimentações no período.</Empty>
      ) : (
        <HBars
          max={top}
          rows={rows.map((s) => ({
            label: s.name,
            value: s.avg_secs ?? 0,
            color: s.color,
            display: formatDuration(s.avg_secs),
            sub: `mediana ${formatDuration(s.median_secs)} · ${s.n} passagem(ns)`,
          }))}
        />
      )}
    </Panel>
  );
}

function ResponsePanel({ m }: { m: MetricsData }) {
  const r = m.response;
  const rows = [
    { label: 'Até 5 min', value: r.within_5m },
    { label: 'Até 1 hora', value: r.within_1h },
    { label: 'Até 24 horas', value: r.within_24h },
    { label: 'Mais de 24 horas', value: r.over_24h },
    { label: 'Sem resposta', value: r.unanswered },
  ];
  return (
    <Panel
      title="Tempo da 1ª resposta"
      subtitle={`Da 1ª mensagem do lead até a nossa primeira resposta, automática ou da equipe. ${r.measured} de ${r.leads} leads já medidos.`}
    >
      {r.with_inbound === 0 ? (
        <Empty>
          {r.measured < r.leads
            ? 'Lendo as conversas aos poucos. Volte em alguns minutos.'
            : 'Nenhum lead com mensagem no período.'}
        </Empty>
      ) : (
        <HBars
          max={r.with_inbound}
          rows={rows.map((x) => ({
            ...x,
            display: `${x.value} · ${pctLabel(x.value, r.with_inbound)}`,
            color: x.label === 'Sem resposta' ? 'var(--muted-foreground)' : undefined,
          }))}
        />
      )}
    </Panel>
  );
}

function LossPanel({ m }: { m: MetricsData }) {
  const sale = saleName(m.funnel);
  return (
    <Panel title="Perdas e vitórias" subtitle={`Motivos registrados ao mover o lead para Perdido ou ${sale}.`}>
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <h3 className="mb-2 text-xs font-medium text-muted-foreground">Motivo da perda</h3>
          {m.loss_reasons.length === 0 ? (
            <Empty>Nenhuma perda no período.</Empty>
          ) : (
            <HBars rows={m.loss_reasons.map((x) => ({ label: x.reason, value: x.n }))} />
          )}
        </div>
        <div>
          <h3 className="mb-2 text-xs font-medium text-muted-foreground">Etapa de onde saiu</h3>
          {m.loss_stages.length === 0 ? (
            <Empty>Sem dados.</Empty>
          ) : (
            <HBars rows={m.loss_stages.map((x) => ({ label: x.stage, value: x.n }))} />
          )}
        </div>
        <div className="sm:col-span-2">
          <h3 className="mb-2 text-xs font-medium text-muted-foreground">Motivo da venda</h3>
          {m.win_reasons.length === 0 ? (
            <Empty>Nenhuma venda no período.</Empty>
          ) : (
            <HBars rows={m.win_reasons.map((x) => ({ label: x.reason, value: x.n }))} />
          )}
        </div>
      </div>
    </Panel>
  );
}

function Table({
  head,
  rows,
}: {
  head: string[];
  rows: (string | number)[][];
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-[var(--chat-border)] text-left text-xs text-muted-foreground">
            {head.map((h, i) => (
              <th key={h} className={cn('py-1.5 pr-3 font-medium', i > 0 && 'text-right')}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={String(row[0])} className="border-b border-[var(--chat-border)] last:border-0">
              {row.map((cell, i) => (
                <td
                  key={i}
                  className={cn('py-1.5 pr-3', i === 0 ? 'max-w-64 truncate' : 'text-right tabular-nums')}
                  title={i === 0 ? String(cell) : undefined}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SourcePanels({ m }: { m: MetricsData }) {
  return (
    <>
      <Panel title="Campanhas" subtitle="Leads criados no período, por campanha de origem.">
        {m.by_source.length === 0 ? (
          <Empty>Sem leads no período.</Empty>
        ) : (
          <Table
            head={['Campanha', 'Leads', 'Vendas', 'Conversão em venda', 'Valor']}
            rows={m.by_source.map((s) => [
              s.campaign,
              s.leads,
              s.won,
              pctLabel(s.won, s.leads),
              formatBRL(s.won_value),
            ])}
          />
        )}
      </Panel>
      <Panel title="Por responsável" subtitle="Leads criados no período, por pessoa da equipe.">
        {m.by_owner.length === 0 ? (
          <Empty>Sem leads no período.</Empty>
        ) : (
          <Table
            head={['Responsável', 'Leads', 'Vendas', 'Perdidos', 'Valor']}
            rows={m.by_owner.map((o) => [o.owner, o.leads, o.won, o.lost, formatBRL(o.won_value)])}
          />
        )}
      </Panel>
    </>
  );
}

function LiveLists() {
  const leads = useLeads();
  const stages = useStages();
  const { data: team = [] } = useTeam();
  const lists = useMemo(() => {
    const open = new Set((stages.data ?? []).filter((s) => s.kind === 'open').map((s) => s.id));
    const live = (leads.data ?? []).filter((l) => open.has(l.stage_id));
    const waiting = live
      .filter((l) => (l.last_direction === 'incoming' || l.team_called_at) && l.last_message_at)
      .sort((a, b) => (a.last_message_at ?? '').localeCompare(b.last_message_at ?? ''));
    const actions = live
      .filter((l) => l.next_action_at && dueState(l.next_action_at) !== 'later')
      .sort((a, b) => (a.next_action_at ?? '').localeCompare(b.next_action_at ?? ''));
    return { waiting, actions };
  }, [leads.data, stages.data]);
  const ownerName = (l: Lead) => {
    const t = team.find((x) => x.user_id === l.owner_id);
    return t ? memberName(t) : undefined;
  };

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Panel title="Aguardando resposta" subtitle="A última mensagem é do lead. Os mais antigos primeiro.">
        {lists.waiting.length === 0 ? (
          <Empty>Ninguém esperando.</Empty>
        ) : (
          <ul className="divide-y divide-[var(--chat-border)]">
            {lists.waiting.slice(0, 8).map((l) => (
              <li key={l.id}>
                <Link href={convLink(l)} className="flex items-center justify-between gap-3 py-2 text-sm hover:text-primary">
                  <span className="flex min-w-0 items-center gap-2">
                    <LeadAvatar lead={l} className="size-6" />
                    <span className="min-w-0 truncate">{l.name ?? l.phone ?? 'Sem nome'}</span>
                  </span>
                  <span className="flex-none text-xs text-red-600 dark:text-red-400">
                    há {formatDuration((Date.now() - new Date(l.last_message_at!).getTime()) / 1000)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {lists.waiting.length > 8 && (
          <p className="mt-2 text-xs text-muted-foreground">+ {lists.waiting.length - 8} aguardando</p>
        )}
      </Panel>
      <Panel title="Próximas ações" subtitle="Atrasadas e de hoje.">
        {lists.actions.length === 0 ? (
          <Empty>Nada atrasado nem para hoje.</Empty>
        ) : (
          <ul className="divide-y divide-[var(--chat-border)]">
            {lists.actions.slice(0, 8).map((l) => (
              <li key={l.id}>
                <Link href={convLink(l)} className="flex items-center justify-between gap-3 py-2 text-sm hover:text-primary">
                  <span className="min-w-0 truncate">
                    {l.next_action ?? 'Ação'} · {l.name ?? l.phone ?? 'Sem nome'}
                    {ownerName(l) ? ` · ${ownerName(l)}` : ''}
                  </span>
                  <span
                    className={cn(
                      'flex-none text-xs',
                      dueState(l.next_action_at) === 'overdue'
                        ? 'text-red-600 dark:text-red-400'
                        : 'text-amber-600 dark:text-amber-400',
                    )}
                  >
                    {formatDueLabel(l.next_action_at)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}

export default function ResultsPage() {
  const { data: me, isLoading: meLoading } = useMe();
  const [period, setPeriod] = useState<PeriodKey>('30d');
  const range = useMemo(() => periodRange(period), [period]);
  const pipelines = usePipelines();
  const pipelineList = pipelines.data ?? [];
  const { pipelineId, select: selectPipeline } = useSelectedPipeline(pipelineList);
  const metrics = useMetrics(range, pipelineList.length > 1 ? pipelineId : null);
  // A conversão segue as metas do mês atual.
  const goals = useGoals(monthBounds().month);
  const { sync, syncing } = useLeadSync();

  if (!meLoading && me && !canViewResults(me)) redirect('/pipeline');

  return (
    <div className="flex h-full flex-col bg-[var(--chat-canvas)]">
      <CrmNav active="results">
        <Button variant="ghost" size="sm" onClick={() => void sync()} disabled={syncing}>
          {syncing ? 'Atualizando…' : 'Atualizar'}
        </Button>
      </CrmNav>
      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-6xl space-y-4 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight">Dashboard</h1>
              {pipelineList.length > 1 && (
                <select
                  aria-label="Pipeline"
                  title="Funil, tempo por etapa e números deste pipeline"
                  className={`${selectClass} h-8 w-auto`}
                  value={pipelineId ?? ''}
                  onChange={(e) => selectPipeline(e.target.value)}
                >
                  {pipelineList.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div className="flex flex-wrap gap-1" role="group" aria-label="Período">
              {PERIODS.map((p) => (
                <Button
                  key={p.key}
                  size="sm"
                  variant={period === p.key ? 'default' : 'outline'}
                  onClick={() => setPeriod(p.key)}
                >
                  {p.label}
                </Button>
              ))}
            </div>
          </div>

          <GoalCard />

          {metrics.isLoading || goals.isLoading ? (
            <div className="space-y-3">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-52 w-full" />
            </div>
          ) : metrics.error || !metrics.data ? (
            <Empty>
              Não foi possível carregar os resultados.{' '}
              <button className="underline" onClick={() => void metrics.refetch()}>
                Tentar de novo
              </button>
            </Empty>
          ) : (
            <>
              <Overview m={metrics.data} bucket={range.bucket} goals={goals.data ?? []} />
              <div className="grid gap-4 lg:grid-cols-2">
                <FunnelPanel m={metrics.data} />
                <StageTimePanel m={metrics.data} />
                <ResponsePanel m={metrics.data} />
                <LossPanel m={metrics.data} />
              </div>
              <SourcePanels m={metrics.data} />
            </>
          )}
          <LiveLists />
          <UsagePanel />
        </div>
      </main>
      <MobileTabBar />
    </div>
  );
}
