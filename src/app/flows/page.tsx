'use client';

import { Suspense } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { FlowList } from '@/components/flows/flow-list';
import { FlowResults } from '@/components/flows/flow-results';
import { MobileTabBar } from '@/components/mobile-tab-bar';
import { CrmNav } from '@/components/pipeline/crm-nav';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useMe } from '@/hooks/useCrm';

const TABS = [
  { value: 'fluxos', label: 'Fluxos' },
  { value: 'resultados', label: 'Resultados' },
] as const;

function FlowTabs() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const tab = TABS.find((t) => t.value === params.get('tab'))?.value ?? 'fluxos';
  return (
    <Tabs value={tab} onValueChange={(v) => router.replace(v === 'fluxos' ? pathname : `${pathname}?tab=${v}`, { scroll: false })} className="gap-4">
      <TabsList className="h-auto w-full justify-start gap-1.5 rounded-none border-b border-[var(--chat-border)] bg-transparent p-0">
        {TABS.map((t) => (
          <TabsTrigger
            key={t.value}
            value={t.value}
            className="h-11 flex-none rounded-none border-0 border-b-2 border-transparent! px-3.5 font-normal text-muted-foreground data-[state=active]:border-[var(--flow-gold)]! data-[state=active]:bg-transparent data-[state=active]:font-semibold data-[state=active]:text-foreground data-[state=active]:shadow-none dark:data-[state=active]:border-[var(--flow-gold)]! dark:data-[state=active]:bg-transparent"
          >
            {t.label}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="fluxos">
        <FlowList />
      </TabsContent>
      <TabsContent value="resultados">
        <FlowResults />
      </TabsContent>
    </Tabs>
  );
}

export default function FlowsPage() {
  const { data: me, isLoading } = useMe();
  return (
    <div className="flex h-full flex-col bg-[var(--chat-canvas)]">
      <CrmNav active="flows" />
      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-5xl space-y-3 p-4 md:px-7 md:py-6">
          <h1 className="text-[22px] font-bold tracking-tight">Flows</h1>
          {isLoading ? (
            <Skeleton className="h-64 w-full" />
          ) : me?.role !== 'admin' ? (
            <p className="rounded-lg bg-muted/40 px-4 py-6 text-center text-sm text-muted-foreground">Só administradores criam e veem os fluxos.</p>
          ) : (
            <Suspense fallback={<Skeleton className="h-64 w-full" />}>
              <FlowTabs />
            </Suspense>
          )}
        </div>
      </main>
      <MobileTabBar />
    </div>
  );
}
