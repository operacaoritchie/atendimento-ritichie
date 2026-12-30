'use client';

import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { BulkBar } from '@/components/contacts/bulk-bar';
import { ContactFilterBar } from '@/components/contacts/contact-filters';
import { MobileTabBar } from '@/components/mobile-tab-bar';
import { CrmNav } from '@/components/pipeline/crm-nav';
import { LeadAvatar } from '@/components/pipeline/lead-avatar';
import { selectClass } from '@/components/pipeline/lead-sections';
import { LeadPanel } from '@/components/pipeline/lead-panel';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  useDateTypes,
  useLeads,
  useLeadSync,
  useMe,
  usePipelines,
  useStages,
  useTags,
  useTagsByLead,
  useTeam,
} from '@/hooks/useCrm';
import {
  contactMatches,
  DEFAULT_CONTACT_SORT,
  EMPTY_CONTACT_FILTERS,
  ownerNameMap,
  paginate,
  scheduledLabel,
  sortContacts,
  type ContactFilters,
  type ContactSort,
  type ContactSortKey,
} from '@/lib/contacts';
import { campaignOptions } from '@/lib/crm-filters';
import { canViewResults, seesAllChannels } from '@/lib/crm-access';
import { formatBRL } from '@/lib/crm-format';
import type { Lead, PipelineStage, Tag } from '@/lib/crm-types';
import { dealCounts, onePerPerson } from '@/lib/person';
import { stageRanks } from '@/lib/pipelines';
import { resolveDateType } from '@/lib/date-types';
import { formatRelativeTime } from '@/lib/format';
import { leadContact, leadName } from '@/lib/instagram-lead';
import { cn } from '@/lib/utils';

const PAGE_SIZE = 50;

const SORT_LABELS: Record<ContactSortKey, string> = {
  name: 'Nome',
  stage: 'Etapa',
  owner: 'Responsável',
  value: 'Valor',
  last_message: 'Última mensagem',
  created: 'Entrada',
};

function StageChip({ stage, pipelineName }: { stage: PipelineStage | undefined; pipelineName?: string }) {
  if (!stage) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-sm">
      <span className="size-2 flex-none rounded-full" style={{ background: stage.color }} />
      {pipelineName && <span className="text-muted-foreground">{pipelineName} ·</span>}
      {stage.name}
    </span>
  );
}

function TagChips({ tags, max }: { tags: Tag[] | undefined; max: number }) {
  if (!tags || tags.length === 0) return null;
  const extra = tags.length - max;
  return (
    <span className="flex flex-wrap items-center gap-1">
      {tags.slice(0, max).map((t) => (
        <span
          key={t.id}
          className="max-w-28 truncate rounded-full border px-2 py-0.5 text-xs leading-4"
          style={{ borderColor: t.color, color: t.color }}
          title={t.name}
        >
          {t.name}
        </span>
      ))}
      {extra > 0 && (
        <span className="text-xs text-muted-foreground" title={tags.slice(max).map((t) => t.name).join(', ')}>
          +{extra}
        </span>
      )}
    </span>
  );
}

function MoreDeals({ n = 1 }: { n?: number }) {
  if (n < 2) return null;
  return <span className="ml-2 whitespace-nowrap text-xs text-muted-foreground">+{n - 1} {n === 2 ? 'negócio' : 'negócios'}</span>;
}

