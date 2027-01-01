import { useMemo } from 'react';
import { Section, useWho } from '@/components/pipeline/lead-sections';
import { Skeleton } from '@/components/ui/skeleton';
import { useLeadEvents, useLeadHistory } from '@/hooks/useCrm';
import { formatDateTimePt } from '@/lib/crm-format';
import type { Lead } from '@/lib/crm-types';
import { attendanceOf } from '@/lib/lead-history';
import { cn } from '@/lib/utils';

/** No lead aberto pelo Pipeline: com quem a pessoa está agora, por quê, e o último contato nosso. Montado com os registros, sem IA. */
export function AttendanceSection({ lead }: { lead: Lead }) {
  const who = useWho();
  const events = useLeadEvents(lead.id);
  const history = useLeadHistory(lead.id, true);
  const now = useMemo(() => history.data && attendanceOf(lead, events.data ?? [], history.data, who), [lead, events.data, history.data, who]);
  // Sem a leitura, o card continua como era: nada aqui impede de atender.
  if (history.isError) return null;
  return (
    <Section title="Atendimento agora">
      {now ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">Com quem está</dt>
          <dd className={cn('font-medium', now.waiting && 'text-amber-700 dark:text-amber-400')}>
            {now.who}
            {now.since && <span className="font-normal text-muted-foreground"> desde {formatDateTimePt(now.since)}</span>}
          </dd>
          <dt className="text-muted-foreground">Por quê</dt>
          <dd className="min-w-0 break-words">{now.why}</dd>
          <dt className="text-muted-foreground">Último contato</dt>
          <dd>{now.last ? `${now.last.what} em ${formatDateTimePt(now.last.at)}` : 'Nenhum registrado'}</dd>
        </dl>
      ) : (
        <Skeleton className="h-16 w-full" />
      )}
    </Section>
  );
}
