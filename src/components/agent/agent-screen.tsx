'use client';

import { useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { Field } from '@/components/flows/fields';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useAddAgentNumber, useAgentKey, useAgentLog, useAgentNumbers, useAgentStatus, useRemoveAgentNumber, useSaveAgent, type AgentStatus } from '@/hooks/useAgent';
import { usd } from '@/lib/agent/settings';
import { AGENT_EXITS } from '@/lib/agent/types';
import { readPhone, withCountry } from '@/lib/phone';

const RULES = [
  'Responde só o que está na base aprovada. Fora dela, chama a equipe.',
  'Urgência é conferida antes da IA: a pessoa é orientada a buscar atendimento e a equipe é chamada.',
  'Não envia valor, porcentagem, data ou link que não esteja na base.',
  'Não confirma reserva nem pagamento. Isso é da equipe.',
  'Não diagnostica nem promete resultado. Se perguntarem, diz que é IA.',
  'Não apaga cards nem marca como ganho ou perdido.',
];

const card = 'rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface)] p-4 md:p-5';
const warn = 'mt-3 rounded-lg bg-[var(--chat-warning-bg)] px-3 py-2 text-[13px] text-[var(--chat-warning-fg)]';
const failed = (err: unknown) => void toast.error(err instanceof Error ? err.message : 'Não foi possível salvar.');
const when = (iso: string) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const did = (action: string) => (action === 'responder' ? 'Respondeu' : action === 'falha' ? 'Falhou' : (AGENT_EXITS.find((x) => x.id === action)?.label ?? action));

function Power({ s, ready }: { s: AgentStatus; ready: boolean }) {
  const save = useSaveAgent();
  const full = s.spent >= s.limit;
  return (
    <>
      <label className="mt-3 flex min-h-11 items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="mt-0.5 size-5 flex-none accent-primary"
          checked={s.enabled}
          disabled={save.isPending || (!s.enabled && (full || !ready))}
          onChange={(e) => save.mutate({ enabled: e.target.checked }, { onError: failed })}
        />
        <span>
          <span className="font-medium">{s.enabled ? 'Ligado no WhatsApp, só para os números abaixo' : 'Desligado no WhatsApp'}</span>
          <span className="block text-[13px] text-muted-foreground">Os outros leads continuam nos fluxos de sempre. O botão Testar funciona nos dois casos.</span>
        </span>
      </label>
      {full && <p className={warn}>O gasto chegou ao limite do mês{s.stoppedAt ? ` em ${when(s.stoppedAt)}` : ''}. Para usar de novo, aumente o limite{s.enabled ? '' : ' e ligue o agente'}.</p>}
    </>
  );
}

