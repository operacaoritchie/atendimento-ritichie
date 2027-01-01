'use client';

import { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Rows3, StretchHorizontal } from 'lucide-react';
import { MobileTabBar } from '@/components/mobile-tab-bar';
import { CrmNav } from '@/components/pipeline/crm-nav';
import { FilterBar } from '@/components/pipeline/filter-bar';
import { LeadCard } from '@/components/pipeline/lead-card';
import { LeadPanel } from '@/components/pipeline/lead-panel';
import { PipelineTabs } from '@/components/pipeline/pipeline-tabs';
import { RadarStrip } from '@/components/pipeline/radar-badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useLeads, useLeadSync, useMe, usePipelines, useStages, useTags, useTagsByLead, useTeam } from '@/hooks/useCrm';
import { useSelectedPipeline } from '@/hooks/useSelectedPipeline';
import { useStageMove } from '@/hooks/useStageMove';
import { canMove, canViewResults, memberName } from '@/lib/crm-access';
import { formatBRL } from '@/lib/crm-format';
import { stageMetaSummary } from '@/lib/meta-capi';
import { campaignOptions, EMPTY_FILTERS, leadMatches, type LeadFilters } from '@/lib/crm-filters';
import type { Lead } from '@/lib/crm-types';
import { dealCounts } from '@/lib/person';
import { leadsInPipeline, stagesOfPipeline } from '@/lib/pipelines';
import { radarCounts } from '@/lib/radar';
import { cn } from '@/lib/utils';

