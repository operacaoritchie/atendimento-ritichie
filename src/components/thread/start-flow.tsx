'use client';

import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useStartFlow } from '@/hooks/useFlows';
import { cn } from '@/lib/utils';

/** Põe a pessoa desta conversa em um fluxo que está no ar. O robô manda mensagem de verdade: por isso pede confirmação. */
export function StartFlowDialog({ accountId, conversationId, open, setOpen, onStarted }: { accountId: string; conversationId: string; open: boolean; setOpen: (open: boolean) => void; onStarted: () => void }) {
  const [picked, setPicked] = useState<string | null>(null);
  const { flows, start } = useStartFlow(accountId, conversationId, open);
  const list = flows.data ?? [];
  // Com um fluxo só, não há o que escolher.
  const flowId = list.find((f) => f.id === picked)?.id ?? (list.length === 1 ? list[0].id : null);

  return (
    <Dialog open={open} onOpenChange={(next) => !start.isPending && setOpen(next)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader className="text-left">
          <DialogTitle>Iniciar fluxo</DialogTitle>
          <DialogDescription>O robô assume a conversa e manda a primeira mensagem agora.</DialogDescription>
        </DialogHeader>
        {flows.isPending ? (
          <p className="flex items-center gap-2 py-3 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Carregando fluxos
          </p>
        ) : flows.isError ? (
          <div className="space-y-2 py-1 text-sm">
            <p role="alert">Não foi possível carregar os fluxos.</p>
            <Button variant="outline" size="sm" className="h-10" onClick={() => void flows.refetch()}>
              Tentar de novo
            </Button>
          </div>
        ) : list.length === 0 ? (
          <p className="py-3 text-sm text-muted-foreground">Nenhum fluxo no ar para esta conta.</p>
        ) : (
          <fieldset className="max-h-[45dvh] space-y-2 overflow-y-auto" disabled={start.isPending}>
            <legend className="sr-only">Qual fluxo</legend>
            {list.map((f) => (
              <label
                key={f.id}
                className={cn(
                  'flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50',
                  flowId === f.id ? 'border-primary bg-muted/50' : 'border-border hover:bg-muted/50',
                )}
              >
                <input type="radio" name="fluxo" className="size-4 flex-none accent-[var(--primary)]" checked={flowId === f.id} onChange={() => setPicked(f.id)} />
                <span className="min-w-0 break-words">{f.name}</span>
              </label>
            ))}
          </fieldset>
        )}
        <DialogFooter>
          <Button variant="ghost" className="h-11" onClick={() => setOpen(false)} disabled={start.isPending}>
            Cancelar
          </Button>
          <Button
            className="h-11"
            disabled={!flowId || start.isPending}
            onClick={() =>
              start.mutate(flowId!, {
                onSuccess: () => setOpen(false),
                onSettled: onStarted,
              })
            }
          >
            {start.isPending && <Loader2 className="size-4 animate-spin" aria-hidden />}
            {start.isPending ? 'Iniciando' : 'Iniciar fluxo'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
