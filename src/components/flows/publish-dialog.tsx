'use client';

import { AlertTriangle, CircleX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { FlowIssue } from '@/lib/flows/validate';

/** Última conferência: erro impede, aviso só pede atenção. */
export function PublishDialog({ issues, live, pending, onPublish, onGoTo, onClose }: { issues: FlowIssue[]; live: boolean; pending: boolean; onPublish: () => void; onGoTo: (nodeId: string) => void; onClose: () => void }) {
  const errors = issues.filter((i) => i.level === 'error');
  const blocked = errors.length > 0;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{blocked ? 'Falta resolver antes de publicar' : live ? 'Publicar as mudanças?' : 'Colocar este fluxo no ar?'}</DialogTitle>
          <DialogDescription>
            {blocked
              ? 'Toque em um item para abrir o bloco.'
              : live
                ? 'Quem entrar a partir de agora segue o desenho novo. Quem está no meio termina no antigo.'
                : 'A partir de agora ele responde a pessoas de verdade.'}
          </DialogDescription>
        </DialogHeader>
        {issues.length > 0 && (
          <ul className="max-h-[45vh] space-y-1.5 overflow-y-auto">
            {[...errors, ...issues.filter((i) => i.level === 'warning')].map((i, k) => (
              <li key={k}>
                <button
                  type="button"
                  disabled={!i.nodeId}
                  onClick={() => i.nodeId && onGoTo(i.nodeId)}
                  className="flex min-h-11 w-full items-center gap-2.5 rounded-lg border border-[var(--chat-border)] px-3 py-2 text-left text-sm enabled:hover:bg-muted"
                >
                  {i.level === 'error' ? <CircleX className="size-4 flex-none text-destructive" aria-label="Erro" /> : <AlertTriangle className="size-4 flex-none text-[var(--chat-warning-fg)]" aria-label="Aviso" />}
                  {i.message}
                </button>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button variant="outline" className="h-11" onClick={onClose}>
            {blocked ? 'Voltar ao editor' : 'Cancelar'}
          </Button>
          {!blocked && (
            <Button className="h-11" disabled={pending} onClick={onPublish}>
              {pending ? 'Publicando…' : issues.length ? 'Publicar mesmo assim' : 'Publicar'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
