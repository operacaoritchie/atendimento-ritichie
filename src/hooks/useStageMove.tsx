'use client';

import { useState } from 'react';
import { CloseLeadDialog } from '@/components/pipeline/close-lead-dialog';
import { DateLeadDialog } from '@/components/pipeline/date-lead-dialog';
import { toast } from 'sonner';
import { useMe, useUpdateLead } from '@/hooks/useCrm';
import { canMove } from '@/lib/crm-access';
import type { Lead, PipelineStage } from '@/lib/crm-types';

/**
 * Move um lead de etapa. Etapas "em andamento" movem direto; ganho e perda
 * abrem antes a janela de motivo (e valor), e etapa que só conta com data pergunta a data. Renderize `dialog` na tela.
 */
export function useStageMove(stages: PipelineStage[]) {
  const update = useUpdateLead();
  const { data: me } = useMe();
  const [pending, setPending] = useState<{ lead: Lead; stage: PipelineStage } | null>(null);

  function requestMove(lead: Lead, stageId: string) {
    if (lead.stage_id === stageId) return;
    if (me && !canMove(me)) {
      toast.error('Você não tem permissão para mover leads de etapa.');
      return;
    }
    const stage = stages.find((s) => s.id === stageId);
    if (!stage) return;
    if (stage.kind === 'open' && !(stage.needs_date && !lead.call_at)) {
      update.mutate({ id: lead.id, patch: { stage_id: stageId } });
    } else {
      setPending({ lead, stage });
    }
  }

  const open = pending?.stage.kind === 'open';
  const dialog = open ? (
    <DateLeadDialog
      lead={pending.lead}
      stage={pending.stage}
      onCancel={() => setPending(null)}
      onConfirm={(date) => {
        update.mutate({ id: pending.lead.id, patch: { stage_id: pending.stage.id, ...date } });
        setPending(null);
      }}
    />
  ) : (
    <CloseLeadDialog
      lead={pending?.lead ?? null}
      stage={pending?.stage ?? null}
      onCancel={() => setPending(null)}
      onConfirm={({ reason, value }) => {
        if (!pending) return;
        update.mutate({
          id: pending.lead.id,
          patch: {
            stage_id: pending.stage.id,
            closed_reason: reason,
            ...(value !== undefined ? { deal_value: value } : {}),
          },
        });
        setPending(null);
      }}
    />
  );

  return { requestMove, dialog };
}
