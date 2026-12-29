'use client';

import type { ReactNode } from 'react';
import { selectClass } from '@/components/pipeline/lead-sections';
import type { FlowContext } from '@/hooks/useFlows';
import { memberName } from '@/lib/crm-access';
import type { TeamMember } from '@/lib/crm-types';
import type { TriggerKind } from '@/lib/flows/types';
import { cn } from '@/lib/utils';

/** Campos que a criação e o editor usam do mesmo jeito. */

export const fieldClass = cn(selectClass, 'h-11');
export const areaClass =
  'w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm leading-normal text-foreground shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30';

export function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cn('block space-y-1 text-xs text-muted-foreground', className)}>
      <span className="block">{label}</span>
      {children}
      {hint && <span className="block">{hint}</span>}
    </label>
  );
}

export const TRIGGERS: { value: TriggerKind; label: string; platform?: 'instagram' }[] = [
  { value: 'comment', label: 'Comentou a palavra em um post', platform: 'instagram' },
  { value: 'live', label: 'Comentou a palavra em uma live', platform: 'instagram' },
  { value: 'ad', label: 'Clicou no anúncio e mandou mensagem' },
  { value: 'keyword', label: 'Escreveu a palavra no Direct ou WhatsApp' },
  { value: 'first', label: 'Mandou a primeira mensagem' },
  { value: 'any', label: 'Mandou qualquer mensagem' },
];

/** Funil e etapa: trocar o funil já escolhe a primeira etapa dele. */
export function StageFields({ ctx, stageId, onChange }: { ctx: FlowContext; stageId: string; onChange: (stageId: string) => void }) {
  const pipelineId = ctx.open.find((s) => s.id === stageId)?.pipeline_id ?? '';
  const stagesOf = (id: string) => ctx.open.filter((s) => s.pipeline_id === id).sort((a, b) => a.position - b.position);
  return (
    <>
      <Field label="Funil">
        <select className={fieldClass} value={pipelineId} onChange={(e) => onChange(stagesOf(e.target.value)[0]?.id ?? '')}>
          <option value="">Escolha o funil</option>
          {ctx.pipelines.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Etapa">
        <select className={fieldClass} value={stageId} disabled={!pipelineId} onChange={(e) => onChange(e.target.value)}>
          {!pipelineId && <option value="">Escolha a etapa</option>}
          {stagesOf(pipelineId).map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </Field>
    </>
  );
}

export function OwnerField({ team, value, onChange }: { team: TeamMember[]; value: string; onChange: (id: string) => void }) {
  return (
    <Field label="Responsável">
      <select className={fieldClass} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Sem responsável</option>
        {team.map((m) => (
          <option key={m.user_id} value={m.user_id}>
            {memberName(m)}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function TagField({ ctx, value, onChange, label = 'Etiqueta', empty = 'Nenhuma' }: { ctx: FlowContext; value: string; onChange: (id: string) => void; label?: string; empty?: string }) {
  return (
    <Field label={label} hint={ctx.tags.length === 0 ? 'Crie etiquetas em Configurações › Funil e automações.' : undefined}>
      <select className={fieldClass} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{empty}</option>
        {ctx.tags.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </select>
    </Field>
  );
}
