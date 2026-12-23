'use client';

import { Mic, MicOff, Phone, PhoneOff } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAccounts } from '@/hooks/useAccounts';
import { useMe } from '@/hooks/useCrm';
import { BrowserCall } from '@/lib/calls/browser-call';
import { runSelfTest, type SelfTestResult } from '@/lib/calls/self-test';

type Session = { topic: string; mediaUrl: string };
type Phase = 'idle' | 'calling' | 'talking' | 'ended';

function messageOf(data: unknown, fallback: string): string {
  const error = (data as { error?: { message?: string } | string } | null)?.error;
  return (typeof error === 'string' ? error : error?.message) || fallback;
}

async function api<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    cache: 'no-store',
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const data = (await res.json().catch((): null => null)) as T | null;
  if (!res.ok || !data) throw new Error(messageOf(data, `Falhou (${res.status}).`));
  return data;
}

/** Página de teste da ligação falada pelo navegador. Só administrador; não aparece em nenhum menu. */
export default function CallTestPage() {
  const { data: me } = useMe();
  if (!me) return null;
  if (me.role !== 'admin') return <p className="p-6 text-sm">Esta página de teste é só para administradores.</p>;
  return (
    <main className="mx-auto h-full w-full max-w-lg space-y-6 overflow-y-auto p-4">
      <h1 className="text-lg font-semibold">Teste de ligação pelo CRM</h1>
      <SelfTestCard />
      <RealCallCard />
    </main>
  );
}

function SelfTestCard() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SelfTestResult | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setResult(null);
    setProblem(null);
    try {
      setResult(await runSelfTest(await api<Session>('/api/whatsapp/calls/browser-session', {})));
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'O ensaio falhou.');
    } finally {
      setBusy(false);
    }
  };

  const passed = !!result && result.toAgentMs !== null && result.toCustomerMs !== null;
  return (
    <section className="space-y-3 rounded-lg border p-4">
      <h2 className="font-medium">1. Ensaio, sem ligar para ninguém</h2>
      <p className="text-sm text-muted-foreground">Dura 8 segundos e toca um apito. Não usa o microfone e não custa nada na Zernio.</p>
      <Button onClick={() => void run()} disabled={busy}>
        {busy ? 'Ensaiando…' : 'Fazer o ensaio'}
      </Button>
      {result && (
        <div role="status" id="resultado-ensaio" className="space-y-1 text-sm">
          <p className="font-medium">{passed ? 'O som passou nos dois sentidos.' : 'O som não passou nos dois sentidos.'}</p>
          <p>Cliente para o CRM: {result.toAgent} pacotes, atraso {result.toAgentMs ?? '?'} ms</p>
          <p>CRM para o cliente: {result.toCustomer} pacotes, atraso {result.toCustomerMs ?? '?'} ms</p>
        </div>
      )}
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
    </section>
  );
}

function RealCallCard() {
  const { accounts } = useAccounts();
  const accountId = accounts?.find((a) => a.platform === 'whatsapp')?._id;
  const [to, setTo] = useState('');
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [muted, setMuted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const call = useRef<BrowserCall | null>(null);

  const digits = to.replace(/\D/g, '');
  const phone = digits.length === 10 || digits.length === 11 ? `+55${digits}` : `+${digits}`;
  const ready = !!accountId && digits.length >= 10;

  const finish = useCallback(async (hangup: boolean) => {
    const current = call.current;
    call.current = null;
    setPhase('ended');
    setMuted(false);
    await current?.stop(hangup);
  }, []);

  useEffect(() => () => void call.current?.stop(), []);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setNote(null);
    try {
      await action();
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'Algo deu errado.');
    } finally {
      setBusy(false);
    }
  };

  const check = () =>
    run(async () => {
      const query = new URLSearchParams({ accountId: accountId!, to: phone });
      const data = await api<{ actions?: { action_name: string; can_perform_action: boolean }[] }>(
        `/api/whatsapp/call-permissions?${query}`,
      );
      const can = !!data.actions?.find((a) => a.action_name === 'start_call')?.can_perform_action;
      setAllowed(can);
      setNote(can ? 'Este contato já autorizou ligações.' : 'Este contato ainda não autorizou ligações.');
    });

  const ask = () =>
    run(async () => {
      await api('/api/whatsapp/calls', {
        action: 'send_call_permission_request',
        accountId,
        to: phone,
        bodyText: 'Gostaríamos de ligar para você sobre o seu contato. Toque em Permitir para aceitar.',
      });
      setNote('Pedido enviado. Depois que a pessoa tocar em Permitir, toque em Verificar permissão.');
    });

  const place = () =>
    run(async () => {
      const session = await api<Session>('/api/whatsapp/calls/browser-session', {});
      const current = await BrowserCall.start(session.topic, {
        onState: (state) => {
          if (state === 'connected') setPhase('talking');
          else if (state === 'ended') void finish(false);
        },
      });
      call.current = current;
      setPhase('calling');
      try {
        await api('/api/whatsapp/calls', { accountId, to: phone, forwardTo: session.mediaUrl, recordOverride: false });
      } catch (err) {
        await finish(false);
        throw err;
      }
    });

  const live = phase === 'calling' || phase === 'talking';
  return (
    <section className="space-y-3 rounded-lg border p-4">
      <h2 className="font-medium">2. Ligação de verdade</h2>
      <div className="space-y-1">
        <Label htmlFor="numero">WhatsApp de quem vai receber, com DDD</Label>
        <Input
          id="numero"
          inputMode="tel"
          value={to}
          disabled={live}
          onChange={(e) => {
            setTo(e.target.value);
            setAllowed(null);
          }}
        />
      </div>
      {live ? (
        <div className="space-y-3">
          <p role="status" className="text-sm font-medium">{phase === 'talking' ? 'Em ligação. Pode falar.' : 'Chamando…'}</p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              aria-pressed={muted}
              onClick={() => {
                call.current?.setMuted(!muted);
                setMuted(!muted);
              }}
            >
              {muted ? <MicOff className="size-4" /> : <Mic className="size-4" />}
              {muted ? 'Ativar microfone' : 'Silenciar'}
            </Button>
            <Button variant="destructive" onClick={() => void finish(true)}>
              <PhoneOff className="size-4" />
              Desligar
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={!ready || busy} onClick={() => void check()}>Verificar permissão</Button>
          {allowed === false && (
            <Button variant="outline" disabled={busy} onClick={() => void ask()}>Pedir permissão</Button>
          )}
          <Button disabled={!ready || busy || !allowed} onClick={() => void place()}>
            <Phone className="size-4" />
            Ligar
          </Button>
        </div>
      )}
      {phase === 'ended' && <p role="status" className="text-sm">Ligação encerrada.</p>}
      {note && <p role="status" className="text-sm text-muted-foreground">{note}</p>}
    </section>
  );
}
