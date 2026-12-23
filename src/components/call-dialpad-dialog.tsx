'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Mic, MicOff, Phone, PhoneOff } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { BrowserCall } from '@/lib/calls/browser-call';
import { formatPhonePretty } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * Ligação de WhatsApp pelo número oficial, falada pelo próprio navegador.
 *
 *   1. Abre com o contato da conversa e já confere a permissão e o custo estimado.
 *   2. Sem permissão: explica a regra do WhatsApp, envia o pedido e espera a pessoa tocar em Permitir.
 *   3. Com permissão: pede o microfone, liga e mostra o andamento. A voz passa por `BrowserCall`.
 * Fechar a janela com a ligação em andamento desliga.
 */

interface PermissionAction {
  action_name: 'send_call_permission_request' | 'start_call';
  can_perform_action: boolean;
  limits?: { time_period: string; max_allowed: number; current_usage: number }[];
}

interface PermissionResponse {
  permission?: { status?: string };
  actions?: PermissionAction[];
  error?: { message?: string };
}

interface EstimateResponse {
  destinationCountry?: string;
  perMinuteUsd?: number;
}

interface LiveCall {
  status: 'ringing' | 'answered' | 'ended' | 'failed';
  answeredAt?: string;
  endReason?: 'hangup' | 'no_answer' | 'rejected' | 'error';
  durationSeconds?: number;
}

type DialState =
  | 'idle'
  | 'checking'
  | 'ready'
  | 'need_permission'
  | 'request_sent'
  | 'placing'
  | 'in_call';

const END_REASON_LABEL: Record<string, string> = {
  hangup: 'Ligação encerrada',
  no_answer: 'Sem resposta',
  rejected: 'A ligação foi recusada ou não completou',
  error: 'A ligação falhou',
};

const DEFAULT_PROMPT_BODY = 'Gostaríamos de ligar para você sobre o seu contato. Toque em Permitir para aceitar.';

/** "1 of 2 left this week" style summary for the consent-prompt budget. */
function promptBudget(perms: PermissionResponse | null): string | null {
  const limits = perms?.actions?.find(
    (a) => a.action_name === 'send_call_permission_request',
  )?.limits;
  if (!limits?.length) return null;
  const parts = limits
    .filter((l) => typeof l.max_allowed === 'number' && typeof l.current_usage === 'number')
    .map((l) => {
      const left = Math.max(0, l.max_allowed - l.current_usage);
      const period =
        String(l.time_period || '').toLowerCase().includes('week') ||
        String(l.time_period || '').includes('7')
          ? 'esta semana'
          : 'hoje';
      return `restam ${left} de ${l.max_allowed} ${period}`;
    });
  return parts.length ? `Limite de pedidos: ${parts.join(' · ')}.` : null;
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await r.json().catch((): null => null)) as (T & { error?: { message?: string } | string }) | null;
  if (!r.ok || !data) {
    const message = typeof data?.error === 'string' ? data.error : data?.error?.message;
    throw new Error(message || 'Não foi possível fazer a ligação');
  }
  return data;
}

