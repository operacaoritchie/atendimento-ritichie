'use client';

import { plural } from '@/lib/utils';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { AutomationsPanel } from '@/components/funnel/automations-panel';
import { DateTypesPanel } from '@/components/funnel/date-types-panel';
import { PipelinesPanel } from '@/components/funnel/pipelines-panel';
import { MobileTabBar } from '@/components/mobile-tab-bar';
import { CrmNav } from '@/components/pipeline/crm-nav';
import { selectClass } from '@/components/pipeline/lead-sections';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  useLeads,
  useMe,
  usePipelines,
  useStageAdmin,
  useStages,
  useTagActions,
  useTagCounts,
  useTags,
} from '@/hooks/useCrm';
import { useSelectedPipeline } from '@/hooks/useSelectedPipeline';
import type { PipelineStage, StageKind, Tag } from '@/lib/crm-types';
import { stagesOfPipeline } from '@/lib/pipelines';

const KIND_LABEL: Record<StageKind, string> = {
  open: 'Em andamento',
  won: 'Ganho (matrícula)',
  lost: 'Perdido',
};

const NEW_COLORS = ['#06b6d4', '#ec4899', '#14b8a6', '#eab308', '#6366f1', '#f97316'];

function StageRow({
  stage,
  index,
  total,
  leadCount,
  onMove,
}: {
  stage: PipelineStage;
  index: number;
  total: number;
  leadCount: number;
  onMove: (delta: -1 | 1) => void;
}) {
  const { update, remove } = useStageAdmin();
  const { ask: askConfirm, dialog: confirmDialog } = useConfirm();
  const [name, setName] = useState(stage.name);
  useEffect(() => setName(stage.name), [stage.name]);
  const locked = stage.slug === 'novo-lead';

  const saveName = () => {
    const next = name.trim();
    if (!next) return setName(stage.name);
    if (next !== stage.name) update.mutate({ id: stage.id, patch: { name: next } });
  };

  return (
    <li className="flex flex-wrap items-center gap-2 px-3 py-2.5">
      <input
        type="color"
        aria-label={`Cor da etapa ${stage.name}`}
        defaultValue={stage.color}
        key={stage.color}
        onBlur={(e) => e.target.value !== stage.color && update.mutate({ id: stage.id, patch: { color: e.target.value } })}
        className="size-8 flex-none cursor-pointer rounded border border-[var(--chat-border)] bg-transparent p-0.5"
      />
      <Input
        aria-label="Nome da etapa"
        value={name}
        maxLength={40}
        onChange={(e) => setName(e.target.value)}
        onBlur={saveName}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        className="h-8 min-w-40 flex-1"
      />
      <select
        aria-label="Tipo da etapa"
        value={stage.kind}
        disabled={locked}
        onChange={(e) => update.mutate({ id: stage.id, patch: { kind: e.target.value as StageKind } })}
        className={`${selectClass} h-8 w-auto`}
      >
        {(Object.keys(KIND_LABEL) as StageKind[]).map((k) => (
          <option key={k} value={k}>
            {KIND_LABEL[k]}
          </option>
        ))}
      </select>
      <span className="w-20 flex-none text-right text-xs tabular-nums text-muted-foreground">
        {plural(leadCount, 'lead', 'leads')}
      </span>
      <Button variant="ghost" size="icon" aria-label="Subir" disabled={index === 0} onClick={() => onMove(-1)}>
        <ArrowUp className="size-4" />
      </Button>
      <Button variant="ghost" size="icon" aria-label="Descer" disabled={index === total - 1} onClick={() => onMove(1)}>
        <ArrowDown className="size-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Excluir ${stage.name}`}
        title={locked ? 'Esta etapa recebe os leads novos' : leadCount > 0 ? 'Mova os leads antes de excluir' : 'Excluir etapa'}
        disabled={locked || leadCount > 0 || remove.isPending}
        onClick={async () => {
          const ok = await askConfirm({
            title: `Excluir a etapa “${stage.name}”?`,
            confirmLabel: 'Excluir',
            destructive: true,
          });
          if (ok) remove.mutate(stage.id);
        }}
      >
        <Trash2 className="size-4" />
      </Button>
      {stage.kind === 'open' && (
        <label className="flex w-full items-center gap-2 pl-10 text-sm text-muted-foreground">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={stage.needs_date ?? false}
            disabled={update.isPending}
            onChange={(e) => update.mutate({ id: stage.id, patch: { needs_date: e.target.checked } })}
          />
          Só conta na meta com data marcada
        </label>
      )}
      {confirmDialog}
    </li>
  );
}

