'use client';

import { FlowsPanel } from '@/components/automations/flows-panel';
import { MobileTabBar } from '@/components/mobile-tab-bar';
import { CrmNav } from '@/components/pipeline/crm-nav';
import { Skeleton } from '@/components/ui/skeleton';
import { useMe } from '@/hooks/useCrm';

export default function AutomationsPage() {
  const { data: me, isLoading } = useMe();
  return (
    <div className="flex h-full flex-col bg-[var(--chat-canvas)]">
      <CrmNav active="automations" />
      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl p-4">
          {isLoading ? (
            <Skeleton className="h-64 w-full" />
          ) : me?.role !== 'admin' ? (
            <p className="rounded-lg bg-muted/40 px-4 py-6 text-center text-sm text-muted-foreground">
              Só administradores podem ver as automações.
            </p>
          ) : (
            <FlowsPanel />
          )}
        </div>
      </main>
      <MobileTabBar />
    </div>
  );
}
