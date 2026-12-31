'use client';

import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { AgentScreen } from '@/components/agent/agent-screen';
import { MobileTabBar } from '@/components/mobile-tab-bar';
import { CrmNav } from '@/components/pipeline/crm-nav';
import { Skeleton } from '@/components/ui/skeleton';
import { useMe } from '@/hooks/useCrm';

export default function AgentPage() {
  const { data: me, isLoading } = useMe();
  return (
    <div className="flex h-full flex-col bg-[var(--chat-canvas)]">
      <CrmNav active="flows" />
      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-3 p-4 md:px-7 md:py-6">
          <Link href="/flows" className="inline-flex min-h-9 items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft className="size-4" aria-hidden /> Flows
          </Link>
          <h1 className="text-[22px] font-bold tracking-tight">Agente de IA</h1>
          {isLoading ? <Skeleton className="h-64 w-full" /> : me?.role !== 'admin' ? <p className="rounded-lg bg-muted/40 px-4 py-6 text-center text-sm text-muted-foreground">Só administradores veem o agente.</p> : <AgentScreen />}
        </div>
      </main>
      <MobileTabBar />
    </div>
  );
}