export default function ContactsPage() {
  const stages = useStages();
  const pipelines = usePipelines();
  const leads = useLeads();
  const { data: team = [] } = useTeam();
  const { data: me } = useMe();
  const { data: allTags = [] } = useTags();
  const { data: dateTypes = [] } = useDateTypes();
  const tagsByLead = useTagsByLead();
  const { sync, syncing } = useLeadSync();
  const showMoney = !me || canViewResults(me);

  const [filters, setFilters] = useState<ContactFilters>(EMPTY_CONTACT_FILTERS);
  const [sort, setSort] = useState<ContactSort>(DEFAULT_CONTACT_SORT);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);

  // A hora só entra nos rótulos da data marcada ("hoje 15:00"); reavalia a cada minuto.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);

  const stageList = useMemo(() => stages.data ?? [], [stages.data]);
  const pipelineList = useMemo(() => pipelines.data ?? [], [pipelines.data]);
  // Só mostra o nome do pipeline quando há mais de um; com um só, nada muda na tela.
  const pipelineNameOf = useMemo(() => {
    const names = new Map(pipelineList.map((p) => [p.id, p.name]));
    const byStage = new Map(stageList.map((s) => [s.id, s.pipeline_id]));
    return (stageId: string) => (pipelineList.length > 1 ? names.get(byStage.get(stageId) ?? '') : undefined);
  }, [pipelineList, stageList]);
  const stageById = useMemo(() => new Map(stageList.map((s) => [s.id, s])), [stageList]);
  const approvedTeam = useMemo(() => team.filter((m) => m.approved), [team]);
  const ownerNames = useMemo(() => ownerNameMap(team), [team]);
  const campaigns = useMemo(() => campaignOptions(leads.data ?? []), [leads.data]);

  // Cada linha da tabela é uma pessoa; os filtros valem para os negócios dela.
  const deals = useMemo(() => {
    const ctx = {
      tagsByLead,
      stagePosition: stageRanks(stageList, pipelineList),
      ownerNames,
    };
    const matching = (leads.data ?? []).filter((l) => contactMatches(l, filters, ctx));
    return sortContacts(matching, sort, ctx);
  }, [leads.data, filters, sort, tagsByLead, stageList, pipelineList, ownerNames]);

  const filtered = useMemo(() => onePerPerson(deals), [deals]);
  const dealsByPerson = useMemo(() => dealCounts(leads.data ?? []), [leads.data]);

  const paged = paginate(filtered, page, PAGE_SIZE);
  const openLead = leads.data?.find((l) => l.id === openId) ?? null;

  // Quem sumiu da lista (filtro novo, lead apagado) sai da seleção, para a ação em lote nunca pegar contato escondido.
  // A seleção é de pessoas: etiqueta e responsável vão para os negócios dela que estão no filtro.
  const selectedPeople = useMemo(() => filtered.filter((l) => selected.has(l.person_id)), [filtered, selected]);
  const selectedIds = useMemo(() => deals.filter((l) => selected.has(l.person_id)).map((l) => l.id), [deals, selected]);

  const changeFilters = (next: ContactFilters) => {
    setFilters(next);
    setPage(1);
    setSelected(new Set());
  };
  const changeSort = (next: ContactSort) => {
    setSort(next);
    setPage(1);
  };
  const clickSort = (key: ContactSortKey) =>
    changeSort(
      sort.key === key
        ? { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: key === 'name' || key === 'stage' || key === 'owner' ? 'asc' : 'desc' },
    );

  const pageIds = paged.items.map((l) => l.person_id);
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const toggleOne = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const togglePage = () =>
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of pageIds) {
        if (allPageSelected) next.delete(id);
        else next.add(id);
      }
      return next;
    });

  const ownerOf = (l: Lead) => (l.owner_id ? ownerNames.get(l.owner_id) : undefined);
  const scheduled = (l: Lead) =>
    scheduledLabel(l, l.call_at ? resolveDateType(l, dateTypes) : undefined, now);
  const sortKeys = (Object.keys(SORT_LABELS) as ContactSortKey[]).filter((k) => showMoney || k !== 'value');

  const SortHead = ({ k, className }: { k: ContactSortKey; className?: string }) => (
    <th scope="col" className={cn('px-3 py-2 text-left font-medium', className)} aria-sort={sort.key === k ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" onClick={() => clickSort(k)} className="inline-flex items-center gap-1 hover:text-foreground">
        {SORT_LABELS[k]}
        {sort.key === k && (sort.dir === 'asc' ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
      </button>
    </th>
  );

  const loading = leads.isLoading || stages.isLoading;

  return (
    <div className="flex h-full flex-col bg-[var(--chat-canvas)] text-foreground">
      <CrmNav active="contacts">
        <Button variant="ghost" size="icon" aria-label="Atualizar contatos" disabled={syncing} onClick={() => void sync()}>
          <RefreshCw className={cn('size-4', syncing && 'animate-spin')} />
        </Button>
      </CrmNav>
      <ContactFilterBar
        filters={filters}
        onChange={changeFilters}
        team={team}
        tags={allTags}
        stages={stageList}
        pipelines={pipelineList}
        campaigns={campaigns}
        showChannel={!!me && seesAllChannels(me)}
        shown={filtered.length}
        total={dealsByPerson.size}
      />
      {selectedPeople.length > 0 && (
        <BulkBar
          ids={selectedIds}
          people={selectedPeople.length}
          leads={(leads.data ?? []).filter((l) => selectedPeople.some((p) => p.person_id === l.person_id))}
          canDelete={me?.role === 'admin'}
          totalFiltered={filtered.length}
          onSelectAllFiltered={() => setSelected(new Set(filtered.map((l) => l.person_id)))}
          onClear={() => setSelected(new Set())}
          tags={allTags}
          team={approvedTeam}
        />
      )}

      {/* Celular: ordenar por um seletor, já que não há cabeçalho de coluna. */}
      <div className="flex flex-none items-center gap-2 border-b border-[var(--chat-border)] px-4 py-2 md:hidden">
        <label className="text-xs text-muted-foreground" htmlFor="contact-sort">
          Ordenar por
        </label>
        <select
          id="contact-sort"
          className={cn(selectClass, 'h-8 w-auto flex-1')}
          value={sort.key}
          onChange={(e) => clickSort(e.target.value as ContactSortKey)}
        >
          {sortKeys.map((k) => (
            <option key={k} value={k}>
              {SORT_LABELS[k]}
            </option>
          ))}
        </select>
        <Button
          variant="outline"
          size="icon"
          className="size-8"
          aria-label={sort.dir === 'asc' ? 'Ordem crescente' : 'Ordem decrescente'}
          onClick={() => changeSort({ ...sort, dir: sort.dir === 'asc' ? 'desc' : 'asc' })}
        >
          {sort.dir === 'asc' ? <ArrowUp className="size-4" /> : <ArrowDown className="size-4" />}
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 8 }, (_, i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <p className="px-4 py-16 text-center text-sm text-muted-foreground">
            {(leads.data?.length ?? 0) === 0 ? 'Nenhum contato ainda.' : 'Nenhum contato com esses filtros.'}
          </p>
        ) : (
          <>
            {/* Computador: tabela */}
            <table className="hidden w-full text-sm md:table">
              <thead className="sticky top-0 z-10 border-b border-[var(--chat-border)] bg-[var(--chat-surface)] text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="w-10 px-3 py-2">
                    <input
                      type="checkbox"
                      aria-label="Selecionar todos desta página"
                      checked={allPageSelected}
                      onChange={togglePage}
                      className="size-4 accent-[var(--primary)]"
                    />
                  </th>
                  <SortHead k="name" />
                  <SortHead k="stage" />
                  <SortHead k="owner" />
                  <th scope="col" className="px-3 py-2 text-left font-medium">
                    Etiquetas
                  </th>
                  {showMoney && <SortHead k="value" className="text-right [&>button]:flex-row-reverse" />}
                  <th scope="col" className="px-3 py-2 text-left font-medium">
                    Data marcada
                  </th>
                  <SortHead k="last_message" />
                  <SortHead k="created" />
                </tr>
              </thead>
              <tbody>
                {paged.items.map((lead) => (
                  <tr
                    key={lead.id}
                    onClick={() => setOpenId(lead.id)}
                    className={cn(
                      'cursor-pointer border-b border-[var(--chat-border)] hover:bg-[var(--chat-hover)]',
                      selected.has(lead.person_id) && 'bg-primary/5',
                    )}
                  >
                    <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        aria-label={`Selecionar ${leadName(lead)}`}
                        checked={selected.has(lead.person_id)}
                        onChange={() => toggleOne(lead.person_id)}
                        className="size-4 accent-[var(--primary)]"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenId(lead.id);
                        }}
                        className="flex items-center gap-2.5 text-left outline-none focus-visible:underline"
                      >
                        <LeadAvatar lead={lead} />
                        <span className="min-w-0">
                          <span className="block max-w-56 truncate font-medium">{leadName(lead)}</span>
                          <span className="block text-xs text-muted-foreground">{leadContact(lead)}</span>
                        </span>
                      </button>
                    </td>
                    <td className="px-3 py-2">
                      <StageChip stage={stageById.get(lead.stage_id)} pipelineName={pipelineNameOf(lead.stage_id)} />
                      <MoreDeals n={dealsByPerson.get(lead.person_id)} />
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">{ownerOf(lead) ?? <span className="text-muted-foreground">—</span>}</td>
                    <td className="max-w-64 px-3 py-2">
                      <TagChips tags={tagsByLead.get(lead.id)} max={3} />
                    </td>
                    {showMoney && (
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        {lead.deal_value ? formatBRL(lead.deal_value) : <span className="text-muted-foreground">—</span>}
                      </td>
                    )}
                    <td className="px-3 py-2 whitespace-nowrap">{scheduled(lead) || <span className="text-muted-foreground">—</span>}</td>
                    <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">
                      {lead.last_message_at ? formatRelativeTime(lead.last_message_at, now) : '—'}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">
                      {new Date(lead.created_at).toLocaleDateString('pt-BR')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {/* Celular: um cartão por contato */}
            <ul className="divide-y divide-[var(--chat-border)] md:hidden">
              {paged.items.map((lead) => (
                <li key={lead.id} className={cn('flex items-start gap-3 px-4 py-3', selected.has(lead.person_id) && 'bg-primary/5')}>
                  <input
                    type="checkbox"
                    aria-label={`Selecionar ${leadName(lead)}`}
                    checked={selected.has(lead.person_id)}
                    onChange={() => toggleOne(lead.person_id)}
                    className="mt-2.5 size-5 flex-none accent-[var(--primary)]"
                  />
                  <button type="button" onClick={() => setOpenId(lead.id)} className="flex min-w-0 flex-1 items-start gap-3 text-left">
                    <LeadAvatar lead={lead} className="size-10" />
                    <span className="min-w-0 flex-1 space-y-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="truncate font-medium">{leadName(lead)}</span>
                        {showMoney && lead.deal_value ? (
                          <span className="flex-none text-xs font-medium text-emerald-700 dark:text-emerald-400">{formatBRL(lead.deal_value)}</span>
                        ) : null}
                      </span>
                      <span className="block text-xs text-muted-foreground">{leadContact(lead)}</span>
                      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <StageChip stage={stageById.get(lead.stage_id)} pipelineName={pipelineNameOf(lead.stage_id)} />
                      <MoreDeals n={dealsByPerson.get(lead.person_id)} />
                        {ownerOf(lead) && <span className="text-xs text-muted-foreground">{ownerOf(lead)}</span>}
                      </span>
                      <TagChips tags={tagsByLead.get(lead.id)} max={3} />
                      {(scheduled(lead) || lead.last_message_at) && (
                        <span className="block text-xs text-muted-foreground">
                          {scheduled(lead)}
                          {scheduled(lead) && lead.last_message_at ? ' · ' : ''}
                          {lead.last_message_at ? `msg ${formatRelativeTime(lead.last_message_at, now)}` : ''}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      {filtered.length > PAGE_SIZE && (
        <div className="flex flex-none items-center justify-between gap-2 border-t border-[var(--chat-border)] bg-[var(--chat-surface)] px-4 py-2 text-sm">
          <span className="text-xs text-muted-foreground">
            {(paged.page - 1) * PAGE_SIZE + 1}–{Math.min(paged.page * PAGE_SIZE, filtered.length)} de {filtered.length}
          </span>
          <div className="flex items-center gap-1">
            <Button variant="outline" size="icon" className="size-8" aria-label="Página anterior" disabled={paged.page <= 1} onClick={() => setPage(paged.page - 1)}>
              <ChevronLeft className="size-4" />
            </Button>
            <span className="px-2 text-xs">
              {paged.page} / {paged.pages}
            </span>
            <Button variant="outline" size="icon" className="size-8" aria-label="Próxima página" disabled={paged.page >= paged.pages} onClick={() => setPage(paged.page + 1)}>
              <ChevronRight className="size-4" />
            </Button>
          </div>
        </div>
      )}

      <LeadPanel lead={openLead} stages={stageList} onClose={() => setOpenId(null)} />
      <MobileTabBar />
    </div>
  );
}
