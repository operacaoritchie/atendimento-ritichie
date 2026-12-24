'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import {
  classifyApiError,
  InboxAddonScreen,
  SetupScreen,
} from '@/components/error-screens';
import { PlatformIcon } from '@/components/platform-icon';
import { McpPanel } from '@/components/mcp/mcp-panel';
import { LoginBrandPanel } from '@/components/settings/login-brand-panel';
import { ZernflowPanel } from '@/components/settings/zernflow-panel';
import { FormsPanel } from '@/components/meta/forms-panel';
import { MetaPanel } from '@/components/meta/meta-panel';
import { PushPanel } from '@/components/push-panel';
import { MobileTabBar } from '@/components/mobile-tab-bar';
import { CrmNav } from '@/components/pipeline/crm-nav';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAccounts, useSaveSettings } from '@/hooks/useAccounts';
import { useMe } from '@/hooks/useCrm';
import { cn } from '@/lib/utils';
import type { Account, Profile } from '@/lib/types';

interface ProfileGroup {
  id: string;
  name: string;
  accounts: Account[];
}

function groupByProfile({
  accounts,
  profiles,
}: {
  accounts: Account[];
  profiles: Profile[];
}): ProfileGroup[] {
  const namesById = new Map(profiles.map((p) => [p._id, p.name]));
  const groups = new Map<string, ProfileGroup>();
  for (const account of accounts) {
    const ref = account.profileId;
    const id = typeof ref === 'string' ? ref : (ref?._id ?? 'default');
    const name =
      (typeof ref === 'object' && ref !== null ? ref.name : namesById.get(id)) || 'Padrão';
    const group = groups.get(id) ?? { id, name, accounts: [] };
    group.accounts.push(account);
    groups.set(id, group);
  }
  return [...groups.values()];
}

function AccountRow({
  account,
  checked,
  onToggle,
}: {
  account: Account;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <label
      className={cn(
        'flex cursor-pointer items-center gap-3 px-4 py-3 transition-colors hover:bg-[var(--chat-hover)]',
        !checked && 'opacity-60',
      )}
    >
      <PlatformIcon platform={account.platform} className="flex-none" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">
          {account.displayName || account.username || account._id}
        </span>
        {account.username && account.displayName && (
          <span className="block truncate text-xs text-muted-foreground">@{account.username}</span>
        )}
      </span>
      <input
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        className="size-4 flex-none accent-primary"
      />
    </label>
  );
}

const TABS = [
  { value: 'conexoes', label: 'Conexões' },
  { value: 'meta', label: 'Meta' },
  { value: 'zernflow', label: 'Zernflow', adminOnly: true },
  { value: 'assistente', label: 'Assistente' },
  { value: 'entrada', label: 'Entrada', adminOnly: true },
] as const;
type TabValue = (typeof TABS)[number]['value'];
const DEFAULT_TAB: TabValue = 'conexoes';

