'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarClock, ChevronDown, ExternalLink, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { buildHistory } from '@/lib/lead-history';
import { buildJourney, type JourneyTone } from '@/lib/lead-journey';
import { dateFieldLabel, resolveDateType } from '@/lib/date-types';
import { useLeadMetaEvents, type LeadMetaEvent } from '@/hooks/useMeta';
import { EVENT_SHORT_LABEL } from '@/lib/meta-capi';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import {
  useAddNote,
  useDateTypes,
  useDeleteNote,
  useLeadEvents,
  useLeadHistory,
  useLeadNotes,
  useMe,
  usePipelines,
  useTeam,
  useUpdateLead,
} from '@/hooks/useCrm';
import {
  daysSince,
  dueState,
  formatBRL,
  formatDateTimePt,
  formatDueLabel,
  fromLocalDate,
  fromLocalInput,
  parseBRL,
  stageAgeLabel,
  staleLevel,
  toLocalDate,
  toLocalInput,
} from '@/lib/crm-format';
import { canViewResults, memberName } from '@/lib/crm-access';
import type { Lead, PipelineStage } from '@/lib/crm-types';
import type { DateType } from '@/lib/date-types';
import { groupStages } from '@/lib/pipelines';
import { cn, plural } from '@/lib/utils';

export const selectClass =
  'h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm text-foreground shadow-xs [&>option]:bg-popover [&>option]:text-popover-foreground [&>optgroup]:bg-popover [&>optgroup]:text-popover-foreground outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30';

const CARD = 'rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface)] p-3.5';

/** Bloco do painel do lead: um cartão com título. Com `collapsible` abre e fecha, e `summary` mostra o resumo fechado. */
export function Section({
  title,
  children,
  collapsible,
  summary,
  defaultOpen,
}: {
  title: string;
  children: React.ReactNode;
  collapsible?: boolean;
  summary?: string;
  defaultOpen?: boolean;
}) {
  if (collapsible) {
    return (
      <details className={cn(CARD, 'group')} open={defaultOpen || undefined}>
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
          <h3 className="text-sm font-semibold tracking-tight">{title}</h3>
          <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
            {summary && <span className="truncate">{summary}</span>}
            <ChevronDown className="size-4 flex-none transition-transform group-open:rotate-180" aria-hidden="true" />
          </span>
        </summary>
        <div className="mt-3 space-y-2">{children}</div>
      </details>
    );
  }
  return (
    <section className={cn(CARD, 'space-y-3')}>
      <h3 className="text-sm font-semibold tracking-tight">{title}</h3>
      {children}
    </section>
  );
}

export const dueClass: Record<'overdue' | 'today' | 'later', string> = {
  overdue: 'text-destructive',
  today: 'text-amber-600 dark:text-amber-400',
  later: 'text-muted-foreground',
};

