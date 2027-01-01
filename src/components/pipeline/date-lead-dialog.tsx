'use client';

import { useState } from 'react';
import { selectClass } from '@/components/pipeline/lead-sections';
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
import { useDateTypes } from '@/hooks/useCrm';
import { fromLocalDate, fromLocalInput } from '@/lib/crm-format';
import type { Lead, PipelineStage } from '@/lib/crm-types';
import { resolveDateType } from '@/lib/date-types';

export interface DateResult {
  call_at: string;
  date_type_id?: string;
}

/** Pergunta o dia (e a hora) ao mover para uma etapa que só conta com data marcada. */
export function DateLeadDialog({
  lead,
  stage,
  onCancel,
  onConfirm,
}: {
  lead: Lead | null;
  stage: PipelineStage | null;
  onCancel: () => void;
  /** Sem resultado = mover sem data. */
  onConfirm: (result?: DateResult) => void;
}) {
  return (
    <Dialog open={lead !== null && stage !== null} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent className="sm:max-w-md">
        {lead && stage && (
          <DateForm key={`${lead.id}:${stage.id}`} lead={lead} stage={stage} onConfirm={onConfirm} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function DateForm({
  lead,
  stage,
  onConfirm,
}: {
  lead: Lead;
  stage: PipelineStage;
  onConfirm: (result?: DateResult) => void;
}) {
  const { data: types = [] } = useDateTypes();
  const [typeId, setTypeId] = useState<string | null>(lead.date_type_id);
  const [when, setWhen] = useState('');
  const type = resolveDateType({ date_type_id: typeId }, types);
  const dateOnly = type?.date_only ?? false;
  const iso = dateOnly ? fromLocalDate(when) : fromLocalInput(when);

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (iso) onConfirm({ call_at: iso, ...(type ? { date_type_id: type.id } : {}) });
      }}
    >
      <DialogHeader>
        <DialogTitle>{dateOnly ? 'Qual é o dia?' : 'Qual é o dia e a hora?'}</DialogTitle>
        <DialogDescription>
          {lead.name || 'Este lead'} vai para a etapa “{stage.name}”. Só conta na meta com data marcada.
        </DialogDescription>
      </DialogHeader>
      {types.length > 1 && (
        <label className="block space-y-1.5 text-sm">
          <span className="text-muted-foreground">O que é essa data</span>
          <select
            className={selectClass}
            value={type?.id ?? ''}
            onChange={(e) => {
              setTypeId(e.target.value);
              // O campo muda de "dia e hora" para "só o dia", e o texto antigo não serve mais.
              if ((types.find((t) => t.id === e.target.value)?.date_only ?? false) !== dateOnly) setWhen('');
            }}
          >
            {types.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="block space-y-1.5 text-sm">
        <span className="text-muted-foreground">{dateOnly ? 'Data' : 'Data e hora'}</span>
        <Input type={dateOnly ? 'date' : 'datetime-local'} value={when} onChange={(e) => setWhen(e.target.value)} />
      </label>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={() => onConfirm()}>
          Mover sem data
        </Button>
        <Button type="submit" disabled={!iso}>
          Marcar e mover
        </Button>
      </DialogFooter>
    </form>
  );
}