export function CallDialpadDialog({
  accountId,
  initialTo,
  onClose,
}: {
  accountId: string;
  /** Prefilled destination (the conversation contact); checked immediately. */
  initialTo: string;
  onClose: () => void;
}) {
  const [to, setTo] = useState(initialTo);
  const [body, setBody] = useState(DEFAULT_PROMPT_BODY);
  const [estimate, setEstimate] = useState<{ perMinuteUsd: number; country?: string } | null>(
    null,
  );
  const [perms, setPerms] = useState<PermissionResponse | null>(null);
  const [state, setState] = useState<DialState>('idle');
  const [busy, setBusy] = useState(false);

  const voice = useRef<BrowserCall | null>(null);
  const [muted, setMuted] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);

  const [callId, setCallId] = useState<string | null>(null);
  const [liveCall, setLiveCall] = useState<LiveCall | null>(null);
  const [elapsed, setElapsed] = useState(0);

  const stopVoice = useCallback(async (hangup: boolean) => {
    const current = voice.current;
    voice.current = null;
    setMuted(false);
    setReconnecting(false);
    await current?.stop(hangup);
  }, []);

  // Fechou a janela ou saiu da página: desliga.
  useEffect(() => () => void voice.current?.stop(true), []);

  /**
   * Permission probe. Returns true when start_call is allowed, false when a
   * prompt is needed, or throws with the server's reason (e.g. Meta 138013
   * "Business-initiated calling is not available"). Silent callers (the
   * request_sent poller) swallow the throw.
   */
  const probePermission = useCallback(async (): Promise<boolean> => {
    const r = await fetch(
      `/api/whatsapp/call-permissions?accountId=${encodeURIComponent(accountId)}&to=${encodeURIComponent(to)}`,
      { cache: 'no-store' },
    );
    const p = (await r.json().catch((): null => null)) as PermissionResponse | null;
    if (!r.ok || !p) {
      const raw = p?.error?.message || '';
      if (/business-initiated calling is not available|138013/i.test(raw)) {
        throw new Error(
          'Ligações de saída não estão disponíveis neste número. A Meta não permite ligações iniciadas por empresas a partir de números dos EUA, CA, EG, VN ou NG. Receber ligações continua funcionando.',
        );
      }
      if (/calling (api )?not enabled|138000/i.test(raw)) {
        throw new Error('As ligações deste número ainda não foram ativadas na Zernio.');
      }
      throw new Error(raw || 'Não foi possível verificar a permissão de ligação. Tente de novo.');
    }
    setPerms(p);
    return !!p.actions?.find((a) => a.action_name === 'start_call')?.can_perform_action;
  }, [accountId, to]);

  const check = useCallback(async () => {
    setState('checking');
    setBusy(true);
    setEstimate(null);
    try {
      // Best-effort cost estimate; never hard-fails the permission check.
      const ests = (await fetch(
        `/api/whatsapp/calls/estimate?accountId=${encodeURIComponent(accountId)}&to=${encodeURIComponent(to)}&minutes=1`,
        { cache: 'no-store' },
      )
        .then((r) => r.json())
        .catch((): null => null)) as EstimateResponse | null;
      if (typeof ests?.perMinuteUsd === 'number') {
        setEstimate({ perMinuteUsd: ests.perMinuteUsd, country: ests.destinationCountry });
      }

      const canStart = await probePermission();
      setState(canStart ? 'ready' : 'need_permission');
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'A verificação de permissão falhou');
      setState('idle');
    } finally {
      setBusy(false);
    }
  }, [accountId, to, probePermission]);

  // Auto-check on open (the dialog always opens prefilled from the thread).
  const autoChecked = useRef(false);
  useEffect(() => {
    if (!autoChecked.current) {
      autoChecked.current = true;
      void check();
    }
  }, [check]);

  // After sending the consent prompt, poll until the contact taps Allow
  // (every 4s, up to ~3 minutes) so the user never has to click "Verificar agora".
  useEffect(() => {
    if (state !== 'request_sent') return;
    let ticks = 0;
    const t = setInterval(() => {
      void (async () => {
        ticks += 1;
        const canStart = await probePermission().catch((): false => false); // silent while polling
        if (canStart) {
          toast.success('Permissão concedida, você já pode ligar');
          setState('ready');
        } else if (ticks > 45) {
          clearInterval(t); // stop after ~3min; the manual button still works
        }
      })();
    }, 4000);
    return () => clearInterval(t);
  }, [state, probePermission]);

  // Live call polling: keep the dialog informative until the call ends.
  useEffect(() => {
    if (state !== 'in_call' || !callId) return;
    const t = setInterval(() => {
      void (async () => {
        try {
          const r = await fetch(
            `/api/whatsapp/calls/${encodeURIComponent(callId)}?accountId=${encodeURIComponent(accountId)}`,
            { cache: 'no-store' },
          );
          const d = (await r.json().catch((): null => null)) as { call?: LiveCall } | null;
          if (d?.call) {
            const next = d.call;
            // A voz conecta antes de a Zernio atualizar o registro: não volta de "atendida" para "chamando".
            setLiveCall((prev) => (prev?.status === 'answered' && next.status === 'ringing' ? prev : next));
            if (next.status === 'ended' || next.status === 'failed') {
              clearInterval(t);
              void stopVoice(false);
            }
          }
        } catch {
          /* transient; keep polling */
        }
      })();
    }, 2000);
    return () => clearInterval(t);
  }, [state, callId, accountId, stopVoice]);

  // Local duration ticker while connected.
  useEffect(() => {
    if (
      state !== 'in_call' ||
      !liveCall?.answeredAt ||
      liveCall.status === 'ended' ||
      liveCall.status === 'failed'
    ) {
      return;
    }
    const start = new Date(liveCall.answeredAt).getTime();
    const t = setInterval(
      () => setElapsed(Math.max(0, Math.floor((Date.now() - start) / 1000))),
      1000,
    );
    return () => clearInterval(t);
  }, [state, liveCall?.answeredAt, liveCall?.status]);

  const requestPermission = async () => {
    setBusy(true);
    try {
      const r = await fetch('/api/whatsapp/calls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send_call_permission_request',
          accountId,
          to,
          bodyText: body || DEFAULT_PROMPT_BODY,
        }),
      });
      const data = (await r.json().catch((): null => null)) as {
        error?: { message?: string } | string;
      } | null;
      if (!r.ok) {
        const raw = String(
          (typeof data?.error === 'string' ? data.error : data?.error?.message) ??
            'Não foi possível enviar',
        );
        // Most common rejection: no open 24h service window with this contact.
        if (/re-?engagement|24 hours|131047/i.test(raw)) {
          throw new Error(
            "Este contato não enviou mensagem para o seu número de WhatsApp nas últimas 24 horas, então o pedido não pode ser entregue. Peça para ele enviar qualquer mensagem primeiro e envie o pedido de novo.",
          );
        }
        throw new Error(raw);
      }
      toast.success('Pedido de permissão enviado');
      setState('request_sent');
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Não foi possível enviar');
    } finally {
      setBusy(false);
    }
  };

  /** Microfone primeiro: sem ele a ligação nem é feita, e ninguém atende um telefone mudo. */
  const placeCall = async () => {
    setState('placing');
    setBusy(true);
    try {
      const session = postJson<{ topic: string; mediaUrl: string }>('/api/whatsapp/calls/browser-session', {});
      session.catch(() => {}); // o erro aparece no `await` abaixo
      voice.current = await BrowserCall.start(
        session.then((x) => x.topic),
        {
          onState: (next) => {
            setReconnecting(next === 'reconnecting');
            if (next === 'connected') {
              setLiveCall((prev) =>
                prev?.status === 'answered' ? prev : { status: 'answered', answeredAt: new Date().toISOString() },
              );
            } else if (next === 'ended') {
              setLiveCall((prev) => (prev?.status === 'ended' ? prev : { ...prev, status: 'ended' }));
              void stopVoice(false);
            }
          },
        },
      );
      const data = await postJson<{ callId?: string }>('/api/whatsapp/calls', {
        accountId,
        to,
        forwardTo: (await session).mediaUrl,
        recordOverride: false,
      });
      setCallId(data.callId ?? null);
      setLiveCall({ status: 'ringing' });
      setElapsed(0);
      setState('in_call');
    } catch (e: unknown) {
      await stopVoice(false);
      toast.error(e instanceof Error ? e.message : 'Não foi possível fazer a ligação');
      setState('ready');
    } finally {
      setBusy(false);
    }
  };

  const hangUp = () => {
    void stopVoice(true);
    // Pela operadora também: enquanto chama ainda não existe conexão de voz para avisar.
    if (callId) {
      void postJson(`/api/whatsapp/calls/${encodeURIComponent(callId)}/end?accountId=${encodeURIComponent(accountId)}`, {}).catch(
        () => {},
      );
    }
    setLiveCall((prev) => ({ ...prev, status: 'ended', endReason: 'hangup' }));
  };

  const budget = promptBudget(perms);
  const connected = liveCall?.status === 'answered';
  const done = liveCall?.status === 'ended' || liveCall?.status === 'failed';
  const mmss = `${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`;

  const live = state === 'placing' || (state === 'in_call' && !done);

  return (
    <Dialog open onOpenChange={(o) => !o && !live && onClose()}>
      {/* Em ligação, só o botão Desligar fecha: um toque fora não pode derrubar a conversa. */}
      <DialogContent className="sm:max-w-md" showCloseButton={!live}>
        <DialogHeader>
          <DialogTitle>
            {state === 'in_call'
              ? done
                ? 'Ligação finalizada'
                : connected
                  ? 'Em ligação'
                  : 'Ligando…'
              : 'Nova ligação'}
          </DialogTitle>
        </DialogHeader>

        {state === 'in_call' ? (
          /* Live call view */
          <div className="flex flex-col items-center gap-3 py-4">
            <div
              className={cn(
                'flex size-14 items-center justify-center rounded-full',
                done
                  ? 'bg-muted'
                  : connected
                    ? 'bg-[var(--chat-presence)]/15'
                    : 'bg-[var(--chat-warning-bg)]',
              )}
            >
              {done ? (
                <PhoneOff className="size-6 text-muted-foreground" />
              ) : connected ? (
                <CheckCircle2 className="size-6 text-[var(--chat-presence)]" />
              ) : (
                <Phone className="size-6 animate-pulse text-[var(--chat-warning-fg)]" />
              )}
            </div>
            <div className="text-center">
              <div className="text-sm font-medium">{formatPhonePretty(to)}</div>
              <div className="mt-1 text-sm text-muted-foreground">
                {done
                  ? `${END_REASON_LABEL[liveCall?.endReason || ''] || 'Encerrada'}${
                      typeof liveCall?.durationSeconds === 'number'
                        ? ` · ${liveCall.durationSeconds}s`
                        : ''
                    }`
                  : connected
                    ? reconnecting
                      ? 'Reconectando…'
                      : `Conectada · ${mmss}`
                    : 'Chamando no WhatsApp do contato…'}
              </div>
              {!done && !connected && (
                <p className="mt-1 text-xs text-muted-foreground">
                  Quando a pessoa atender, fale normalmente: a voz passa por este aparelho. Use fone para não dar eco.
                </p>
              )}
            </div>
          </div>
        ) : (
          /* Pre-call view */
          <div className="space-y-3">
            <Input
              aria-label="Número de telefone"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder="+5511999999999"
              type="tel"
              className="bg-[var(--chat-surface)]"
              disabled={state === 'request_sent'}
            />
            {state === 'need_permission' && (
              <>
                <div className="space-y-1.5 rounded-lg border border-[var(--chat-border)] bg-muted/40 p-3 text-xs text-muted-foreground">
                  <p className="font-medium text-foreground">
                    O WhatsApp exige a permissão deste contato antes de uma empresa ligar
                    para ele.
                  </p>
                  <ol className="list-decimal space-y-0.5 pl-4">
                    <li>
                      Envie um pedido de permissão (a mensagem abaixo aparece no WhatsApp dele).
                    </li>
                    <li>
                      Ele toca em <span className="font-medium">Permitir</span> no celular.
                    </li>
                    <li>Esta janela libera a ligação automaticamente.</li>
                  </ol>
                  <p>
                    O contato precisa ter enviado mensagem para o seu número nas últimas 24 horas, e
                    o WhatsApp permite 1 pedido por contato por dia (2 por semana).
                    {budget ? ` ${budget}` : ''}
                  </p>
                </div>
                <Textarea
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  aria-label="Mensagem do pedido de permissão"
                  className="bg-[var(--chat-surface)]"
                />
              </>
            )}
            {state === 'request_sent' && (
              <div className="space-y-1 rounded-lg border border-[var(--chat-presence)]/30 bg-[var(--chat-presence)]/10 p-3 text-xs">
                <p className="font-medium">Pedido de permissão enviado.</p>
                <p className="text-muted-foreground">
                  Aguardando {to || 'o contato'} tocar em{' '}
                  <span className="font-medium">Permitir</span> no WhatsApp. Esta janela atualiza
                  sozinha assim que ele tocar.
                </p>
              </div>
            )}
            {state === 'ready' && (
              <div className="space-y-3">
                {estimate && (
                  <p className="text-xs text-muted-foreground">
                    Estimativa: ~${estimate.perMinuteUsd.toFixed(4)}/min no total (
                    {estimate.country ?? 'país desconhecido'}), incluindo a tarifa da Meta cobrada
                    direto na sua conta de WhatsApp.
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  Você fala por este aparelho e o contato vê o número oficial da empresa. A ligação não é gravada.
                </p>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          {!live && (
            <Button variant="ghost" onClick={onClose}>
              {state === 'in_call' ? 'Fechar' : 'Cancelar'}
            </Button>
          )}
          {state === 'idle' || state === 'checking' ? (
            <Button onClick={() => void check()} disabled={!to || busy}>
              {busy ? 'Verificando…' : 'Verificar permissão'}
            </Button>
          ) : state === 'need_permission' ? (
            <Button onClick={() => void requestPermission()} disabled={busy}>
              {busy ? 'Enviando…' : 'Enviar pedido de permissão de ligação'}
            </Button>
          ) : state === 'request_sent' ? (
            <Button onClick={() => void check()} disabled={busy} variant="outline">
              {busy ? 'Verificando…' : 'Verificar agora'}
            </Button>
          ) : state === 'ready' || state === 'placing' ? (
            <Button
              onClick={() => void placeCall()}
              disabled={busy}
            >
              {state === 'placing' || busy ? 'Ligando…' : 'Ligar agora'}
            </Button>
          ) : state === 'in_call' && done ? (
            <Button
              variant="outline"
              onClick={() => {
                setState('ready');
                setLiveCall(null);
                setCallId(null);
              }}
            >
              Ligar de novo
            </Button>
          ) : (
            <>
              <Button
                variant="outline"
                aria-pressed={muted}
                onClick={() => {
                  voice.current?.setMuted(!muted);
                  setMuted(!muted);
                }}
              >
                {muted ? <MicOff className="size-4" /> : <Mic className="size-4" />}
                {muted ? 'Ativar microfone' : 'Silenciar'}
              </Button>
              <Button variant="destructive" onClick={hangUp}>
                <PhoneOff className="size-4" />
                Desligar
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
