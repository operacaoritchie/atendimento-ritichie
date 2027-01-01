'use client';

import { useState } from 'react';
import Link from 'next/link';
import { FileText, MessageCircle } from 'lucide-react';
import { FreeWindowSection } from '@/components/pipeline/free-window-badge';
import {
  DealSection,
  FormAnswersSection,
  HistorySection,
  NotesSection,
  MetaSection,
  OriginSection,
  StageOwnerFields,
} from '@/components/pipeline/lead-sections';
import { LeadAvatar } from '@/components/pipeline/lead-avatar';
import { AttendanceSection } from '@/components/pipeline/lead-attendance';
import { ReadingSection } from '@/components/pipeline/lead-reading';
import { PhoneSection } from '@/components/pipeline/phone-section';
import { PersonSection } from '@/components/pipeline/person-section';
import { StageBar } from '@/components/pipeline/stage-bar';
import { stagesOfPipeline } from '@/lib/pipelines';
import { TagsSection } from '@/components/pipeline/lead-tags';
import { daysSince } from '@/lib/crm-format';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useLeadConversations, useLeads } from '@/hooks/useCrm';
import { useStageMove } from '@/hooks/useStageMove';
import type { Lead, PipelineStage } from '@/lib/crm-types';
import { isFormCard } from '@/lib/form-leads';
import { leadContact } from '@/lib/instagram-lead';
import { conversationsOfLead } from '@/lib/lead-conversations';

export function LeadPanel({
  lead,
  stages,
  onClose,
  hideConversationLink,
  fromPipeline,
}: {
  lead: Lead | null;
  stages: PipelineStage[];
  onClose: () => void;
  /** Quando o painel já abre dentro da conversa, o atalho "Abrir conversa" não faz sentido. */
  hideConversationLink?: boolean;
  /** Leitura da IA: só quando o painel abre pelo Pipeline. */
  fromPipeline?: boolean;
}) {
  return (
    <Dialog open={lead !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        {lead && (
          <PersonPanel
            key={lead.id}
            lead={lead}
            stages={stages}
            hideConversationLink={hideConversationLink}
            fromPipeline={fromPipeline}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Dentro do mesmo painel dá para passar de um negócio da pessoa para o outro. */
function PersonPanel({ lead, ...rest }: Omit<React.ComponentProps<typeof PanelBody>, 'onOpenLead'>) {
  const { data: leads = [] } = useLeads();
  const [openId, setOpenId] = useState(lead.id);
  const shown = leads.find((l) => l.id === openId) ?? lead;
  return <PanelBody key={shown.id} lead={shown} onOpenLead={setOpenId} {...rest} />;
}

function PanelBody({
  lead,
  stages,
  hideConversationLink,
  fromPipeline,
  onOpenLead,
}: {
  lead: Lead;
  stages: PipelineStage[];
  hideConversationLink?: boolean;
  fromPipeline?: boolean;
  onOpenLead: (id: string) => void;
}) {
  const { requestMove, dialog } = useStageMove(stages);
  const stage = stages.find((s) => s.id === lead.stage_id);
  const links = useLeadConversations();
  const conversations = conversationsOfLead(lead, links.data ?? []);
  const formOnly = isFormCard(lead.conversation_id);

  return (
    <>
      <DialogHeader>
        <div className="flex items-center gap-3">
          <LeadAvatar lead={lead} className="size-12" />
          <div className="min-w-0">
            <DialogTitle>{lead.name || 'Sem nome'}</DialogTitle>
            <DialogDescription>{leadContact(lead) || 'Sem contato'}</DialogDescription>
          </div>
        </div>
      </DialogHeader>

      <div className="min-w-0 space-y-3">
        {stage?.kind === 'open' && (
          <StageBar
            stages={stagesOfPipeline(stages, stage.pipeline_id)}
            currentId={lead.stage_id}
            days={daysSince(lead.stage_changed_at)}
            onMove={(stageId) => requestMove(lead, stageId)}
          />
        )}
        <StageOwnerFields lead={lead} stages={stages} onMoveStage={requestMove} />
        {fromPipeline && stage?.kind === 'open' && <AttendanceSection lead={lead} />}
        {fromPipeline && <ReadingSection reading={lead.ai_reading} />}
        <PhoneSection lead={lead} conversations={conversations} />
        <PersonSection lead={lead} stages={stages} onOpenLead={onOpenLead} />

        {formOnly && (
          <p className="flex items-start gap-2 rounded-lg border border-[var(--chat-border)] bg-muted/40 p-3 text-sm text-muted-foreground">
            <FileText className="mt-0.5 size-4 flex-none" />
            <span>
              Este lead só preencheu o formulário e ainda não escreveu no WhatsApp. Quando ele escrever, a conversa
              aparece aqui no mesmo card.
            </span>
          </p>
        )}

        {!hideConversationLink && conversations.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {conversations.map((c) => (
              <Button key={`${c.accountId}:${c.conversationId}`} asChild variant="outline" size="sm">
                <Link href={`/?conversation=${encodeURIComponent(`${c.accountId}:${c.conversationId}`)}`}>
                  <MessageCircle />{' '}
                  {c.platform === 'instagram' ? 'Abrir Direct' : conversations.length > 1 ? 'Abrir WhatsApp' : 'Abrir conversa'}
                </Link>
              </Button>
            ))}
          </div>
        )}

        {stage?.kind === 'open' && <FreeWindowSection lead={lead} />}
        <TagsSection lead={lead} />
        <DealSection lead={lead} stage={stage} />
        <FormAnswersSection lead={lead} />
        <OriginSection lead={lead} />
        <MetaSection lead={lead} />
        <NotesSection lead={lead} />
        <HistorySection lead={lead} stages={stages} full={fromPipeline} />
      </div>
      {dialog}
    </>
  );
}