function TagRow({ tag, count }: { tag: Tag; count: number }) {
  const { update, remove } = useTagActions();
  const { ask: askConfirm, dialog: confirmDialog } = useConfirm();
  const [name, setName] = useState(tag.name);
  useEffect(() => setName(tag.name), [tag.name]);

  const saveName = () => {
    const next = name.trim();
    if (!next) return setName(tag.name);
    if (next !== tag.name) update.mutate({ id: tag.id, patch: { name: next } });
  };

  return (
    <li className="flex flex-wrap items-center gap-2 px-3 py-2.5">
      <input
        type="color"
        aria-label={`Cor da etiqueta ${tag.name}`}
        defaultValue={tag.color}
        key={tag.color}
        onBlur={(e) => e.target.value !== tag.color && update.mutate({ id: tag.id, patch: { color: e.target.value } })}
        className="size-8 flex-none cursor-pointer rounded border border-[var(--chat-border)] bg-transparent p-0.5"
      />
      <Input
        aria-label="Nome da etiqueta"
        value={name}
        maxLength={30}
        onChange={(e) => setName(e.target.value)}
        onBlur={saveName}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        className="h-8 min-w-40 flex-1"
      />
      <span className="w-20 flex-none text-right text-xs tabular-nums text-muted-foreground">{plural(count, 'lead', 'leads')}</span>
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Excluir etiqueta ${tag.name}`}
        disabled={remove.isPending}
        onClick={async () => {
          const ok = await askConfirm({
            title: `Excluir a etiqueta “${tag.name}”?`,
            description: count > 0 ? `Ela será removida de ${plural(count, 'lead', 'leads')}.` : undefined,
            confirmLabel: 'Excluir',
            destructive: true,
          });
          if (ok) remove.mutate(tag.id);
        }}
      >
        <Trash2 className="size-4" />
      </Button>
      {confirmDialog}
    </li>
  );
}

function TagsAdmin() {
  const { data: tags = [] } = useTags();
  const counts = useTagCounts();
  const { create } = useTagActions();
  const [name, setName] = useState('');
  const add = () => {
    if (!name.trim()) return;
    create.mutate({ name }, { onSuccess: () => setName('') });
  };

  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-base font-semibold tracking-tight">Etiquetas</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Marcadores livres para os leads, como “quente” ou “turma SP”. Qualquer pessoa da equipe cria e aplica no
          painel do lead. Aqui você renomeia, troca a cor e exclui.
        </p>
      </div>
      {tags.length > 0 && (
        <ul className="divide-y divide-[var(--chat-border)] rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface)]">
          {tags.map((t) => (
            <TagRow key={t.id} tag={t} count={counts.get(t.id) ?? 0} />
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-[var(--chat-border)] p-3">
        <Input
          aria-label="Nome da nova etiqueta"
          placeholder="Nome da nova etiqueta…"
          value={name}
          maxLength={30}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && add()}
          className="h-8 min-w-40 flex-1"
        />
        <Button size="sm" onClick={add} disabled={!name.trim() || create.isPending}>
          <Plus /> Adicionar etiqueta
        </Button>
      </div>
    </section>
  );
}

const TABS = [
  { value: 'etapas', label: 'Pipelines e etapas' },
  { value: 'etiquetas', label: 'Etiquetas' },
  { value: 'datas', label: 'Tipos de data' },
  { value: 'automacoes', label: 'Automações' },
] as const;
type TabValue = (typeof TABS)[number]['value'];
const DEFAULT_TAB: TabValue = 'etapas';
const isTab = (v: string | null): v is TabValue => TABS.some((t) => t.value === v);

function FunnelSettings() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const tab: TabValue = isTab(params.get('tab')) ? (params.get('tab') as TabValue) : DEFAULT_TAB;
  /** A aba e o pipeline ficam no endereço: atualizar a página ou mandar o link mantém o lugar. */
  const setUrl = (patch: { tab?: TabValue; pipeline?: string }) => {
    const next = new URLSearchParams(params.toString());
    if (patch.tab) {
      if (patch.tab === DEFAULT_TAB) next.delete('tab');
      else next.set('tab', patch.tab);
    }
    if (patch.pipeline) next.set('pipeline', patch.pipeline);
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };
  const stages = useStages();
  const pipelines = usePipelines();
  const leads = useLeads();
  const { pipelineId: savedPipelineId, select: rememberPipeline } = useSelectedPipeline(pipelines.data ?? []);
  const urlPipeline = params.get('pipeline');
  const pipelineId = (pipelines.data ?? []).some((p) => p.id === urlPipeline) ? urlPipeline : savedPipelineId;
  const selectPipeline = (id: string) => {
    rememberPipeline(id);
    setUrl({ pipeline: id });
  };
  const { data: me, isLoading: meLoading } = useMe();
  const { reorder, create } = useStageAdmin();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<StageKind>('open');
  const [color, setColor] = useState(NEW_COLORS[0]);

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const l of leads.data ?? []) map.set(l.stage_id, (map.get(l.stage_id) ?? 0) + 1);
    return map;
  }, [leads.data]);

  const pipelineList = pipelines.data ?? [];
  const activePipeline = pipelineList.find((p) => p.id === pipelineId);
  const stageCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of stages.data ?? []) map.set(s.pipeline_id, (map.get(s.pipeline_id) ?? 0) + 1);
    return map;
  }, [stages.data]);
  const leadCounts = useMemo(() => {
    const pipelineOf = new Map((stages.data ?? []).map((s) => [s.id, s.pipeline_id]));
    const map = new Map<string, number>();
    for (const l of leads.data ?? []) {
      const pid = pipelineOf.get(l.stage_id);
      if (pid) map.set(pid, (map.get(pid) ?? 0) + 1);
    }
    return map;
  }, [stages.data, leads.data]);
  const list = useMemo(() => stagesOfPipeline(stages.data ?? [], pipelineId), [stages.data, pipelineId]);
  const move = (index: number, delta: -1 | 1) => {
    const ids = list.map((s) => s.id);
    [ids[index], ids[index + delta]] = [ids[index + delta], ids[index]];
    reorder.mutate(ids);
  };
  const add = () => {
    if (!name.trim()) return;
    create.mutate(
      { name: name.trim(), color, kind, pipelineId: pipelineId ?? undefined },
      {
        onSuccess: () => {
          setName('');
          setColor(NEW_COLORS[(list.length + 1) % NEW_COLORS.length]);
        },
      },
    );
  };

  return (
    <div className="flex h-full flex-col bg-[var(--chat-canvas)]">
      <CrmNav active="funnel" />
      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-4 p-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Funil e automações</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Pipelines, etapas, etiquetas, tipos de data e regras automáticas. A mudança vale para o pipeline, os
              resultados e o painel do lead.
            </p>
          </div>

          {meLoading || stages.isLoading || pipelines.isLoading ? (
            <Skeleton className="h-64 w-full" />
          ) : me?.role !== 'admin' ? (
            <p className="rounded-lg bg-muted/40 px-4 py-6 text-center text-sm text-muted-foreground">
              Só administradores podem configurar o funil.
            </p>
          ) : (
            <Tabs value={tab} onValueChange={(v) => setUrl({ tab: v as TabValue })} className="gap-4">
              <TabsList className="h-auto w-full justify-start gap-1 overflow-x-auto" aria-label="Seções do funil">
                {TABS.map((t) => (
                  <TabsTrigger key={t.value} value={t.value} className="h-9 flex-none px-3">
                    {t.label}
                  </TabsTrigger>
                ))}
              </TabsList>
              <TabsContent value="etapas" className="space-y-4">
                <PipelinesPanel
                  pipelines={pipelineList}
                  activeId={pipelineId}
                  leadCounts={leadCounts}
                  stageCounts={stageCounts}
                  onSelect={selectPipeline}
                />
                <div>
                  <h2 className="text-base font-semibold tracking-tight">
                    Etapas{activePipeline ? ` de ${activePipeline.name}` : ''}
                  </h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Cada pipeline precisa de pelo menos uma etapa em andamento, uma de ganho e uma de perdido.
                  </p>
                </div>
                <ul className="divide-y divide-[var(--chat-border)] rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface)]">
                  {list.map((s, i) => (
                    <StageRow
                      key={s.id}
                      stage={s}
                      index={i}
                      total={list.length}
                      leadCount={counts.get(s.id) ?? 0}
                      onMove={(d) => move(i, d)}
                    />
                  ))}
                </ul>
                <p className="text-xs text-muted-foreground">
                  Dica: deixe as etapas de ganho e perdido no fim. “Novo lead” do pipeline padrão recebe os
                  leads novos e não pode ser excluída. O tipo da etapa decide o que acontece ao mover um lead para ela. Com “Só conta na meta com data marcada”, mover para a etapa pergunta a data, e quem fica sem data não entra na meta nem na conversão.
                </p>

                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-[var(--chat-border)] p-3">
                  <input
                    type="color"
                    aria-label="Cor da nova etapa"
                    value={color}
                    onChange={(e) => setColor(e.target.value)}
                    className="size-8 flex-none cursor-pointer rounded border border-[var(--chat-border)] bg-transparent p-0.5"
                  />
                  <Input
                    aria-label="Nome da nova etapa"
                    placeholder="Nome da nova etapa…"
                    value={name}
                    maxLength={40}
                    onChange={(e) => setName(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && add()}
                    className="h-8 min-w-40 flex-1"
                  />
                  <select
                    aria-label="Tipo da nova etapa"
                    value={kind}
                    onChange={(e) => setKind(e.target.value as StageKind)}
                    className={`${selectClass} h-8 w-auto`}
                  >
                    {(Object.keys(KIND_LABEL) as StageKind[]).map((k) => (
                      <option key={k} value={k}>
                        {KIND_LABEL[k]}
                      </option>
                    ))}
                  </select>
                  <Button size="sm" onClick={add} disabled={!name.trim() || create.isPending}>
                    <Plus /> Adicionar etapa
                  </Button>
                </div>
              </TabsContent>
              <TabsContent value="etiquetas">
                <TagsAdmin />
              </TabsContent>
              <TabsContent value="datas">
                <DateTypesPanel />
              </TabsContent>
              <TabsContent value="automacoes">
                <AutomationsPanel />
              </TabsContent>
            </Tabs>
          )}
        </div>
      </main>
      <MobileTabBar />
    </div>
  );
}

export default function FunnelSettingsPage() {
  return (
    <Suspense fallback={<Skeleton className="m-4 h-64" />}>
      <FunnelSettings />
    </Suspense>
  );
}
