'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Bot, Plus, Workflow } from 'lucide-react';
import { CreateFlowDialog } from '@/components/flows/create-flow-dialog';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useFlowContext, useFlowList, type FlowListItem } from '@/hooks/useFlows';
import { BLOCK_COLOR, blockTitle, type Names } from '@/lib/flows/blocks';
import { formatDateTimePt } from '@/lib/crm-format';
import { cn } from '@/lib/utils';

export function LiveBadge({ flow }: { flow: Pick<FlowListItem, 'live' | 'dirty'> }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <span className={cn('rounded-full px-2.5 py-0.5 text-xs font-semibold', flow.live ? 'bg-[#2f6f4f] text-white' : 'bg-muted text-foreground')}>{flow.live ? 'No ar' : 'Rascunho'}</span>
      {flow.live && flow.dirty && <span className="rounded-full bg-[var(--chat-warning-bg)] px-2.5 py-0.5 text-xs font-medium text-[var(--chat-warning-fg)]">Mudanças não publicadas</span>}
    </span>
  );
}

const Number = ({ label, value }: { label: string; value: number }) => (
  <div className="min-w-16">
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd className="text-base font-semibold tabular-nums">{value.toLocaleString('pt-BR')}</dd>
  </div>
);

function FlowRow({ flow, names }: { flow: FlowListItem; names: Names }) {
  const trigger = flow.nodes.find((n) => n.type === 'trigger');
  const lead = flow.nodes.find((n) => n.type === 'lead');
  return (
    <li>
      <Link
        href={`/flows/${flow.id}`}
        className="flex flex-col gap-3 rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface)] p-4 outline-none transition-colors hover:border-[var(--flow-lead-border)]! focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-[15px] font-semibold">{flow.name}</h3>
            <LiveBadge flow={flow} />
          </div>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
            {trigger && (
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2 rounded-[2px]" style={{ background: BLOCK_COLOR.trigger }} aria-hidden />
                {blockTitle({ ...trigger, data: { ...trigger.data, label: undefined } })}
                {trigger.data.accountId && names.account(trigger.data.accountId) ? ` · ${names.account(trigger.data.accountId)}` : ''}
              </span>
            )}
            {lead && names.stage(lead.data.stageId) && (
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2 rounded-[2px]" style={{ background: BLOCK_COLOR.lead }} aria-hidden />
                Lead em {names.stage(lead.data.stageId)}
              </span>
            )}
            <span>Mudou em {formatDateTimePt(flow.updated_at)}</span>
          </p>
        </div>
        <dl className="flex flex-none gap-4">
          <Number label="Entraram" value={flow.started} />
          <Number label="Leads" value={flow.leads} />
          <Number label="No meio" value={flow.waiting} />
        </dl>
      </Link>
    </li>
  );
}

export function FlowList() {
  const list = useFlowList();
  const ctx = useFlowContext();
  const [creating, setCreating] = useState(false);
  const flows = list.data ?? [];
  return (
    <section className="space-y-3.5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold">Fluxos</h2>
        <div className="flex gap-2">
          <Button asChild variant="outline" className="h-10">
            <Link href="/flows/agente">
              <Bot /> Agente de IA
            </Link>
          </Button>
          <Button className="h-10" disabled={!ctx.ready} onClick={() => setCreating(true)}>
            <Plus /> Criar fluxo
          </Button>
        </div>
      </div>
      {list.isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-24 w-full rounded-xl" />
          <Skeleton className="h-24 w-full rounded-xl" />
        </div>
      ) : list.isError ? (
        <div className="rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface)] p-6 text-center text-sm">
          Não foi possível carregar os fluxos.{' '}
          <button type="button" className="min-h-11 font-medium text-primary underline" onClick={() => void list.refetch()}>
            Tentar de novo
          </button>
        </div>
      ) : flows.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-[var(--chat-border)] bg-[var(--chat-surface)] px-6 py-12 text-center">
          <Workflow className="size-7 text-muted-foreground" aria-hidden />
          <p className="text-sm font-medium">Nenhum fluxo ainda</p>
          <p className="max-w-sm text-sm text-muted-foreground">Um fluxo responde sozinho quem comenta ou escreve uma palavra, faz perguntas e cria o lead no funil.</p>
        </div>
      ) : (
        <ul className="space-y-3">
          {flows.map((f) => (
            <FlowRow key={f.id} flow={f} names={ctx.names} />
          ))}
        </ul>
      )}
      {creating && <CreateFlowDialog ctx={ctx} onClose={() => setCreating(false)} />}
    </section>
  );
}