function Numbers() {
  const numbers = useAgentNumbers();
  const add = useAddAgentNumber();
  const remove = useRemoveAgentNumber();
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const digits = readPhone(phone);
    if (!digits) return void toast.error('Confira o número: precisa do DDD.');
    add.mutate(
      { phone: withCountry(digits), name },
      {
        onSuccess: () => {
          setPhone('');
          setName('');
        },
        onError: failed,
      },
    );
  };
  return (
    <section className={card}>
      <h2 className="text-base font-semibold">Números autorizados</h2>
      <p className="mt-1 text-[13px] text-muted-foreground">Só eles falam com o agente. Escrever a palavra-chave de novo recomeça a conversa.</p>
      {numbers.isLoading ? (
        <Skeleton className="mt-3 h-12 w-full" />
      ) : numbers.isError ? (
        <p className="mt-3 text-sm text-muted-foreground">{numbers.error.message}</p>
      ) : numbers.data?.length ? (
        <ul className="mt-3 divide-y divide-[var(--chat-border)] rounded-lg border border-[var(--chat-border)]">
          {numbers.data.map((n) => (
            <li key={n.id} className="flex items-center justify-between gap-3 py-1 pr-1 pl-3 text-sm">
              <span className="min-w-0 truncate">
                <span className="tabular-nums">{n.phone}</span>
                {n.name && <span className="text-muted-foreground"> · {n.name}</span>}
              </span>
              <Button variant="ghost" size="icon" className="size-11 flex-none" aria-label={`Tirar ${n.name ?? n.phone}`} disabled={remove.isPending} onClick={() => remove.mutate(n.id, { onError: failed })}>
                <X className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">Nenhum ainda. Sem número aqui, o agente não responde a ninguém.</p>
      )}
      <form onSubmit={submit} className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <Field label="WhatsApp com DDD">
          <Input className="h-11 text-foreground" type="tel" inputMode="tel" autoComplete="off" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>
        <Field label="Nome (opcional)">
          <Input className="h-11 text-foreground" maxLength={60} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Button type="submit" className="h-11" disabled={!phone.trim() || add.isPending}>
          Autorizar
        </Button>
      </form>
    </section>
  );
}

function Spending({ s }: { s: AgentStatus }) {
  const save = useSaveAgent();
  const [limit, setLimit] = useState(String(s.limit));
  const value = Number(limit);
  const valid = limit !== '' && value >= 0 && value <= 1000;
  return (
    <section className={card}>
      <h2 className="text-base font-semibold">Gasto do mês</h2>
      <p className="mt-1 text-[13px] text-muted-foreground">Soma o WhatsApp e o botão Testar, de toda a equipe. O custo é estimado.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div className="text-sm">
          <p className="text-xs text-muted-foreground">Neste mês</p>
          <p className="mt-1 text-lg font-semibold tabular-nums">{usd(s.spent)}</p>
          <p className="text-xs text-muted-foreground">
            {s.replies} {s.replies === 1 ? 'resposta' : 'respostas'}
          </p>
        </div>
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) save.mutate({ monthly_limit_usd: value }, { onError: failed, onSuccess: () => void toast.success('Limite salvo') });
          }}
        >
          <Field label="Limite por mês, em dólares" className="flex-1">
            <Input className="h-11 text-foreground" type="number" inputMode="decimal" min={0} max={1000} step="1" value={limit} onChange={(e) => setLimit(e.target.value)} />
          </Field>
          <Button type="submit" variant="outline" className="h-11" disabled={!valid || value === s.limit || save.isPending}>
            Salvar
          </Button>
        </form>
      </div>
      <p className="mt-2 text-[13px] text-muted-foreground">No limite, o agente desliga e a equipe recebe um aviso no celular.</p>
    </section>
  );
}

function Log() {
  const log = useAgentLog();
  return (
    <section className={card}>
      <h2 className="text-base font-semibold">Últimas respostas</h2>
      {log.isLoading ? (
        <Skeleton className="mt-3 h-20 w-full" />
      ) : log.isError ? (
        <p className="mt-3 text-sm text-muted-foreground">{log.error.message}</p>
      ) : !log.data?.length ? (
        <p className="mt-3 text-sm text-muted-foreground">O que o agente responder aparece aqui, com o custo.</p>
      ) : (
        <ul className="mt-3 divide-y divide-[var(--chat-border)]">
          {log.data.map((r) => (
            <li key={r.id} className="py-2.5 text-sm">
              <p className="text-xs text-muted-foreground">
                {when(r.created_at)} · {r.source === 'test' ? 'Testar' : 'WhatsApp'} · {did(r.action)} · {usd(r.usd)}
              </p>
              {(r.reply || r.error) && <p className="mt-0.5 whitespace-pre-wrap">{r.reply ?? r.error}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function AgentScreen() {
  const key = useAgentKey();
  const status = useAgentStatus();
  return (
    <div className="space-y-4">
      <section className={card}>
        <h2 className="text-base font-semibold">Modo teste</h2>
        {status.isLoading ? <Skeleton className="mt-3 h-12 w-full" /> : status.data ? <Power s={status.data} ready={key.data === true} /> : <p className="mt-3 text-sm text-muted-foreground">{status.error?.message}</p>}
        <p className="mt-3 text-[13px] text-muted-foreground">Chave da IA: {key.isLoading ? 'conferindo…' : key.isError ? 'não foi possível conferir' : key.data ? 'cadastrada no servidor' : 'falta cadastrar no servidor'}</p>
        {key.data === false && (
          <p className={warn}>
            Na Vercel, crie a variável <code>ANTHROPIC_API_KEY</code> com a chave da Anthropic e publique de novo. Até lá, o agente passa toda conversa para a equipe.
          </p>
        )}
      </section>
      <Numbers />
      {status.data && <Spending s={status.data} />}
      <Log />
      <section className={card}>
        <h2 className="text-base font-semibold">Regras fixas</h2>
        <p className="mt-1 text-[13px] text-muted-foreground">Valem em todo fluxo. Preços, datas e endereço ficam na base aprovada, dentro do bloco Agente de IA.</p>
        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm">
          {RULES.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}