function SettingsContent() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { data: me } = useMe();
  const isAdmin = me?.role === 'admin';
  const visibleTabs = TABS.filter((t) => !('adminOnly' in t) || isAdmin);
  const requested = params.get('tab');
  /** A aba fica no endereço (atualizar a página ou mandar o link mantém o lugar); aba inválida ou só de administrador cai na primeira. */
  const tab: TabValue = visibleTabs.some((t) => t.value === requested) ? (requested as TabValue) : DEFAULT_TAB;
  const setTab = (next: TabValue) => {
    const qs = new URLSearchParams(params.toString());
    if (next === DEFAULT_TAB) qs.delete('tab');
    else qs.set('tab', next);
    const str = qs.toString();
    router.replace(str ? `${pathname}?${str}` : pathname, { scroll: false });
  };

  const { accounts, profiles, selectedAccountIds, isLoading, isFetching, error, refetch } =
    useAccounts();
  const saveSettings = useSaveSettings();

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);

  // Sync local selection from server data, but never clobber in-progress edits
  // (background refetches land while the user is toggling checkboxes).
  useEffect(() => {
    if (isLoading || error || dirty) return;
    setSelectedIds(selectedAccountIds);
  }, [isLoading, error, dirty, selectedAccountIds]);

  const groups = useMemo(() => groupByProfile({ accounts, profiles }), [accounts, profiles]);

  const errorScreen = classifyApiError(error);
  if (errorScreen === 'setup') return <SetupScreen />;
  if (errorScreen === 'addon') return <InboxAddonScreen trialAvailable={error?.trialAvailable} />;

  const toggle = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((v) => v !== id) : [...prev, id],
    );
    setDirty(true);
  };

  const save = () => {
    saveSettings.mutate(selectedIds, {
      onSuccess: () => {
        setDirty(false);
        toast.success('Configurações salvas');
      },
      onError: (err) => {
        toast.error(err instanceof Error ? err.message : 'Não foi possível salvar as configurações');
      },
    });
  };

  return (
    <div className="flex h-full flex-col bg-[var(--chat-canvas)] text-foreground">
      <CrmNav active="settings" />
      <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-2xl px-4 pb-12">
        <div className="pt-6">
          <h1 className="text-lg font-semibold tracking-tight">Integrações</h1>
          <p className="text-sm text-muted-foreground">Conexões do CRM com o WhatsApp, o Direct do Instagram, a Zernio e o assistente de IA.</p>
        </div>

        <Tabs value={tab} onValueChange={(v) => setTab(v as TabValue)} className="mt-4 gap-0">
          <TabsList className="h-auto w-full justify-start gap-1 overflow-x-auto" aria-label="Seções de Integrações">
            {visibleTabs.map((t) => (
              <TabsTrigger key={t.value} value={t.value} className="h-9 flex-none px-3">
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>

          {/* forceMount: o que foi digitado e não salvo não se perde ao trocar de aba. */}
          <TabsContent
            value="conexoes"
            forceMount
            className="data-[state=inactive]:hidden [&>section:first-child]:mt-5"
          >
            <section>
              <div className="flex items-end justify-between">
                <div>
                  <h2 className="text-sm font-semibold">Contas acompanhadas</h2>
                  <p className="mt-1 text-xs text-muted-foreground">
                    As conversas são carregadas somente das contas marcadas.
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => refetch({ refresh: true })}
                  disabled={isFetching}
                  aria-label="Atualizar contas"
                >
                  <RefreshCw className={cn('size-4', isFetching && 'animate-spin')} />
                  Atualizar
                </Button>
              </div>

              <div className="mt-3 overflow-hidden rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface)]">
                {isLoading ? (
                  <div className="space-y-3 p-4">
                    {Array.from({ length: 4 }, (_, i) => (
                      <div key={i} className="flex items-center gap-3">
                        <Skeleton className="size-4 rounded" />
                        <Skeleton className="h-3.5 w-1/2" />
                      </div>
                    ))}
                  </div>
                ) : accounts.length === 0 ? (
                  <p className="p-4 text-sm text-muted-foreground">
                    Nenhuma conta conectada. Conecte o número no{' '}
                    <a
                      href="https://zernio.com"
                      target="_blank"
                      rel="noreferrer"
                      className="font-medium text-primary underline-offset-4 hover:underline"
                    >
                      painel do Zernio
                    </a>{' '}
                    primeiro.
                  </p>
                ) : (
                  groups.map((group) => (
                    <div key={group.id}>
                      <div className="border-b border-[var(--chat-border)] bg-[var(--chat-input)] px-4 py-1.5 text-xs font-medium text-muted-foreground">
                        {group.name}
                      </div>
                      <div className="divide-y divide-[var(--chat-border)]">
                        {group.accounts.map((account) => (
                          <AccountRow
                            key={account._id}
                            account={account}
                            checked={selectedIds.includes(account._id)}
                            onToggle={() => toggle(account._id)}
                          />
                        ))}
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="mt-3 flex items-center justify-end gap-3">
                {!isLoading && accounts.length > 0 && selectedIds.length === 0 && (
                  <p className="text-xs text-muted-foreground">Selecione pelo menos uma conta.</p>
                )}
                <Button onClick={save} disabled={!dirty || selectedIds.length === 0 || saveSettings.isPending}>
                  {saveSettings.isPending ? 'Salvando…' : 'Salvar'}
                </Button>
              </div>
            </section>

            <PushPanel />
          </TabsContent>

          <TabsContent
            value="meta"
            forceMount
            className="data-[state=inactive]:hidden [&>section:first-child]:mt-5"
          >
            <FormsPanel />
            <MetaPanel />
          </TabsContent>

          <TabsContent
            value="assistente"
            forceMount
            className="data-[state=inactive]:hidden [&>section:first-child]:mt-5"
          >
            <McpPanel />
          </TabsContent>

          {isAdmin && (
            <TabsContent
              value="zernflow"
              forceMount
              className="data-[state=inactive]:hidden [&>section:first-child]:mt-5"
            >
              <ZernflowPanel />
            </TabsContent>
          )}

          {isAdmin && (
            <TabsContent
              value="entrada"
              forceMount
              className="data-[state=inactive]:hidden [&>section:first-child]:mt-5"
            >
              <LoginBrandPanel />
            </TabsContent>
          )}
        </Tabs>

        <p className="mt-10 text-center text-xs text-muted-foreground">
          O unified-inbox, base deste painel, é código aberto:{' '}
          <a
            href="https://github.com/zernio-dev/unified-inbox"
            target="_blank"
            rel="noreferrer"
            className="underline-offset-4 hover:underline"
          >
            github.com/zernio-dev/unified-inbox
          </a>
        </p>
      </div>
      </div>
      <MobileTabBar />
    </div>
  );
}

export default function SettingsPage() {
  return (
    <Suspense fallback={<Skeleton className="m-4 h-64" />}>
      <SettingsContent />
    </Suspense>
  );
}
