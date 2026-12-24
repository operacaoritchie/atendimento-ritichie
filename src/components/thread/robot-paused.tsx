'use client';

import { Bot } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useRobotPause } from '@/hooks/useFlows';

/** Alguém da equipe respondeu: os fluxos ficam quietos nesta conversa até a hora marcada. */
export function RobotPaused({ accountId, conversationId }: { accountId: string; conversationId: string }) {
  const { pausedUntil, resume } = useRobotPause(accountId, conversationId);
  if (!pausedUntil) return null;
  const until = new Date(pausedUntil).toLocaleString('pt-BR', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  return (
    <div className="flex flex-none items-center justify-between gap-2 border-b border-[var(--chat-border)] bg-[var(--chat-surface)] px-3 py-1 text-xs text-muted-foreground" role="status">
      <span className="flex min-w-0 items-center gap-1.5">
        <Bot className="size-4 flex-none" aria-hidden />
        <span className="truncate">Robô pausado até {until}</span>
      </span>
      <Button variant="ghost" size="sm" className="h-9 flex-none text-foreground" disabled={resume.isPending} onClick={() => resume.mutate()}>
        Devolver ao robô
      </Button>
    </div>
  );
}