export default function PipelinePage() {
  const allStages = useStages();
  const pipelines = usePipelines();
  const leads = useLeads();
  const { pipelineId, select: selectPipeline } = useSelectedPipeline(pipelines.data ?? []);
  // O quadro mostra um pipeline por vez: as etapas dele e só os leads que estão nelas.
  const stageList = useMemo(
    () => stagesOfPipeline(allStages.data ?? [], pipelineId),
    [allStages.data, pipelineId],
  );
  const pipelineLeads = useMemo(
    () => leadsInPipeline(leads.data ?? [], allStages.data ?? [], pipelineId),
    [leads.data, allStages.data, pipelineId],
  );
  const openByPipeline = useMemo(() => {
    const kindOf = new Map((allStages.data ?? []).map((s) => [s.id, s]));
    const map = new Map<string, number>();
    for (const l of leads.data ?? []) {
      const s = kindOf.get(l.stage_id);
      if (s?.kind === 'open') map.set(s.pipeline_id, (map.get(s.pipeline_id) ?? 0) + 1);
    }
    return map;
  }, [leads.data, allStages.data]);
  const dealsByPerson = useMemo(() => dealCounts(leads.data ?? []), [leads.data]);
  const { data: team = [] } = useTeam();
  const { data: me } = useMe();
  const showMoney = !me || canViewResults(me);
  const { sync, syncing } = useLeadSync();
  const { requestMove, dialog: stageDialog } = useStageMove(allStages.data ?? []);
  const { data: allTags = [] } = useTags();
  const tagsByLead = useTagsByLead();
  const [filters, setFilters] = useState<LeadFilters>(EMPTY_FILTERS);
  const [openId, setOpenId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [overStage, setOverStage] = useState<string | null>(null);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    try {
      setCompact(localStorage.getItem('zerncrm.compact') === '1');
    } catch {
      /* sem armazenamento: fica no padrão confortável */
    }
  }, []);
  function toggleCompact() {
    setCompact((c) => {
      try {
        localStorage.setItem('zerncrm.compact', c ? '0' : '1');
      } catch {
        /* só não lembra da escolha */
      }
      return !c;
    });
  }

  // O Radar depende da hora: reavalia a cada minuto sem precisar de mensagem nova.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);
  const openStageIds = useMemo(
    () => new Set(stageList.filter((s) => s.kind === 'open').map((s) => s.id)),
    [stageList],
  );
  const visible = useMemo(() => {
    const ctx = { tagsByLead, openStageIds, now };
    return pipelineLeads.filter((l) => leadMatches(l, filters, ctx));
  }, [pipelineLeads, openStageIds, filters, tagsByLead, now]);
  const radar = useMemo(() => radarCounts(pipelineLeads, openStageIds, now), [pipelineLeads, openStageIds, now]);
  const campaigns = useMemo(() => campaignOptions(pipelineLeads), [pipelineLeads]);
  const byStage = useMemo(() => {
    const map = new Map<string, Lead[]>();
    for (const lead of visible) {
      const list = map.get(lead.stage_id) ?? [];
      list.push(lead);
      map.set(lead.stage_id, list);
    }
    return map;
  }, [visible]);
  const ownerName = (id: string | null) =>
    id ? (() => { const m = team.find((x) => x.user_id === id); return m ? memberName(m) : undefined; })() : undefined;
  const openLead = leads.data?.find((l) => l.id === openId) ?? null;

  function dropOn(stageId: string) {
    const lead = leads.data?.find((l) => l.id === draggingId);
    setDraggingId(null);
    setOverStage(null);
    if (lead && canMove(me)) requestMove(lead, stageId);
  }

  return (
    <div className="flex h-full flex-col bg-[var(--chat-canvas)] text-foreground">
      <CrmNav active="pipeline">
        <Button
          variant="ghost"
          size="icon"
          aria-label={compact ? 'Mostrar cartões completos' : 'Mostrar cartões compactos'}
          aria-pressed={compact}
          title={compact ? 'Cartões completos' : 'Cartões compactos'}
          onClick={toggleCompact}
        >
          {compact ? <Rows3 className="size-4" /> : <StretchHorizontal className="size-4" />}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Atualizar leads"
          disabled={syncing}
          onClick={() => void sync()}
        >
          <RefreshCw className={cn('size-4', syncing && 'animate-spin')} />
        </Button>
      </CrmNav>

      <PipelineTabs
        pipelines={pipelines.data ?? []}
        activeId={pipelineId}
        counts={openByPipeline}
        onSelect={selectPipeline}
      />

      <FilterBar
        filters={filters}
        onChange={setFilters}
        team={team}
        tags={allTags}
        campaigns={campaigns}
        shown={visible.length}
        total={pipelineLeads.length}
      />

      <RadarStrip counts={radar} value={filters.radar} onChange={(radar) => setFilters({ ...filters, radar })} />

      {(leads.error || allStages.error) && (
        <p role="alert" className="border-b border-[var(--chat-border)] p-3 text-sm text-destructive">
          Não foi possível carregar o pipeline:{' '}
          {((leads.error ?? allStages.error) as Error).message}
        </p>
      )}

      <div className="flex min-h-0 flex-1 snap-x snap-mandatory gap-3 overflow-x-auto p-4 md:snap-none">
        {allStages.isLoading || pipelines.isLoading || leads.isLoading
          ? Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-64 w-72 flex-none" />)
          : stageList.map((stage) => {
              const items = byStage.get(stage.id) ?? [];
              const total = showMoney ? items.reduce((sum, l) => sum + (l.deal_value ?? 0), 0) : 0;
              return (
                <section
                  key={stage.id}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setOverStage(stage.id);
                  }}
                  onDragLeave={() => setOverStage((s) => (s === stage.id ? null : s))}
                  onDrop={(e) => {
                    e.preventDefault();
                    dropOn(stage.id);
                  }}
                  className={cn(
                    'flex w-[85vw] max-w-80 flex-none snap-center flex-col md:w-72 md:max-w-none md:snap-align-none xl:w-auto xl:max-w-[26rem] xl:min-w-72 xl:flex-1 rounded-xl border border-[var(--chat-border)] bg-[var(--chat-hover)]/60',
                    overStage === stage.id && 'border-primary bg-accent',
                  )}
                >
                  <header className="flex items-center gap-2 px-3 py-2.5">
                    <span className="size-2.5 rounded-full" style={{ background: stage.color }} />
                    <h2 className="text-sm font-semibold">{stage.name}</h2>
                    <span className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
                      {showMoney && total > 0 && (
                        <span className="font-medium text-emerald-700 dark:text-emerald-400">
                          {formatBRL(total)}
                        </span>
                      )}
                      {items.length}
                    </span>
                  </header>
                  {stageMetaSummary(stage) && (
                    <p className="-mt-1.5 px-3 pb-2 text-xs text-muted-foreground" title="Eventos que esta etapa envia à Meta">
                      Meta · {stageMetaSummary(stage)}
                    </p>
                  )}
                  <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2 pt-0">
                    {items.map((lead) => (
                      <LeadCard
                        key={lead.id}
                        lead={lead}
                        stageKind={stage.kind}
                        needsDate={stage.needs_date}
                        ownerName={ownerName(lead.owner_id)}
                        tags={tagsByLead.get(lead.id)}
                        deals={dealsByPerson.get(lead.person_id)}
                        dragging={draggingId === lead.id}
                        compact={compact}
                        canDrag={canMove(me)}
                        showValue={showMoney}
                        onOpen={() => setOpenId(lead.id)}
                        onDragStart={() => setDraggingId(lead.id)}
                        onDragEnd={() => {
                          setDraggingId(null);
                          setOverStage(null);
                        }}
                      />
                    ))}
                    {items.length === 0 && (
                      <p className="px-1 py-6 text-center text-xs text-muted-foreground">
                        Nenhum lead aqui
                      </p>
                    )}
                  </div>
                </section>
              );
            })}
      </div>

      <LeadPanel lead={openLead} stages={allStages.data ?? []} onClose={() => setOpenId(null)} fromPipeline />
      {stageDialog}
      <MobileTabBar />
    </div>
  );
}
