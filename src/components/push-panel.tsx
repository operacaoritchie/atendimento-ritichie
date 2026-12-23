'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  disablePush,
  enablePush,
  getPushSupport,
  sendTestPush,
  syncPush,
  type PushStatus,
  type PushSupport,
} from '@/lib/push-client';

/** Integrações: ligar as notificações neste aparelho (celular ou computador). Cada aparelho liga o seu. */
export function PushPanel() {
  const [support, setSupport] = useState<PushSupport | null>(null);
  const [status, setStatus] = useState<PushStatus | null>(null);
  /** Fica na tela (o aviso flutuante some): é o que a pessoa mostra em um print quando algo falha. */
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const s = getPushSupport();
    setSupport(s);
    setStatus(await syncPush());
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = async (fn: () => Promise<void>, ok: string) => {
    setBusy(true);
    setProblem(null);
    try {
      await fn();
      toast.success(ok);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Algo deu errado';
      setProblem(message);
      toast.error(message);
    } finally {
      setBusy(false);
      void refresh();
    }
  };

  const active = status === 'on' || status === 'unsaved';

  return (
    <section className="mt-8" id="notificacoes">
      <h2 className="text-sm font-semibold">Notificações neste aparelho</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Avisa quando um lead escreve no WhatsApp, mesmo com o CRM fechado. Ligue em cada aparelho que quiser receber.
      </p>

      <div className="mt-3 space-y-3 rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface)] p-4 text-sm">
        {!support || (support.supported && !support.needsInstall && !status) ? (
          <p className="text-muted-foreground">Verificando…</p>
        ) : support.needsInstall ? (
          <div className="space-y-1">
            <p className="font-medium">Instale o Zerncrm na Tela de Início</p>
            <p className="text-xs text-muted-foreground">
              No iPhone as notificações só funcionam no app instalado. No Safari, toque em Compartilhar, depois em
              “Adicionar à Tela de Início”, abra o app novo e volte aqui.
            </p>
          </div>
        ) : !support.supported ? (
          <p className="text-muted-foreground">
            Este navegador não suporta notificações. No iPhone use o Safari (iOS 16.4 ou mais novo) com o app instalado.
          </p>
        ) : (
          <>
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="font-medium">{status === 'on'
                    ? 'Ligadas neste aparelho'
                    : status === 'unsaved'
                      ? 'Ligadas aqui, mas não registradas no servidor'
                      : 'Desligadas neste aparelho'}</p>
                {typeof Notification !== 'undefined' && Notification.permission === 'denied' && (
                  <p className="text-xs text-destructive">Bloqueadas nas configurações do aparelho ou do navegador.</p>
                )}
              </div>
              {active ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void run(disablePush, 'Notificações desligadas')}
                >
                  Desligar
                </Button>
              ) : (
                <Button size="sm" disabled={busy} onClick={() => void run(enablePush, 'Notificações ligadas')}>
                  Ligar notificações
                </Button>
              )}
            </div>
            {status === 'unsaved' && (
              <div className="space-y-2">
                <p className="text-xs text-destructive">
                  Neste estado as notificações não chegam. Confira a internet e tente registrar de novo.
                </p>
                <Button size="sm" disabled={busy} onClick={() => void run(enablePush, 'Aparelho registrado')}>
                  Registrar de novo
                </Button>
              </div>
            )}
            {problem && (
              <p role="alert" className="text-xs text-destructive">
                {problem}
              </p>
            )}
            {status === 'on' && (
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => void run(sendTestPush, 'Teste enviado')}
              >
                Enviar notificação de teste
              </Button>
            )}
          </>
        )}
      </div>
    </section>
  );
}
