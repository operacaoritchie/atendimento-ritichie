import { Section } from '@/components/pipeline/lead-sections';
import { FEELINGS, INTENTS, marksOf, OBJECTIONS, readingOf, type LeadReading, type ReadingMark } from '@/lib/agent/reading';
import { formatDateTimePt } from '@/lib/crm-format';
import { cn } from '@/lib/utils';

const TONE: Record<ReadingMark['tone'], string> = {
  good: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  care: 'border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-400',
  bad: 'border-destructive/50 bg-destructive/10 text-destructive',
  plain: 'border-[var(--chat-border)] bg-muted/40 text-muted-foreground',
};

/** No card do Pipeline: até duas marcas do que a IA percebeu. */
export function ReadingMarks({ reading }: { reading?: LeadReading | null }) {
  const marks = marksOf(reading);
  if (!marks.length) return null;
  return (
    <ul className="flex flex-wrap gap-1" aria-label="Leitura da IA" title="Palpite da IA pela conversa">
      {marks.map((m) => (
        <li key={m.text} className={cn('max-w-full truncate rounded-full border px-2 py-0.5 text-xs leading-tight', TONE[m.tone])}>
          {m.text}
        </li>
      ))}
    </ul>
  );
}

/** No lead aberto pelo Pipeline: as três leituras e a hora. */
export function ReadingSection({ reading }: { reading?: LeadReading | null }) {
  const r = reading && readingOf(reading.intent, reading.objection, reading.feeling);
  if (!r) return null;
  const rows = [['Intenção', INTENTS[r.intent]], ['O que está pesando', OBJECTIONS[r.objection]], ['Sentimento', FEELINGS[r.feeling]]];
  return (
    <Section title="Leitura da IA">
      <div className="rounded-lg border border-[var(--chat-border)] p-3">
        <dl className="grid gap-2 text-sm sm:grid-cols-3">
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="font-medium">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-2 text-xs text-muted-foreground">Palpite da IA em {formatDateTimePt(reading.at)}. Pode errar: leia a conversa antes de responder.</p>
      </div>
    </Section>
  );
}
