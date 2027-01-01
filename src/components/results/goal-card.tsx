'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Empty, Panel } from '@/components/results/charts';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useGoalProgress, useGoals, useMe, useSaveGoals, useStages, useTeam, type GoalInput } from '@/hooks/useCrm';
import { memberName } from '@/lib/crm-access';
import { formatBRL, parseBRL } from '@/lib/crm-format';
import type { PipelineStage, TeamMember } from '@/lib/crm-types';
import {
  goalName,
  goalStatus,
  goalUnit,
  monthBounds,
  monthLabel,
  openValueFor,
  pendingFor,
  realizedFor,
  type Goal,
  type GoalKind,
  type GoalProgressData,
  type MonthBounds,
} from '@/lib/goals';
import { cn, plural } from '@/lib/utils';

function formatAmount(kind: GoalKind, value: number): string {
  return kind === 'revenue' ? formatBRL(value) || 'R$ 0' : String(Math.round(value));
}

function GoalBar({
  goal,
  data,
  bounds,
  stageName,
}: {
  goal: Goal;
  data: GoalProgressData;
  bounds: MonthBounds;
  stageName: string | null;
}) {
  const open = openValueFor(goal, data);
  const status = goalStatus({
    target: goal.target,
    realized: realizedFor(goal, data),
    daysElapsed: bounds.daysElapsed,
    daysTotal: bounds.daysTotal,
    daysLeft: bounds.daysLeft,
    open,
  });
  const pending = pendingFor(goal, data);
  const name = goalName(goal, stageName);
  const unit = goalUnit(goal, stageName);
  const withUnit = (value: number) => `${formatAmount(goal.kind, value)}${unit ? ` ${unit}` : ''}`;
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium">{name}</span>
        <span className={cn('tabular-nums', status.achieved && 'font-medium text-emerald-600 dark:text-emerald-400')}>
          {status.percent}% da meta
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={`${name}: ${status.percent}% da meta`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={status.barPercent}
        className="h-2 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn('h-full rounded-full', status.achieved ? 'bg-emerald-500' : 'bg-primary')}
          style={{ width: `${status.barPercent}%` }}
        />
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs text-muted-foreground">
        <span className="tabular-nums">
          {formatAmount(goal.kind, status.realized)} de {withUnit(status.target)}
        </span>
        <span className="tabular-nums">
          {status.achieved ? 'Meta batida' : `Faltam ${withUnit(status.remaining)}`}
        </span>
      </div>
      {!status.achieved && (
        <p className="text-xs text-muted-foreground">
          {status.projection !== null &&
            `No ritmo de hoje o mês fecha em ${withUnit(status.projection)}, ${
              status.onTrack ? 'dentro da meta' : 'abaixo da meta'
            }. `}
          {status.projection === null && 'Ainda sem resultado no mês. '}
          {goal.kind === 'revenue' && status.neededPerDay !== null
            ? `Para bater, precisa de ${formatAmount('revenue', status.neededPerDay)} por dia.`
            : `Para bater, faltam ${withUnit(status.remaining)} em ${bounds.daysLeft} ${
                bounds.daysLeft === 1 ? 'dia' : 'dias'
              }.`}
        </p>
      )}
      {pending > 0 && (
        <p className="text-xs font-medium text-amber-600 dark:text-amber-400">
          {plural(pending, 'lead não conta', 'leads não contam')} por estar sem data marcada no card.
        </p>
      )}
      {status.coverage !== null && open !== null && (
        <p className="text-xs text-muted-foreground">
          O que está em negociação ({formatBRL(open)}){' '}
          {status.coverage >= 1 ? 'cobre tudo o que falta' : `cobre ${Math.round(status.coverage * 100)}% do que falta`}.
        </p>
      )}
    </div>
  );
}

const selectClass =
  'h-9 w-full rounded-md border border-input bg-background px-2 text-sm shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50';

interface Row {
  key: string;
  id: string | null;
  name: string;
  /** O nome ainda é a sugestão automática (some se a pessoa escrever o dela). */
  nameTouched: boolean;
  stageId: string;
  kind: GoalKind;
  ownerId: string;
  target: string;
}

const COMPANY = 'company';
const WON_STAGES = 'won';

function suggestedName(stageId: string, kind: GoalKind, stages: PipelineStage[]): string {
  const stage = stages.find((s) => s.id === stageId);
  if (!stage) return kind === 'revenue' ? 'Faturamento' : 'Vendas';
  return kind === 'revenue' ? `Valor em ${stage.name}` : stage.name;
}

function toRow(g: Goal): Row {
  return {
    key: g.id,
    id: g.id,
    name: g.name ?? goalName(g),
    nameTouched: true,
    stageId: g.stage_id ?? WON_STAGES,
    kind: g.kind,
    ownerId: g.owner_id ?? COMPANY,
    target: g.kind === 'revenue' ? String(g.target).replace('.', ',') : String(g.target),
  };
}

