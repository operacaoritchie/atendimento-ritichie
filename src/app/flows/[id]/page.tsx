'use client';

import { use } from 'react';
import Link from 'next/link';
import { FlowEditor } from '@/components/flows/flow-editor';
import { CrmNav } from '@/components/pipeline/crm-nav';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useMe } from '@/hooks/useCrm';
import { useFlowContext, useFlowDraft } from '@/hooks/useFlows';

const Message = ({ children }: { children: React.ReactNode }) => (
  <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm">
    <p>{children}</p>
    <Button asChild variant="outline" className="h-11">
      <Link href="/flows">Voltar para os fluxos</Link>
    </Button>
  </div>
);

export default function FlowEditorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data: me, isLoading } = useMe();
  const admin = me?.role === 'admin';
  const draft = useFlowDraft(id, admin);
  const ctx = useFlowContext();
  return (
    <div className="flex h-full flex-col bg-[var(--chat-canvas)]">
      <CrmNav active="flows" />
      <h1 className="sr-only">Editor do fluxo</h1>
      {!isLoading && !admin ? (
        <Message>Só administradores criam e veem os fluxos.</Message>
      ) : draft.isError ? (
        <Message>Não foi possível abrir este fluxo.</Message>
      ) : draft.data === null ? (
        <Message>Este fluxo não existe mais.</Message>
      ) : !draft.data || !ctx.ready ? (
        <Skeleton className="m-4 flex-1" />
      ) : (
        <FlowEditor key={`${id}:${draft.dataUpdatedAt}`} draft={draft.data} ctx={ctx} onReload={() => void draft.refetch()} />
      )}
    </div>
  );
}
