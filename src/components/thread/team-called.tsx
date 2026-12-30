'use client';

import { BellRing } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useLeadConversations, useLeads, useUpdateLead } from '@/hooks/useCrm';
import { dealsOfConversation } from '@/lib/lead-conversations';
import { describeRadar, radarState } from '@/lib/radar';

/** O robô chamou a equipe e ninguém respondeu. Some sozinho com a resposta; o botão é para quem resolveu por outro caminho. */
export function TeamCalled({ accountId, conversationId }: { accountId: string; conversationId: string }) {
  const leads = useLeads();
  const links = useLeadConversations();
  const update = useUpdateLead();
  // O robô marca o negócio atual, que pode não ser o que guarda a conversa.
  const lead = dealsOfConversation(leads.data ?? [], links.data ?? [], accountId, conversationId).find((l) => l.team_called_at);
  const state = lead ? radarState(lead) : null;
  if (!lead || state?.kind !== 'called') return null;
  return (
    <div className="flex flex-none items-center justify-between gap-2 border-b border-[var(--chat-border)] bg-[var(--chat-warning-bg)] px-3 py-1 text-xs text-[var(--chat-warning-fg)]" role="status">
      <span className="flex min-w-0 items-center gap-1.5 font-medium">
        <BellRing className="size-4 flex-none" aria-hidden />
        <span className="truncate">{describeRadar(state)?.text}</span>
      </span>
      <Button variant="ghost" size="sm" className="h-9 flex-none" disabled={update.isPending} onClick={() => update.mutate({ id: lead.id, patch: { team_called_at: null } })}>
        Já atendi
      </Button>
    </div>
  );
}
