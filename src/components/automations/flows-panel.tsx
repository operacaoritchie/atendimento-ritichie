'use client';

import { useState } from 'react';
import { ExternalLink, Plus, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { useConfirm } from '@/components/confirm-dialog';
import { selectClass } from '@/components/pipeline/lead-sections';
import { Button } from '@/components/ui/button';
import { Disclosure } from '@/components/ui/disclosure';
import { Skeleton } from '@/components/ui/skeleton';
import { usePipelines, useStages, useTags, useTeam } from '@/hooks/useCrm';
import { useFlowActions, useFlowRoutes, useFlows } from '@/hooks/useFlows';
import { canSeeChannel, memberName } from '@/lib/crm-access';
import type { Pipeline, PipelineStage, Tag, TeamMember } from '@/lib/crm-types';
import { formatDateTimePt } from '@/lib/crm-format';
import { importSummary, mergeFlows, recentSummary, type FlowRow } from '@/lib/flow-routes-view';
import { groupStages } from '@/lib/pipelines';
import { cn, plural } from '@/lib/utils';

interface Lists {
  stages: PipelineStage[];
  pipelines: Pipeline[];
  members: TeamMember[];
  tags: Tag[];
}

const pill = 'rounded-full px-2 py-0.5 text-xs font-medium';
const GREEN = 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400';
const AMBER = 'bg-amber-500/15 text-amber-700 dark:text-amber-400';
const GRAY = 'bg-muted text-muted-foreground';

function statusLabel(flow: FlowRow, answered: boolean): string {
  if (flow.status === null) return answered ? 'Não encontrado no Zernflow' : 'Sem contato com o Zernflow agora';
  const live = flow.status === 'published' ? 'No ar' : 'Rascunho';
  return `${live}, ${flow.hasBlock ? 'com o bloco “Lead no Zerncrm”' : 'sem o bloco “Lead no Zerncrm”'}`;
}

/** Destino de um fluxo: funil e etapa, responsável, etiquetas, e a importação de quem já passou. */
function FlowForm({ flow, lists }: { flow: FlowRow; lists: Lists }) {
  const saved = flow.route;
  const { save, importPeople } = useFlowActions();
  const { ask, dialog } = useConfirm();
  const [enabled, setEnabled] = useState(saved?.enabled ?? false);
  const [stageId, setStageId] = useState(saved?.stage_id ?? '');
  const [ownerId, setOwnerId] = useState(saved?.owner_id ?? '');
  const [tagIds, setTagIds] = useState<string[]>(saved?.tag_ids ?? []);

  const dirty =
    enabled !== (saved?.enabled ?? false) ||
    stageId !== (saved?.stage_id ?? '') ||
    ownerId !== (saved?.owner_id ?? '') ||
    [...tagIds].sort().join() !== [...(saved?.tag_ids ?? [])].sort().join();
  const owner = lists.members.find((m) => m.user_id === ownerId);
  const ownerBlind = owner && !canSeeChannel(owner, 'instagram');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await save.mutateAsync({
        flowId: flow.id,
        flowName: flow.name,
        enabled,
        stageId: stageId || null,
        ownerId: ownerId || null,
        tagIds,
      });
      const entered = res.created + res.updated;
      toast.success(entered ? `Destino salvo. ${plural(entered, 'pessoa que aguardava entrou', 'pessoas que aguardavam entraram')} no CRM.` : 'Destino salvo');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Não foi possível salvar o destino.');
    }
  }

  async function bringPast() {
    try {
      const preview = await importPeople.mutateAsync({ flowId: flow.id, commit: false });
      const { created = 0, updated = 0 } = preview.counts;
      const lines = importSummary(preview.counts);
      if (created + updated === 0) {
        toast.info(lines.length ? `Ninguém novo para trazer: ${lines.join('; ')}.` : 'Ninguém deixou telefone neste fluxo ainda.');
        return;
      }
      const ok = await ask({
        title: `Trazer ${plural(created + updated, 'pessoa', 'pessoas')} de “${flow.name}”?`,
        description: `${lines.join('; ')}. Nenhuma mensagem é enviada.`,
        confirmLabel: 'Trazer para o CRM',
      });
      if (!ok) return;
      const done = await importPeople.mutateAsync({ flowId: flow.id, commit: true });
      toast.success(`Importação concluída: ${importSummary(done.counts).join('; ')}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Não foi possível importar.');
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-0.5 size-4 flex-none accent-primary"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
        />
        <span>
          Colocar no funil quem passar por este fluxo
          <span className="block text-xs text-muted-foreground">
            Desligado, as pessoas ficam aguardando aqui e entram quando você ligar.
          </span>
        </span>
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-xs text-muted-foreground">
          Funil e etapa
          <select className={selectClass} value={stageId} required={enabled} onChange={(e) => setStageId(e.target.value)}>
            <option value="">Escolha a etapa</option>
            {groupStages(lists.stages, lists.pipelines).map(({ pipeline, stages }) => (
              <optgroup key={pipeline.id} label={pipeline.name}>
                {stages
                  .filter((s) => s.kind === 'open')
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-xs text-muted-foreground">
          Responsável
          <select className={selectClass} value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
            <option value="">Sem responsável</option>
            {lists.members.map((m) => (
              <option key={m.user_id} value={m.user_id}>
                {memberName(m)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {ownerBlind && (
        <p className="text-xs text-amber-700 dark:text-amber-400">
          {memberName(owner)} está sem o canal Instagram e não vai ver esses leads. Libere o canal em Equipe.
        </p>
      )}
      {lists.tags.length > 0 && (
        <fieldset className="space-y-1.5">
          <legend className="text-xs text-muted-foreground">Etiquetas</legend>
          <div className="flex flex-wrap gap-1.5">
            {lists.tags.map((t) => {
              const on = tagIds.includes(t.id);
              return (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setTagIds((l) => (on ? l.filter((x) => x !== t.id) : [...l, t.id]))}
                  className={cn(
                    'inline-flex min-h-8 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors',
                    on ? 'border-transparent text-white' : 'border-[var(--chat-border)] text-foreground hover:bg-muted',
                  )}
                  style={on ? { backgroundColor: t.color } : undefined}
                >
                  {!on && <span className="size-2 rounded-full" style={{ backgroundColor: t.color }} aria-hidden />}
                  {t.name}
                </button>
              );
            })}
          </div>
        </fieldset>
      )}
      <p className="text-xs text-muted-foreground">
        Quem já está no CRM não muda de etapa nem de responsável: só ganha a origem, as etiquetas e a conversa do Direct.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={!dirty || save.isPending}>
          {save.isPending ? 'Salvando…' : 'Salvar destino'}
        </Button>
        {saved?.enabled && flow.status !== null && (
          <Button type="button" variant="outline" size="sm" disabled={dirty || importPeople.isPending} onClick={() => void bringPast()}>
            {importPeople.isPending ? 'Conferindo…' : 'Trazer quem já passou'}
          </Button>
        )}
      </div>
      {dialog}
    </form>
  );
}

function FlowCard({
  flow,
  lists,
  answered,
  editorUrl,
}: {
  flow: FlowRow;
  lists: Lists;
  answered: boolean;
  editorUrl?: string;
}) {
  const r = flow.route;
  const recent = r ? recentSummary(r.day) : null;
  const waiting = r?.waiting ?? 0;
  const stage = lists.stages.find((s) => s.id === r?.stage_id);
  const pipeline = lists.pipelines.find((p) => p.id === stage?.pipeline_id);
  const on = Boolean(r?.enabled && stage);
  // Só na abertura da tela: se acompanhasse os dados, o cartão fecharia sozinho ao salvar.
  const [startOpen] = useState(waiting > 0 && !on);
  return (
    <Disclosure
      title={flow.name}
      className="bg-[var(--chat-surface)]"
      defaultOpen={startOpen}
      hint={
        <>
          {on && stage ? `Vai para ${pipeline ? `${pipeline.name}, ` : ''}${stage.name}` : statusLabel(flow, answered)}
          {recent && <span className="block">Últimas 24 h: {recent}</span>}
          {r?.last_at && !recent && <span className="block">Último aviso em {formatDateTimePt(r.last_at)}</span>}
        </>
      }
      badge={
        waiting > 0 ? (
          <span className={cn(pill, AMBER)}>{waiting} aguardando</span>
        ) : (
          <span className={cn(pill, on ? GREEN : GRAY)}>{on ? 'Vai para o funil' : 'Sem destino'}</span>
        )
      }
    >
      {(on || (editorUrl && flow.status !== null)) && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">{on && statusLabel(flow, answered)}</p>
          {editorUrl && flow.status !== null && (
            <Button asChild variant="outline" size="sm">
              <a href={`${editorUrl}/${flow.id}`} target="_blank" rel="noopener noreferrer">
                Editar blocos <ExternalLink className="size-3.5" aria-label="abre em outra aba" />
              </a>
            </Button>
          )}
        </div>
      )}
      <FlowForm flow={flow} lists={lists} />
    </Disclosure>
  );
}

/** Automações (só administrador): os fluxos do Zernflow e para onde vai quem passa por cada um. */
export function FlowsPanel() {
  const flows = useFlows(true);
  const routes = useFlowRoutes(true);
  const stages = useStages();
  const pipelines = usePipelines();
  const tags = useTags();
  const team = useTeam();

  const lists: Lists = {
    stages: stages.data ?? [],
    pipelines: pipelines.data ?? [],
    tags: tags.data ?? [],
    members: (team.data ?? []).filter((m) => m.approved),
  };
  const loading = flows.isLoading || routes.isLoading || stages.isLoading || pipelines.isLoading;
  const rows = mergeFlows(flows.data?.flows ?? [], routes.data ?? []);
  const notConfigured = flows.data?.configured === false;
  const answered = flows.data?.configured === true;
  const editorUrl = flows.data?.editorUrl;

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-64 max-w-xl flex-1">
          <h1 className="text-xl font-semibold tracking-tight">Automações</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Fluxos que respondem sozinhos no Instagram. Escolha para onde vai, no funil, quem deixa o telefone em cada um.
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={flows.isFetching}
            onClick={() => {
              void flows.refetch();
              void routes.refetch();
            }}
          >
            <RefreshCw className={cn('size-4', flows.isFetching && 'animate-spin')} aria-hidden /> Atualizar
          </Button>
          {editorUrl && (
            <Button asChild size="sm">
              <a href={editorUrl} target="_blank" rel="noopener noreferrer">
                <Plus /> Criar fluxo
              </a>
            </Button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="space-y-2">
          <Skeleton className="h-14 w-full rounded-lg" />
          <Skeleton className="h-14 w-full rounded-lg" />
        </div>
      ) : (
        <div className="space-y-2">
          {routes.isError && (
            <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
              {routes.error.message}
            </p>
          )}
          {flows.isError && (
            <p role="alert" className="rounded-lg bg-amber-500/10 px-3 py-2.5 text-sm text-amber-700 dark:text-amber-400">
              {flows.error.message}
            </p>
          )}
          {notConfigured && (
            <p className="rounded-lg bg-muted/40 px-3 py-2.5 text-sm text-muted-foreground">
              O CRM ainda não está ligado ao Zernflow. Falta configurar as chaves no servidor.
            </p>
          )}
          {rows.map((f) => (
            <FlowCard key={f.id} flow={f} lists={lists} answered={answered} editorUrl={editorUrl} />
          ))}
          {rows.length === 0 && answered && (
            <p className="rounded-lg border border-dashed border-[var(--chat-border)] px-4 py-5 text-center text-sm text-muted-foreground">
              Nenhum fluxo ainda. Toque em “Criar fluxo” para montar o primeiro.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
