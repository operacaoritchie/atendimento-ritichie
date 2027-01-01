'use client';

import { FileText } from 'lucide-react';
import { useDateTypes } from '@/hooks/useCrm';
import { cardAlert } from '@/lib/card-state';
import { daysSince, formatBRL, stageAgeLabel, staleLevel, timeAgoPt } from '@/lib/crm-format';
import type { Lead, StageKind, Tag } from '@/lib/crm-types';
import { resolveDateType } from '@/lib/date-types';
import { isFormCard } from '@/lib/form-leads';
import { leadContact, leadName } from '@/lib/instagram-lead';
import { pickFormHighlights } from '@/lib/lead-form';
import { ReadingMarks } from '@/components/pipeline/lead-reading';
import { LeadAvatar } from '@/components/pipeline/lead-avatar';
import { cn } from '@/lib/utils';

const STRIPE = {
  red: 'bg-destructive',
  amber: 'bg-amber-500',
} as const;

/**
 * Cartão do pipeline: uma faixa lateral com UMA cor de estado e UMA linha de alerta.
 * Mostra a etiqueta principal pelo nome (+N das outras); a janela grátis aparece na
 * linha de alerta só quando está por fechar. A leitura da IA, quando existe, mostra no
 * máximo duas marcas. Campanha e o resto ficam no painel do lead (e no texto do `title`).
 */
export function LeadCard({
  lead,
  stageKind,
  ownerName,
  tags = [],
  deals = 1,
  dragging,
  compact = false,
  canDrag = true,
  showValue = true,
  needsDate = false,
  onOpen,
  onDragStart,
  onDragEnd,
}: {
  lead: Lead;
  stageKind: StageKind;
  ownerName?: string;
  tags?: Tag[];
  /** Quantos negócios a pessoa tem, contando este. */
  deals?: number;
  dragging: boolean;
  /** Densidade compacta: uma linha por lead. */
  compact?: boolean;
  /** Sem permissão de mover, o cartão não arrasta. */
  canDrag?: boolean;
  /** Sem permissão de ver valores, o R$ some do cartão. */
  showValue?: boolean;
  /** A etapa só conta com data marcada: sem data, o cartão avisa. */
  needsDate?: boolean;
  onOpen: () => void;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const h = pickFormHighlights(lead.form_answers);
  const subtitle = [h.formation, h.city].filter(Boolean).join(' · ');
  const identity = subtitle || leadContact(lead);
  const open = stageKind === 'open';
  const formOnly = isFormCard(lead.conversation_id);
  const days = daysSince(lead.stage_changed_at);
  const stale = open ? staleLevel(days) : null;
  const dateTypes = useDateTypes();
  const alert = cardAlert(lead, open, new Date(), resolveDateType(lead, dateTypes.data ?? []), needsDate);
  const name = leadName(lead);
  const showMoneyHere = showValue && lead.deal_value !== null;
  const hover = [
    tags.length > 0 ? `Etiquetas: ${tags.map((t) => t.name).join(', ')}` : '',
    lead.source.campaignName ? `Campanha: ${lead.source.campaignName}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  const age = days <= 0 ? 'hoje' : stageAgeLabel(days);
  const ageClass = cn(
    'flex-none text-xs tabular-nums text-muted-foreground',
    stale === 'amber' && 'font-medium text-amber-600 dark:text-amber-400',
    stale === 'red' && 'font-medium text-destructive',
  );

  return (
    <div
      role="button"
      tabIndex={0}
      draggable={canDrag}
      title={hover || undefined}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', lead.id);
        e.dataTransfer.effectAllowed = 'move';
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      className={cn(
        'relative cursor-pointer overflow-hidden rounded-lg border border-[var(--chat-border)] bg-[var(--chat-surface)] pr-3 pl-3.5 text-left shadow-xs outline-none transition hover:border-primary/40 focus-visible:ring-[3px] focus-visible:ring-ring/50',
        compact ? 'py-1.5' : 'py-2.5',
        dragging && 'opacity-40',
      )}
    >
      <span
        aria-hidden
        data-testid="faixa-do-cartao"
        className={cn('absolute inset-y-0 left-0 w-0.5', alert.level ? STRIPE[alert.level] : 'bg-transparent')}
      />

      {compact ? (
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 truncate text-sm font-medium">{name}</p>
          {showMoneyHere && (
            <span className="flex-none text-xs font-medium tabular-nums">{formatBRL(lead.deal_value!)}</span>
          )}
          {open && <span className={ageClass} title="Tempo na etapa">{age}</span>}
        </div>
      ) : (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <LeadAvatar lead={lead} className="size-7" />
              <p className="truncate text-sm font-medium">{name}</p>
            </div>
            <span className="flex-none text-xs text-muted-foreground">
              {timeAgoPt(lead.last_message_at ?? (formOnly ? lead.created_at : null))}
            </span>
          </div>

          {identity && <p className="truncate text-xs text-muted-foreground">{identity}</p>}

          {lead.source.flowName && (
            <p className="w-fit max-w-full truncate rounded-full bg-[var(--flow-lead-bg)] px-2 py-0.5 text-xs font-medium" title={`Veio do fluxo ${lead.source.flowName}`}>
              Fluxo · {lead.source.flowName}
            </p>
          )}

          {showMoneyHere && (
            <p className="text-sm font-medium tabular-nums">{formatBRL(lead.deal_value!)}</p>
          )}

          {open && alert.text && (
            <p
              className={cn(
                'truncate text-xs',
                alert.level === 'red' && 'font-medium text-destructive',
                alert.level === 'amber' && 'font-medium text-amber-700 dark:text-amber-400',
                !alert.level && 'text-muted-foreground',
              )}
            >
              {alert.text}
            </p>
          )}
          {open && <ReadingMarks reading={lead.ai_reading} />}
          {!open && lead.closed_reason && (
            <p className="truncate text-xs text-muted-foreground" title={lead.closed_reason}>
              Motivo: {lead.closed_reason}
            </p>
          )}

          <div className="flex min-h-4 items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              {ownerName && <span className="truncate">{ownerName}</span>}
              {deals > 1 && <span className="flex-none" title="A pessoa também está em outro funil">{deals} negócios</span>}
              {tags.length > 0 && (
                <span
                  className="flex min-w-0 max-w-[55%] flex-none items-center gap-1"
                  aria-label={`Etiquetas: ${tags.map((t) => t.name).join(', ')}`}
                >
                  <span className="size-2 flex-none rounded-full" style={{ background: tags[0].color }} />
                  <span className="truncate">{tags[0].name}</span>
                  {tags.length > 1 && <span className="flex-none tabular-nums">+{tags.length - 1}</span>}
                </span>
              )}
              {formOnly && (
                <FileText
                  className="size-3 flex-none"
                  aria-label="Só formulário, sem conversa"
                  role="img"
                />
              )}
            </div>
            {open && <span className={ageClass} title="Tempo na etapa">{age}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