/** Etapa e responsável, mais há quanto tempo o lead está na etapa. */
export function StageOwnerFields({
  lead,
  stages,
  onMoveStage,
}: {
  lead: Lead;
  stages: PipelineStage[];
  onMoveStage: (lead: Lead, stageId: string) => void;
}) {
  const update = useUpdateLead();
  const { data: team = [] } = useTeam();
  const { data: pipelines = [] } = usePipelines();
  const approvedTeam = team.filter((m) => m.approved);
  const stage = stages.find((s) => s.id === lead.stage_id);
  const groups = groupStages(stages, pipelines);
  const days = daysSince(lead.stage_changed_at);
  const stale = stage?.kind === 'open' ? staleLevel(days) : null;

  return (
    <Section title="Andamento">
      <div className="grid gap-3 sm:grid-cols-2 [.side_&]:grid-cols-1">
        <label className="space-y-1.5 text-sm">
          <span className="text-xs text-muted-foreground">Etapa</span>
          <select
            className={selectClass}
            value={lead.stage_id}
            onChange={(e) => onMoveStage(lead, e.target.value)}
          >
            {groups.length > 1
              ? groups.map(({ pipeline, stages: list }) => (
                  <optgroup key={pipeline.id} label={pipeline.name}>
                    {list.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </optgroup>
                ))
              : stages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
          </select>
        </label>
        <label className="space-y-1.5 text-sm">
          <span className="text-xs text-muted-foreground">Responsável</span>
          <select
            className={selectClass}
            value={lead.owner_id ?? ''}
            onChange={(e) =>
              update.mutate({ id: lead.id, patch: { owner_id: e.target.value || null } })
            }
          >
            <option value="">Sem responsável</option>
            {approvedTeam.map((m) => (
              <option key={m.user_id} value={m.user_id}>
                {memberName(m)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p
        className={cn(
          'text-xs text-muted-foreground',
          stale === 'amber' && 'text-amber-600 dark:text-amber-400',
          stale === 'red' && 'text-destructive',
        )}
      >
        Na etapa “{stage?.name ?? '—'}” {days <= 0 ? 'desde hoje' : `há ${stageAgeLabel(days)}`}
        {stale ? ' · hora de dar um retorno' : ''}
      </p>
      {stage?.kind !== 'open' && lead.closed_reason && (
        <p className="text-xs">
          <span className="text-muted-foreground">Motivo:</span> {lead.closed_reason}
        </p>
      )}
    </Section>
  );
}

function sameInstant(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return new Date(a).getTime() === new Date(b).getTime();
}

/** Valor do negócio, data da call e próxima ação (com prazo). */
export function DealSection({ lead, stage }: { lead: Lead; stage?: PipelineStage }) {
  const update = useUpdateLead();
  const { data: me } = useMe();
  const showValue = !me || canViewResults(me);
  const open = !stage || stage.kind === 'open';

  const [value, setValue] = useState(lead.deal_value !== null ? formatBRL(lead.deal_value) : '');
  const dateTypes = useDateTypes();
  const types = dateTypes.data ?? [];
  const dateType = resolveDateType(lead, types);
  const dateOnly = dateType?.date_only ?? false;
  const toInput = (iso: string | null) => (dateOnly ? toLocalDate(iso) : toLocalInput(iso));
  const [callAt, setCallAt] = useState(toInput(lead.call_at));
  const [action, setAction] = useState(lead.next_action ?? '');
  const [actionAt, setActionAt] = useState(toLocalInput(lead.next_action_at));

  useEffect(() => setValue(lead.deal_value !== null ? formatBRL(lead.deal_value) : ''), [lead.deal_value]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setCallAt(toInput(lead.call_at)), [lead.call_at, dateOnly]);
  useEffect(() => setAction(lead.next_action ?? ''), [lead.next_action]);
  useEffect(() => setActionAt(toLocalInput(lead.next_action_at)), [lead.next_action_at]);

  function commitValue() {
    const parsed = parseBRL(value);
    if (Number.isNaN(parsed)) {
      toast.error('Valor inválido. Use por exemplo 1.500,00');
      setValue(lead.deal_value !== null ? formatBRL(lead.deal_value) : '');
      return;
    }
    if (parsed === lead.deal_value) return;
    if (parsed === null && stage?.kind === 'won') {
      toast.error('Venda precisa de valor: é o que entra no faturamento. Se foi cortesia, digite 0.');
      setValue(lead.deal_value !== null ? formatBRL(lead.deal_value) : '');
      return;
    }
    update.mutate({ id: lead.id, patch: { deal_value: parsed } });
  }

  function commitCall() {
    const iso = dateOnly ? fromLocalDate(callAt) : fromLocalInput(callAt);
    if (sameInstant(iso, lead.call_at)) return;
    // Grava também o tipo, para a escolha (mesmo a padrão) ficar salva junto com a data.
    update.mutate({
      id: lead.id,
      patch: { call_at: iso, ...(dateType && !lead.date_type_id ? { date_type_id: dateType.id } : {}) },
    });
  }

  function pickType(next: DateType) {
    if (next.id === dateType?.id && lead.date_type_id === next.id) return;
    // Trocar para "só o dia" mantém o mesmo dia (ao meio-dia); voltar para "dia e hora" mantém o instante.
    const converted =
      lead.call_at && next.date_only && !dateOnly ? fromLocalDate(toLocalDate(lead.call_at)) : lead.call_at;
    update.mutate({
      id: lead.id,
      patch: { date_type_id: next.id, ...(converted !== lead.call_at ? { call_at: converted } : {}) },
    });
  }

  const actionIso = fromLocalInput(actionAt);
  const actionChanged =
    action.trim() !== (lead.next_action ?? '') || !sameInstant(actionIso, lead.next_action_at);
  const state = dueState(lead.next_action_at);

  return (
    <Section title="Negócio">
      <div className="space-y-3">
        {showValue && (
        <label className="block space-y-1.5 text-sm">
          <span className="text-xs text-muted-foreground">{stage?.kind === 'won' ? 'Valor da venda' : 'Valor'}</span>
          <Input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onBlur={commitValue}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            placeholder="R$ 0,00"
            inputMode="decimal"
          />
        </label>
        )}

        {open && (
          <>
            <div className="space-y-1.5 border-t border-[var(--chat-border)] pt-3 text-sm">
              {types.length > 1 && (
                <>
                  <p className="text-xs text-muted-foreground">Data marcada</p>
                  <div
                    role="group"
                    aria-label="O que é essa data"
                    className="flex flex-wrap gap-0.5 rounded-lg bg-muted p-0.5"
                  >
                    {types.map((t) => {
                      const on = t.id === dateType?.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          aria-pressed={on}
                          disabled={update.isPending}
                          onClick={() => pickType(t)}
                          className={cn(
                            'h-8 min-w-0 flex-1 rounded-md px-2 text-sm outline-none transition-[color,background-color,box-shadow] focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60',
                            on
                              ? 'border border-[var(--chat-border)] bg-background font-medium text-foreground shadow-sm'
                              : 'text-muted-foreground hover:text-foreground',
                          )}
                        >
                          <span className="truncate">{t.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
              <label className="block space-y-1.5">
                <span className="text-xs text-muted-foreground">{dateFieldLabel(dateType)}</span>
                <Input
                  type={dateOnly ? 'date' : 'datetime-local'}
                  value={callAt}
                  onChange={(e) => setCallAt(e.target.value)}
                  onBlur={commitCall}
                />
              </label>
            </div>

            <div className="space-y-1.5 border-t border-[var(--chat-border)] pt-3 text-sm">
              <label className="block space-y-1.5">
                <span className="text-xs text-muted-foreground">Próxima ação</span>
                <Input
                  value={action}
                  onChange={(e) => setAction(e.target.value)}
                  placeholder="Ex.: confirmar presença"
                  maxLength={160}
                />
              </label>
              <label className="block space-y-1.5">
                <span className="text-xs text-muted-foreground">Prazo</span>
                <Input
                  type="datetime-local"
                  value={actionAt}
                  onChange={(e) => setActionAt(e.target.value)}
                />
              </label>
              {lead.next_action && lead.next_action_at && !actionChanged && state && (
                <p className={cn('flex items-center gap-1 text-xs', dueClass[state])}>
                  <CalendarClock className="size-3.5" />
                  {state === 'overdue' ? 'Atrasada · ' : ''}
                  {formatDueLabel(lead.next_action_at)}
                </p>
              )}
              <div className="flex gap-2 pt-0.5">
                <Button
                  size="sm"
                  disabled={!actionChanged || !action.trim() || update.isPending}
                  onClick={() =>
                    update.mutate({
                      id: lead.id,
                      patch: { next_action: action.trim(), next_action_at: actionIso },
                    })
                  }
                >
                  Salvar ação
                </Button>
                {lead.next_action && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={update.isPending}
                    onClick={() =>
                      update.mutate({
                        id: lead.id,
                        patch: { next_action: null, next_action_at: null },
                      })
                    }
                  >
                    Concluir
                  </Button>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </Section>
  );
}

export function FormAnswersSection({ lead }: { lead: Lead }) {
  const answers = Object.entries(lead.form_answers ?? {});
  if (answers.length === 0) return null;
  return (
    <Section title="Respostas">
      <dl className="space-y-2 rounded-lg border border-[var(--chat-border)] p-3 text-sm">
        {answers.map(([q, a]) => (
          <div key={q}>
            <dt className="text-xs text-muted-foreground">{q}</dt>
            <dd>{a}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

export function OriginSection({ lead }: { lead: Lead }) {
  const src = lead.source;
  if (!(src.campaignName || src.adName || src.sourceUrl || src.formName || src.flowName)) return null;
  return (
    <Section
      title="Origem"
      collapsible
      summary={src.flowName || src.formName || src.campaignName || undefined}
    >
      <ul className="space-y-1 text-sm">
        {src.flowName && <li>Fluxo: {src.flowName}</li>}
        {src.flowName && src.flowAt && <li>Passou pelo fluxo em {formatDateTimePt(src.flowAt)}</li>}
        {src.formName && <li>Formulário: {src.formName}</li>}
        {src.campaignName && <li>Campanha: {src.campaignName}</li>}
        {src.adSetName && <li>Conjunto: {src.adSetName}</li>}
        {src.adName && <li>Anúncio: {src.adName}</li>}
        {src.sourceUrl && (
          <li>
            <a
              href={src.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-primary hover:underline"
            >
              Ver publicação <ExternalLink className="size-3" />
            </a>
          </li>
        )}
      </ul>
    </Section>
  );
}

const META_STATUS: Record<LeadMetaEvent['status'], { label: string; tone: string }> = {
  sent: { label: 'Enviado', tone: 'text-emerald-600 dark:text-emerald-400' },
  pending: { label: 'Na fila', tone: 'text-muted-foreground' },
  failed: { label: 'Erro', tone: 'text-red-600 dark:text-red-400' },
  expired: { label: 'Vencido', tone: 'text-amber-600 dark:text-amber-400' },
  skipped: { label: 'Ignorado', tone: 'text-muted-foreground' },
};

/** O que o CRM já mandou à Meta para este lead, por caminho (formulário ou WhatsApp). Some se não há nada. */
export function MetaSection({ lead }: { lead: Lead }) {
  const { data } = useLeadMetaEvents(lead.id);
  if (!data || data.length === 0) return null;
  return (
    <Section title="Enviado à Meta" collapsible summary={plural(data.length, 'evento', 'eventos')}>
      <ul className="space-y-1 text-xs">
        {data.map((e) => (
          <li key={e.id} className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate">
              {EVENT_SHORT_LABEL[e.event_name]} · {e.channel === 'whatsapp' ? 'WhatsApp' : 'Formulário'}
              {e.is_test ? ' (teste)' : ''}
            </span>
            <span className={cn('flex-none font-medium', META_STATUS[e.status].tone)} title={e.error ?? undefined}>
              {META_STATUS[e.status].label}
              {e.status === 'sent' && e.sent_at ? ` · ${formatDateTimePt(e.sent_at)}` : ''}
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function NotesSection({ lead }: { lead: Lead }) {
  const { data: team = [] } = useTeam();
  const { data: me } = useMe();
  const notes = useLeadNotes(lead.id);
  const addNote = useAddNote(lead.id);
  const deleteNote = useDeleteNote(lead.id);
  const [draft, setDraft] = useState('');
  const memberEmail = (id: string | null) => {
    const m = team.find((x) => x.user_id === id);
    return m ? memberName(m) : 'Alguém da equipe';
  };

  return (
    <Section
      title="Notas"
      collapsible
      defaultOpen={(notes.data?.length ?? 0) > 0}
      summary={notes.data ? (notes.data.length > 0 ? plural(notes.data.length, 'nota', 'notas') : 'Nenhuma') : undefined}
    >
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!draft.trim()) return;
          addNote.mutate(draft, { onSuccess: () => setDraft('') });
        }}
      >
        <Textarea
          aria-label="Nota"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Escreva uma nota sobre este lead…"
          rows={3}
        />
        <Button type="submit" size="sm" disabled={!draft.trim() || addNote.isPending}>
          Salvar nota
        </Button>
      </form>
      {notes.isLoading ? (
        <Skeleton className="h-12 w-full" />
      ) : (
        <ul className="space-y-2">
          {(notes.data ?? []).map((n) => (
            <li key={n.id} className="rounded-lg bg-[var(--chat-bubble-incoming)] p-3 text-sm">
              <p className="whitespace-pre-wrap">{n.body}</p>
              <div className="mt-1.5 flex items-center justify-between text-xs text-muted-foreground">
                <span>
                  {memberEmail(n.author_id)} · {formatDateTimePt(n.created_at)}
                </span>
                {(n.author_id === me?.user_id || me?.role === 'admin') && (
                  <button
                    type="button"
                    aria-label="Apagar nota"
                    className="hover:text-destructive"
                    onClick={() => deleteNote.mutate(n.id)}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                )}
              </div>
            </li>
          ))}
          {notes.data?.length === 0 && (
            <li className="text-sm text-muted-foreground">Nenhuma nota ainda.</li>
          )}
        </ul>
      )}
    </Section>
  );
}

/** O nome de quem fez, como o card mostra. */
export function useWho(): (userId: string | null) => string {
  const { data: team = [] } = useTeam();
  return useCallback(
    (id) => {
      const m = team.find((x) => x.user_id === id);
      return m ? memberName(m) : 'Equipe';
    },
    [team],
  );
}

/** A história do lead. `full` (só no Pipeline): com tudo o que aconteceu nas conversas, do mais novo ao mais antigo. */
export function HistorySection({ lead, stages, full = false }: { lead: Lead; stages: PipelineStage[]; full?: boolean }) {
  const who = useWho();
  const events = useLeadEvents(lead.id);
  const history = useLeadHistory(lead.id, full);
  const dateTypes = useDateTypes();
  const items = useMemo(() => {
    const dateType = resolveDateType(lead, dateTypes.data ?? []);
    if (full && history.data) return buildHistory(lead, events.data ?? [], history.data, stages, who, new Date(), dateType).reverse();
    return buildJourney(lead, events.data ?? [], stages, who, new Date(), dateType);
  }, [lead, events.data, history.data, full, stages, who, dateTypes.data]);
  const dot: Record<JourneyTone, string> = {
    neutral: 'bg-muted-foreground/50',
    good: 'bg-green-500',
    bad: 'bg-red-500',
    warn: 'bg-amber-500',
  };

  return (
    <Section
      title={full ? 'Histórico completo' : 'Jornada do lead'}
      collapsible
      summary={full ? `Ver tudo · ${plural(items.length, 'ação', 'ações')}` : plural(items.length, 'evento', 'eventos')}
    >
      {full && history.isError && (
        <p className="text-xs text-muted-foreground">Não foi possível ler as conversas agora. Abaixo, só as mudanças do card.</p>
      )}
      <ol className="relative space-y-3 border-l border-[var(--chat-border)] pl-4 text-sm">
        {items.map((it) => (
          <li key={it.id} className="relative">
            <span className={cn('absolute -left-[21px] top-1.5 size-2.5 rounded-full', dot[it.tone])} />
            <div className="font-medium leading-snug">{it.title}</div>
            {it.detail && <div className="text-xs text-muted-foreground">{it.detail}</div>}
            <div className="text-xs text-muted-foreground">{it.id === 'now' ? 'agora' : formatDateTimePt(it.at)}</div>
          </li>
        ))}
      </ol>
    </Section>
  );
}
