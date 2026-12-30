'use client';

import { useState } from 'react';
import Link from 'next/link';
import { KanbanSquare, RefreshCw, UserPlus, UserRound } from 'lucide-react';
import { LeadPanel } from '@/components/pipeline/lead-panel';
import { PhoneSection } from '@/components/pipeline/phone-section';
import { PersonSection } from '@/components/pipeline/person-section';
import {
  DealSection,
  FormAnswersSection,
  NotesSection,
  OriginSection,
  StageOwnerFields,
} from '@/components/pipeline/lead-sections';
import { LeadAvatar } from '@/components/pipeline/lead-avatar';
import { TagsSection } from '@/components/pipeline/lead-tags';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useLeadConversations, useLeads, useLeadSync, useSendToPipeline, useStages } from '@/hooks/useCrm';
import { useStageMove } from '@/hooks/useStageMove';
import type { Lead, PipelineStage } from '@/lib/crm-types';
import { leadContact } from '@/lib/instagram-lead';
import { conversationsOfLead, leadOfConversation } from '@/lib/lead-conversations';
import type { Conversation, Selection } from '@/lib/types';

function useConversationLead(selected: Selection | null) {
  const leads = useLeads();
  const links = useLeadConversations();
  const stages = useStages();
  const isOpen = (id: string) => stages.data?.find((s) => s.id === id)?.kind === 'open';
  const lead = selected
    ? leadOfConversation(leads.data ?? [], links.data ?? [], selected.accountId, selected.conversationId, isOpen)
    : null;
  // Sem as segundas conversas ainda, a tela diria "não é um lead" por um instante.
  return { lead, isLoading: leads.isLoading || links.isLoading };
}

/** Botão do cabeçalho da conversa (telas médias e pequenas) que abre a ficha do lead. */
export function LeadPanelButton({
  selected,
  conversation,
}: {
  selected: Selection | null;
  conversation: Conversation | null;
}) {
  const stages = useStages();
  const { lead } = useConversationLead(selected);
  const send = useSendToPipeline();
  const [open, setOpen] = useState(false);
  if (!lead) {
    // Direct do Instagram não vira lead sozinho: o atalho aparece aqui nas telas sem a coluna ao lado.
    if (conversation?.platform !== 'instagram') return null;
    return (
      <Button
        variant="ghost"
        size="icon"
        className="text-muted-foreground xl:hidden"
        disabled={send.isPending}
        onClick={() => send.mutate(conversation)}
        title="Enviar para o pipeline"
        aria-label="Enviar para o pipeline"
      >
        <UserPlus className="size-4" />
      </Button>
    );
  }
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        className="text-muted-foreground xl:hidden"
        onClick={() => setOpen(true)}
        title="Ficha do lead"
        aria-label="Ficha do lead"
      >
        <UserRound className="size-4" />
      </Button>
      <LeadPanel
        lead={open ? lead : null}
        stages={stages.data ?? []}
        onClose={() => setOpen(false)}
        hideConversationLink
      />
    </>
  );
}

/** Coluna ao lado da conversa (telas grandes) com a ficha do lead e as notas. */
export function LeadSidePanel({
  selected,
  conversation,
}: {
  selected: Selection | null;
  conversation: Conversation | null;
}) {
  // Mantém os leads em dia mesmo quando a pessoa fica só na tela de conversas.
  const { sync, syncing } = useLeadSync();
  const send = useSendToPipeline();
  const stages = useStages();
  const { lead, isLoading } = useConversationLead(selected);

  if (!selected) return null;

  return (
    <aside
      aria-label="Ficha do lead"
      className="side hidden w-80 flex-none flex-col overflow-y-auto border-l border-[var(--chat-border)] bg-[var(--chat-surface)] xl:flex"
    >
      {isLoading || stages.isLoading ? (
        <div className="space-y-3 p-4">
          <Skeleton className="h-6 w-2/3" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : !lead && conversation?.platform === 'instagram' ? (
        <div className="space-y-3 p-4 text-sm">
          <p className="font-medium">Esta conversa do Instagram não está no pipeline</p>
          <p className="text-muted-foreground">
            O Direct não vira lead sozinho. Envie quando a pessoa merecer acompanhamento.
          </p>
          <Button size="sm" disabled={send.isPending} onClick={() => send.mutate(conversation)}>
            <UserPlus className={send.isPending ? 'animate-pulse' : undefined} /> Enviar para o pipeline
          </Button>
        </div>
      ) : !lead ? (
        <div className="space-y-3 p-4 text-sm">
          <p className="font-medium">Esta conversa ainda não é um lead</p>
          <p className="text-muted-foreground">
            Ela entra no pipeline na próxima sincronização, em até 1 minuto.
          </p>
          <Button size="sm" variant="outline" disabled={syncing} onClick={() => void sync()}>
            <RefreshCw className={syncing ? 'animate-spin' : undefined} /> Sincronizar agora
          </Button>
        </div>
      ) : (
        <PersonSide key={lead.id} lead={lead} stages={stages.data ?? []} />
      )}
    </aside>
  );
}

/** Abre no negócio atual da conversa; a lista de negócios da pessoa troca o que aparece. */
function PersonSide({ lead, stages }: { lead: Lead; stages: PipelineStage[] }) {
  const { data: leads = [] } = useLeads();
  const [openId, setOpenId] = useState(lead.id);
  const shown = leads.find((l) => l.id === openId) ?? lead;
  return <SideBody key={shown.id} lead={shown} stages={stages} onOpenLead={setOpenId} />;
}

function SideBody({ lead, stages, onOpenLead }: { lead: Lead; stages: PipelineStage[]; onOpenLead: (id: string) => void }) {
  const { requestMove, dialog } = useStageMove(stages);
  const links = useLeadConversations();
  const stage = stages.find((s) => s.id === lead.stage_id);

  return (
    <div className="space-y-3 bg-[var(--chat-canvas)] p-3">
      <header className="space-y-0.5">
        <LeadAvatar lead={lead} className="mb-2 size-14" />
        <h2 className="truncate text-base font-semibold">{lead.name || 'Sem nome'}</h2>
        <p className="text-sm text-muted-foreground">
          {leadContact(lead) || 'Sem contato'}
        </p>
        <Link
          href="/pipeline"
          className="inline-flex items-center gap-1 pt-1 text-xs text-primary hover:underline"
        >
          <KanbanSquare className="size-3.5" /> Ver no pipeline
        </Link>
      </header>
      <StageOwnerFields lead={lead} stages={stages} onMoveStage={requestMove} />
      <PhoneSection lead={lead} conversations={conversationsOfLead(lead, links.data ?? [])} />
      <PersonSection lead={lead} stages={stages} onOpenLead={onOpenLead} />
      <TagsSection lead={lead} />
      <DealSection lead={lead} stage={stage} />
      <FormAnswersSection lead={lead} />
      <OriginSection lead={lead} />
      <NotesSection lead={lead} />
      {dialog}
    </div>
  );
}
