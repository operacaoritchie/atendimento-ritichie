'use client';

import { ChevronRight, Merge, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useConfirm } from '@/components/confirm-dialog';
import { Section } from '@/components/pipeline/lead-sections';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useDeleteLeads, useLeads, useMe, useMergePeople, useNewDeal, usePipelines } from '@/hooks/useCrm';
import { canMove, canViewResults } from '@/lib/crm-access';
import { formatBRL } from '@/lib/crm-format';
import type { Lead, PipelineStage } from '@/lib/crm-types';
import { leadContact, leadName } from '@/lib/instagram-lead';
import { cardToKeep, mergesIntoOne, newDealStages, otherDeals, possibleDuplicates, type Duplicate } from '@/lib/person';

/** Os negócios da mesma pessoa em outros funis, abrir mais um e juntar um possível duplicado. */
export function PersonSection({
  lead,
  stages,
  onOpenLead,
}: {
  lead: Lead;
  stages: PipelineStage[];
  onOpenLead: (id: string) => void;
}) {
  const { data: leads = [] } = useLeads();
  const { data: pipelines = [] } = usePipelines();
  const { data: me } = useMe();
  const newDeal = useNewDeal();
  const merge = useMergePeople();
  const del = useDeleteLeads();
  const { ask, dialog } = useConfirm();

  const place = (l: Lead) => {
    const stage = stages.find((s) => s.id === l.stage_id);
    const pipeline = pipelines.find((p) => p.id === stage?.pipeline_id);
    return [pipeline?.name, stage?.name].filter(Boolean).join(' · ');
  };
  const mayMove = canMove(me);
  const duplicates = possibleDuplicates(lead, leads, stages);
  const sameFunnel = new Set(duplicates.filter((d) => d.reason === 'funnel').map((d) => d.lead.id));
  const others = otherDeals(lead, leads).filter((l) => !sameFunnel.has(l.id));
  const starts = mayMove ? newDealStages(lead, leads, stages) : [];
  if (others.length === 0 && duplicates.length === 0 && starts.length === 0) return null;

  async function join({ lead: other }: Duplicate<Lead>) {
    const [keep, gone] = cardToKeep(lead, other);
    const one = mergesIntoOne(keep, gone, stages);
    const ok = await ask({
      title: one ? 'Juntar em um card só?' : 'Marcar como a mesma pessoa?',
      description: one
        ? `Fica o card de ${leadName(keep)} em ${place(keep)}, com as conversas, notas e etiquetas dos dois. O outro card (${place(gone)}) sai do funil. Confira antes se é mesmo a mesma pessoa: não há botão para separar depois.`
        : `Os dois negócios continuam onde estão (${place(keep)} e ${place(gone)}), agora ligados à mesma pessoa. Confira antes se é mesmo a mesma pessoa: não há botão para separar depois.`,
      confirmLabel: 'Juntar',
    });
    if (!ok) return;
    merge.mutate({ keepId: keep.id, otherId: gone.id }, { onSuccess: () => onOpenLead(keep.id) });
  }

  /** Só este negócio sai. O banco passa as conversas para o outro, e o telefone não é bloqueado. */
  async function remove() {
    const next = otherDeals(lead, leads)[0];
    const ok = await ask({
      title: `Excluir o negócio em ${place(lead)}?`,
      description:
        'Apaga só este negócio, com o valor, as notas, as etiquetas e o histórico dele. Não dá para desfazer. ' +
        `${leadName(lead)} continua em ${place(next)}, com as conversas.`,
      confirmLabel: 'Excluir negócio',
      destructive: true,
    });
    if (!ok) return;
    del.mutate([lead], {
      onSuccess: () => {
        toast.success('Negócio excluído');
        onOpenLead(next.id);
      },
    });
  }

  return (
    <Section title="Negócios desta pessoa">
      {duplicates.map((d) => (
        <div
          key={d.lead.id}
          className="space-y-2 rounded-lg bg-[var(--chat-warning-bg)] p-3 text-sm text-[var(--chat-warning-fg)]"
        >
          <p className="font-medium">
            {d.reason === 'funnel' ? 'Esta pessoa tem outro card neste funil' : 'Possível duplicado: mesmo telefone'}
          </p>
          <p className="text-xs">
            {[leadName(d.lead), leadContact(d.lead), place(d.lead)].filter(Boolean).join(' · ')}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => onOpenLead(d.lead.id)}>
              Ver o outro
            </Button>
            {mayMove && (
              <Button size="sm" disabled={merge.isPending} onClick={() => void join(d)}>
                <Merge /> Juntar
              </Button>
            )}
          </div>
        </div>
      ))}

      {others.length > 0 && (
        <ul className="space-y-1.5">
          {[lead, ...others].map((l) => (
            <li key={l.id}>
              <button
                type="button"
                disabled={l.id === lead.id}
                aria-current={l.id === lead.id || undefined}
                onClick={() => onOpenLead(l.id)}
                className="flex min-h-10 w-full items-center gap-2 rounded-lg border border-[var(--chat-border)] px-3 py-2 text-left text-sm outline-none enabled:hover:bg-[var(--chat-hover)] focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:border-primary/40 disabled:bg-primary/5"
              >
                <span
                  className="size-2 flex-none rounded-full"
                  style={{ background: stages.find((s) => s.id === l.stage_id)?.color }}
                />
                <span className="min-w-0 flex-1 truncate">{place(l)}</span>
                {l.deal_value !== null && (!me || canViewResults(me)) && (
                  <span className="flex-none text-xs tabular-nums text-muted-foreground">{formatBRL(l.deal_value)}</span>
                )}
                {l.id === lead.id ? (
                  <span className="flex-none text-xs text-muted-foreground">Este</span>
                ) : (
                  <ChevronRight className="size-4 flex-none text-muted-foreground" aria-hidden />
                )}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap gap-2">
        {starts.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" disabled={newDeal.isPending}>
                <Plus /> Novo negócio em outro funil
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-80 w-64 overflow-y-auto">
              <DropdownMenuLabel className="text-xs text-muted-foreground">Abrir em</DropdownMenuLabel>
              {starts.map((s) => (
                <DropdownMenuItem
                  key={s.id}
                  onSelect={() => newDeal.mutate({ leadId: lead.id, stageId: s.id }, { onSuccess: onOpenLead })}
                >
                  {pipelines.find((p) => p.id === s.pipeline_id)?.name} · {s.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {/* O banco só deixa administrador excluir. */}
        {others.length > 0 && me?.role === 'admin' && (
          <Button
            variant="outline"
            size="sm"
            className="text-destructive hover:text-destructive"
            disabled={del.isPending}
            onClick={() => void remove()}
          >
            <Trash2 /> Excluir este negócio
          </Button>
        )}
      </div>
      {dialog}
    </Section>
  );
}
