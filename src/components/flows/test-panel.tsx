'use client';

import { useEffect, useRef, useState } from 'react';
import { Bot, ExternalLink, FastForward, List, RotateCcw, Send, Smartphone, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { FlowContext } from '@/hooks/useFlows';
import { askInTest, usd } from '@/lib/agent/settings';
import type { AgentLine, AgentTurn } from '@/lib/agent/types';
import { typingMs } from '@/lib/agent/typing';
import { LIST_BUTTON } from '@/lib/flows/message';
import { simArrive, simSay, simWait, startSim, type SimState } from '@/lib/flows/simulate';
import { startsByComment, type FlowGraph } from '@/lib/flows/types';
import { cn } from '@/lib/utils';

/** Conversa de mentira com o fluxo que está na tela. Nada sai do navegador. */
export function TestPanel({ flow, ctx, onVisited, onClose }: { flow: FlowGraph; ctx: FlowContext; onVisited: (ids: string[]) => void; onClose: () => void }) {
  const trigger = flow.nodes.find((n) => n.type === 'trigger')?.data;
  const kind = startsByComment(trigger?.trigger) ? 'comment' : 'message';
  const hasAgent = flow.nodes.some((n) => n.type === 'agent');
  const live = trigger?.trigger === 'live';
  const hasAd = flow.nodes.some((n) => n.type === 'trigger' && n.data.trigger === 'ad');
  const [viaAd, setViaAd] = useState(trigger?.trigger === 'ad');
  const fromAd = hasAd && viaAd;
  const account = ctx.accounts.find((a) => a._id === trigger?.accountId);
  const platform = account?.platform === 'whatsapp' ? 'whatsapp' : 'instagram';
  const fresh = () => startSim(platform, trigger?.accountId ?? '');
  const [sim, setSim] = useState<SimState>(fresh);
  const [text, setText] = useState(trigger?.keywords?.[0]?.value ?? 'Oi');
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState(0);
  /** O que a pessoa acabou de escrever, enquanto a resposta não chega. */
  const [pending, setPending] = useState<string | null>(null);
  const names = { ...ctx.names, agent: (turn: AgentTurn, said: AgentLine[]) => askInTest(turn, said, flow.id) };
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Com chaves: no Chrome novo o scrollIntoView devolve uma promessa, e o React a trataria como limpeza.
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [sim.lines.length, shown, pending]);

  // Com o agente, as mensagens aparecem uma a uma, no ritmo de quem digita.
  const lines = hasAgent ? sim.lines.slice(0, shown) : sim.lines;
  const typing = hasAgent && (busy || shown < sim.lines.length);
  useEffect(() => {
    if (!hasAgent || shown >= sim.lines.length) return;
    const next = sim.lines[shown];
    // A primeira depois de a pessoa escrever sai mais rápido: a espera pela IA já fez esse papel.
    const wait = next.from !== 'robot' ? 0 : sim.lines[shown - 1]?.from === 'robot' ? typingMs(next.message.text ?? '') : 800;
    const timer = setTimeout(() => setShown((n) => n + 1), wait);
    return () => clearTimeout(timer);
  }, [hasAgent, shown, sim.lines]);

  // Depois do comentário a conversa segue no Direct.
  const commenting = kind !== 'message' && !fromAd && sim.lines.length === 0;
  async function run(step: (s: SimState) => Promise<SimState>) {
    setBusy(true);
    try {
      const next = await step(sim);
      setSim(next);
      onVisited(next.visited);
    } finally {
      setBusy(false);
      setPending(null);
    }
  }
  const say = (t: string, payload?: string) => {
    if (hasAgent) setPending(t);
    return run((s) => simSay(flow, s, { text: t, payload, kind: commenting ? 'comment' : 'message', live, ad: fromAd && s.lines.length === 0 }, names));
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-start justify-between gap-2 p-4 pb-3">
        <div>
          <h2 className="text-base font-bold">Testar</h2>
          <p className="mt-1 text-[13px] leading-normal text-muted-foreground">Escreva como se fosse a pessoa. {hasAgent ? 'Nada é enviado a ninguém. Cada resposta do agente usa créditos da IA.' : 'Nada é enviado nem gravado.'}</p>
        </div>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="Fechar o teste" className="-mt-1 -mr-2 size-11">
          <X className="size-4" />
        </Button>
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto border-y border-[var(--chat-border)] bg-[var(--chat-canvas)] p-3" role="log" aria-live="polite">
        {sim.lines.length === 0 && !pending && (
          <p className="py-6 text-center text-[13px] text-muted-foreground">
            {fromAd ? 'A pessoa tocou no anúncio e vai escrever.' : commenting ? `A pessoa vai comentar em ${live ? 'uma live' : 'um post'}.` : `A pessoa vai escrever no ${platform === 'whatsapp' ? 'WhatsApp' : 'Direct'}.`}
          </p>
        )}
        {lines.map((l, i) =>
          l.from === 'note' ? (
            <p key={i} className="mx-auto w-fit max-w-[90%] rounded-md bg-muted px-2.5 py-1 text-center text-xs text-muted-foreground">
              {l.text}
            </p>
          ) : l.from === 'robot' ? (
            <div key={i} className="max-w-[85%] space-y-1.5">
              {l.agent && !(lines[i - 1]?.from === 'robot') && (
                <p className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
                  <Bot className="size-3.5" aria-hidden /> Agente de IA
                </p>
              )}
              {l.public && <p className="text-xs text-muted-foreground">Resposta no comentário</p>}
              <div className="w-fit rounded-xl rounded-bl-sm border border-[var(--chat-border)] bg-[var(--chat-surface)] px-3 py-2 text-sm whitespace-pre-wrap">
                {l.message.mediaUrl && <span className="block text-xs text-muted-foreground">{{ image: 'Imagem', video: 'Vídeo', audio: 'Áudio', file: 'PDF' }[l.message.mediaType ?? 'image']}</span>}
                {l.message.text}
              </div>
              {l.message.as === 'list' && (
                <p className="flex items-center gap-1.5 px-1 text-[13px] text-muted-foreground">
                  <List className="size-3.5" aria-hidden /> No WhatsApp, abre ao tocar em “{LIST_BUTTON}”
                </p>
              )}
              <div className={cn('flex flex-wrap gap-1.5', l.message.as === 'list' && 'flex-col items-start')}>
                {[...(l.message.buttons ?? []), ...(l.message.quickReplies ?? [])].map((b, j) =>
                  'url' in b && b.url ? (
                    <span key={j} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-[var(--chat-border)] bg-[var(--chat-surface)] px-3 text-sm">
                      {b.title} <ExternalLink className="size-3.5" aria-label="abre um link" />
                    </span>
                  ) : (
                    <Button key={j} variant="outline" size="sm" className="h-9" disabled={busy || typing} onClick={() => void say(b.title, b.payload)}>
                      {b.title}
                    </Button>
                  ),
                )}
              </div>
            </div>
          ) : (
            <div key={i} className="ml-auto w-fit max-w-[85%] text-right">
              {l.from === 'person' && l.ad && <p className="mb-1 text-xs text-muted-foreground">Veio do anúncio</p>}
              {l.from === 'comment' && <p className="mb-1 text-xs text-muted-foreground">{l.live ? 'Comentou na live' : 'Comentou'}</p>}
              <div className="rounded-xl rounded-br-sm bg-[var(--chat-bubble-outgoing)] px-3 py-2 text-left text-sm">{l.text}</div>
            </div>
          ),
        )}
        {pending && <div className="ml-auto w-fit max-w-[85%] rounded-xl rounded-br-sm bg-[var(--chat-bubble-outgoing)] px-3 py-2 text-left text-sm">{pending}</div>}
        {typing && (
          <p className="flex w-fit items-center gap-1 rounded-xl rounded-bl-sm border border-[var(--chat-border)] bg-[var(--chat-surface)] px-3 py-3">
            <span className="sr-only">digitando…</span>
            {[0, 150, 300].map((ms) => (
              <span key={ms} className="size-1.5 rounded-full bg-muted-foreground motion-safe:animate-bounce" style={{ animationDelay: `${ms}ms` }} aria-hidden />
            ))}
          </p>
        )}
        <div ref={end} />
      </div>
      <div className="space-y-2 p-3">
        {hasAd && sim.lines.length === 0 && (
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={viaAd} onChange={(e) => setViaAd(e.target.checked)} />
            A pessoa veio de um anúncio
          </label>
        )}
        {sim.person.platform === 'instagram' && flow.nodes.some((n) => n.type === 'condition' && n.data.conditions?.some((c) => c.field === 'follows')) && (
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={sim.follows} onChange={(e) => setSim({ ...sim, follows: e.target.checked })} />
            A pessoa segue a conta
          </label>
        )}
        {sim.bridge && !sim.bridge.asking && (
          <>
            <Button className="h-11 w-full" disabled={busy || typing} onClick={() => void run((s) => simArrive(flow, s, true, names))}>
              <Smartphone /> A pessoa chegou no WhatsApp
            </Button>
            <Button variant="outline" className="h-11 w-full" disabled={busy || typing} onClick={() => void run((s) => simArrive(flow, s, false, names))}>
              Chegou, mas apagou o código
            </Button>
          </>
        )}
        {sim.wait?.wakeAt && (
          <Button variant="outline" className="h-11 w-full" disabled={busy || typing} onClick={() => void run((s) => simWait(flow, s, names))}>
            <FastForward /> {sim.wait.nodeId === sim.bridge?.nodeId ? 'A pessoa não chegou' : sim.wait.waiting === 'time' ? 'Pular a espera' : 'A pessoa não respondeu'}
          </Button>
        )}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const t = text.trim();
            if (!t || busy || typing) return;
            setText('');
            void say(t);
          }}
        >
          <Input className="h-11" value={text} autoComplete="off" onChange={(e) => setText(e.target.value)} aria-label={commenting ? 'Comentário da pessoa' : 'Mensagem da pessoa'} placeholder={commenting ? 'Comentário' : 'Mensagem'} />
          <Button type="submit" size="icon" className="size-11 flex-none" disabled={busy || typing || !text.trim()} aria-label={commenting ? 'Comentar' : 'Enviar'}>
            <Send className="size-4" />
          </Button>
        </form>
        {!!sim.usd && <p className="text-xs text-muted-foreground">Custo da IA neste teste: {usd(sim.usd)} (estimado)</p>}
        <Button
          variant="ghost"
          size="sm"
          className={cn('h-10 text-muted-foreground', sim.lines.length === 0 && 'invisible')}
          onClick={() => {
            setSim({ ...fresh(), follows: sim.follows });
            setShown(0);
            setText(trigger?.keywords?.[0]?.value ?? 'Oi');
            onVisited([]);
          }}
        >
          <RotateCcw /> Começar de novo
        </Button>
      </div>
    </div>
  );
}