let rowCounter = 0;
function newRow(stages: PipelineStage[]): Row {
  rowCounter += 1;
  const first = stages.find((s) => s.kind === 'open') ?? stages[0];
  const stageId = first?.id ?? WON_STAGES;
  return {
    key: `new-${rowCounter}`,
    id: null,
    name: suggestedName(stageId, 'enrollments', stages),
    nameTouched: false,
    stageId,
    kind: 'enrollments',
    ownerId: COMPANY,
    target: '',
  };
}

function GoalDialog({
  open,
  onClose,
  month,
  goals,
  members,
  stages,
}: {
  open: boolean;
  onClose: () => void;
  month: string;
  goals: Goal[];
  members: TeamMember[];
  stages: PipelineStage[];
}) {
  const save = useSaveGoals(month);
  const [rows, setRows] = useState<Row[]>(() => (goals.length > 0 ? goals.map(toRow) : [newRow(stages)]));

  const owners: { id: string; label: string }[] = [
    { id: COMPANY, label: 'Empresa (total)' },
    ...members.map((m) => ({ id: m.user_id, label: memberName(m) })),
  ];

  function patch(key: string, change: Partial<Row>) {
    setRows((list) =>
      list.map((r) => {
        if (r.key !== key) return r;
        const next = { ...r, ...change };
        if (!next.nameTouched && ('stageId' in change || 'kind' in change)) {
          next.name =
            next.stageId === WON_STAGES
              ? next.kind === 'revenue'
                ? 'Faturamento'
                : 'Vendas'
              : suggestedName(next.stageId, next.kind, stages);
        }
        return next;
      }),
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const upsert: GoalInput[] = [];
    const seen = new Set<string>();
    for (const r of rows) {
      const label = r.name.trim() || 'sem nome';
      if (r.target.trim() === '' && r.id === null) continue; // linha nova em branco: ignora
      if (r.name.trim() === '') {
        toast.error('Dê um nome para cada meta.');
        return;
      }
      const parsed = r.kind === 'revenue' ? parseBRL(r.target) : Number(r.target.trim().replace(/\./g, ''));
      if (
        parsed === null ||
        !Number.isFinite(parsed) ||
        parsed <= 0 ||
        (r.kind === 'enrollments' && !Number.isInteger(parsed))
      ) {
        toast.error(`Confira o valor da meta "${label}".`);
        return;
      }
      const scope = `${r.kind}|${r.ownerId}|${r.stageId}`;
      if (seen.has(scope)) {
        toast.error(`Há duas metas iguais (mesma etapa, medida e responsável): "${label}".`);
        return;
      }
      seen.add(scope);
      upsert.push({
        id: r.id,
        kind: r.kind,
        ownerId: r.ownerId === COMPANY ? null : r.ownerId,
        stageId: r.stageId === WON_STAGES ? null : r.stageId,
        name: r.name,
        target: parsed,
      });
    }
    const keptIds = new Set(upsert.map((g) => g.id).filter(Boolean));
    const remove = goals.map((g) => g.id).filter((id) => !keptIds.has(id));
    if (upsert.length === 0 && remove.length === 0) {
      onClose();
      return;
    }
    try {
      await save.mutateAsync({ upsert, remove });
      toast.success('Metas salvas');
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Não foi possível salvar as metas');
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Metas de {monthLabel(month)}</DialogTitle>
            <DialogDescription>
              Cada meta tem um nome, a etapa do funil que conta e um responsável. O lead conta assim que entra na
              etapa, mesmo que depois avance. Para apagar, use o botão Remover.
            </DialogDescription>
          </DialogHeader>
          <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => setRows((list) => [newRow(stages), ...list])}>
            Adicionar meta
          </Button>
          <div className="max-h-[55vh] space-y-3 overflow-y-auto pr-1">
            {rows.map((r) => (
              <fieldset key={r.key} className="space-y-2 rounded-lg border p-3">
                <legend className="sr-only">Meta {r.name || 'nova'}</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="block space-y-1 text-xs text-muted-foreground">
                    Nome
                    <Input
                      autoComplete="off"
                      maxLength={40}
                      placeholder="Agendamentos, Pacientes, Alunos…"
                      value={r.name}
                      onChange={(e) => patch(r.key, { name: e.target.value, nameTouched: true })}
                    />
                  </label>
                  <label className="block space-y-1 text-xs text-muted-foreground">
                    Etapa que conta
                    <select
                      className={selectClass}
                      value={r.stageId}
                      onChange={(e) => patch(r.key, { stageId: e.target.value })}
                    >
                      <option value={WON_STAGES}>Fechamento (etapa de ganho)</option>
                      {stages.map((s) => (
                        <option key={s.id} value={s.id}>
                          Entrou em {s.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block space-y-1 text-xs text-muted-foreground">
                    Medida
                    <select
                      className={selectClass}
                      value={r.kind}
                      onChange={(e) => patch(r.key, { kind: e.target.value as GoalKind })}
                    >
                      <option value="enrollments">Quantidade de leads</option>
                      <option value="revenue">Valor em R$</option>
                    </select>
                  </label>
                  <label className="block space-y-1 text-xs text-muted-foreground">
                    Responsável
                    <select
                      className={selectClass}
                      value={r.ownerId}
                      onChange={(e) => patch(r.key, { ownerId: e.target.value })}
                    >
                      {owners.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="flex items-end justify-between gap-3">
                  <label className="block flex-1 space-y-1 text-xs text-muted-foreground">
                    {r.kind === 'revenue' ? 'Meta (R$)' : 'Meta (quantidade)'}
                    <Input
                      inputMode={r.kind === 'revenue' ? 'decimal' : 'numeric'}
                      autoComplete="off"
                      placeholder={r.kind === 'revenue' ? '30.000' : '5'}
                      value={r.target}
                      onChange={(e) => patch(r.key, { target: e.target.value })}
                    />
                  </label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setRows((list) => list.filter((x) => x.key !== r.key))}
                  >
                    Remover
                  </Button>
                </div>
              </fieldset>
            ))}
            {rows.length === 0 && (
              <p className="text-sm text-muted-foreground">
                Nenhuma meta. Salve para apagar as do mês ou adicione uma nova.
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? 'Salvando…' : 'Salvar metas'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Metas do mês no topo do Dashboard: sempre o mês de calendário, independente do filtro de período. */
export function GoalCard() {
  const me = useMe();
  const team = useTeam();
  const stagesQuery = useStages();
  const bounds = useMemo(() => monthBounds(), []);
  const goals = useGoals(bounds.month);
  const progress = useGoalProgress(bounds);
  const [editing, setEditing] = useState(false);
  const [dialogKey, setDialogKey] = useState(0);

  const admin = me.data?.role === 'admin';
  const stages = useMemo(() => stagesQuery.data ?? [], [stagesQuery.data]);
  const members = (team.data ?? []).filter((m) => m.approved);
  const nameOf = (id: string | null) => {
    if (id === null) return 'Empresa (total)';
    if (id === me.data?.user_id) return 'Sua meta';
    const m = members.find((x) => x.user_id === id);
    return m ? memberName(m) : 'Pessoa';
  };
  const stageName = (id: string | null) => stages.find((s) => s.id === id)?.name ?? null;

  const groups = useMemo(() => {
    const list = goals.data ?? [];
    const owners = [...new Set(list.map((g) => g.owner_id))];
    owners.sort((a, b) => {
      if (a === null) return -1;
      if (b === null) return 1;
      return nameOf(a).localeCompare(nameOf(b), 'pt-BR');
    });
    const label = (g: Goal) => goalName(g, stageName(g.stage_id)).toLocaleLowerCase('pt-BR');
    return owners.map((owner) => ({
      owner,
      goals: list.filter((g) => g.owner_id === owner).sort((a, b) => label(a).localeCompare(label(b), 'pt-BR')),
    }));
    // nameOf e stageName dependem de me, da equipe e das etapas
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goals.data, team.data, me.data, stages]);

  const title = `Metas do mês · ${monthLabel(bounds.month)}`;
  const action = admin ? (
    <Button
      size="sm"
      variant="outline"
      onClick={() => {
        setDialogKey((k) => k + 1);
        setEditing(true);
      }}
    >
      {(goals.data ?? []).length > 0 ? 'Editar metas' : 'Definir metas'}
    </Button>
  ) : null;

  let body: React.ReactNode;
  if (goals.isLoading || progress.isLoading) {
    body = <Skeleton className="h-20 w-full" />;
  } else if (goals.error || progress.error || !progress.data) {
    body = (
      <Empty>
        Não foi possível carregar as metas.{' '}
        <button
          className="underline"
          onClick={() => {
            void goals.refetch();
            void progress.refetch();
          }}
        >
          Tentar de novo
        </button>
      </Empty>
    );
  } else if ((goals.data ?? []).length === 0) {
    body = (
      <Empty>
        {admin
          ? 'Nenhuma meta definida para este mês. Toque em Definir metas para acompanhar agendamentos, vendas, faturamento ou o que você escolher.'
          : 'Nenhuma meta definida para este mês. Peça ao administrador para definir.'}
      </Empty>
    );
  } else {
    const data = progress.data;
    body = (
      <div className="space-y-5">
        {groups.map((group) => (
          <div key={group.owner ?? 'company'} className="space-y-3">
            {(groups.length > 1 || group.owner !== null) && (
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {nameOf(group.owner)}
              </h3>
            )}
            <div className="grid gap-4 md:grid-cols-2">
              {group.goals.map((goal) => (
                <GoalBar key={goal.id} goal={goal} data={data} bounds={bounds} stageName={stageName(goal.stage_id)} />
              ))}
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <>
      <Panel
        title={title}
        subtitle="Cada meta conta o mês de calendário, qualquer que seja o período escolhido abaixo."
        action={action}
      >
        {body}
      </Panel>
      {admin && (
        <GoalDialog
          key={dialogKey}
          open={editing}
          onClose={() => setEditing(false)}
          month={bounds.month}
          goals={goals.data ?? []}
          members={members}
          stages={stages}
        />
      )}
    </>
  );
}
