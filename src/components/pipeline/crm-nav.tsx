'use client';

import Link from 'next/link';
import { LayoutDashboard, MessagesSquare, SquareKanban, LogOut, Blocks, Funnel, Users, BookUser, Settings, ChevronDown, Workflow } from 'lucide-react';
import { AppMenu } from '@/components/app-menu';
import { ThemeToggle } from '@/components/theme-toggle';
import { UsagePill } from '@/components/usage/usage-meter';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useMe } from '@/hooks/useCrm';
import { canViewResults } from '@/lib/crm-access';
import { cn } from '@/lib/utils';

type Page = 'inbox' | 'pipeline' | 'contacts' | 'results' | 'automations' | 'funnel' | 'team' | 'settings';

const TITLES: Record<Page, string> = {
  inbox: 'Conversas',
  pipeline: 'Pipeline',
  contacts: 'Contatos',
  results: 'Dashboard',
  automations: 'Automações',
  funnel: 'Configurar funil',
  team: 'Equipe',
  settings: 'Integrações',
};

export function CrmNav({ active, children }: { active: Page; children?: React.ReactNode }) {
  const { data: me } = useMe();
  const link = (page: Page) =>
    cn(
      'gap-1.5 text-muted-foreground',
      active === page && 'bg-accent text-accent-foreground',
    );

  return (
    <header className="flex h-14 flex-none items-center gap-1 border-b border-[var(--chat-border)] bg-[var(--chat-surface)] px-4">
      <span className="mr-2 text-base font-semibold tracking-tight">Zerncrm</span>
      <span className="text-sm text-muted-foreground md:hidden">{TITLES[active]}</span>
      {/* Conversas, Pipeline e Contatos não têm título visível: este é só para leitor de tela. */}
      {(active === 'inbox' || active === 'pipeline' || active === 'contacts') && (
        <h1 className="sr-only">{TITLES[active]}</h1>
      )}
      <Button variant="ghost" size="sm" asChild className={cn(link('inbox'), 'hidden md:inline-flex')}>
        <Link href="/">
          <MessagesSquare /> Conversas
        </Link>
      </Button>
      <Button variant="ghost" size="sm" asChild className={cn(link('pipeline'), 'hidden md:inline-flex')}>
        <Link href="/pipeline">
          <SquareKanban /> Pipeline
        </Link>
      </Button>
      <Button variant="ghost" size="sm" asChild className={cn(link('contacts'), 'hidden md:inline-flex')}>
        <Link href="/contatos">
          <BookUser /> Contatos
        </Link>
      </Button>
      {(!me || canViewResults(me)) && (
        <Button variant="ghost" size="sm" asChild className={cn(link('results'), 'hidden md:inline-flex')}>
          <Link href="/resultados">
            <LayoutDashboard /> Dashboard
          </Link>
        </Button>
      )}
      {me?.role === 'admin' && (
        <Button variant="ghost" size="sm" asChild className={cn(link('automations'), 'hidden lg:inline-flex')}>
          <Link href="/automacoes">
            <Workflow /> Automações
          </Link>
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className={cn(
              'hidden gap-1.5 text-muted-foreground lg:inline-flex',
              (active === 'funnel' || active === 'team' || active === 'settings') && 'bg-accent text-accent-foreground',
            )}
          >
            <Settings /> Configurações <ChevronDown className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-56">
          {me?.role === 'admin' && (
            <DropdownMenuItem asChild>
              <Link href="/settings/funil" aria-current={active === 'funnel' ? 'page' : undefined}>
                <Funnel /> Configurar funil
              </Link>
            </DropdownMenuItem>
          )}
          {me?.role === 'admin' && (
            <DropdownMenuItem asChild>
              <Link href="/team" aria-current={active === 'team' ? 'page' : undefined}>
                <Users /> Equipe e acessos
              </Link>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem asChild>
            <Link href="/settings" aria-current={active === 'settings' ? 'page' : undefined}>
              <Blocks /> Integrações
            </Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="ml-auto flex items-center gap-1">
        {children}
        <UsagePill className="hidden xl:flex" />
        <ThemeToggle />
        <form action="/auth/signout" method="post" className="hidden lg:block">
          <Button type="submit" variant="ghost" size="icon" aria-label="Sair" title="Sair">
            <LogOut className="size-4" />
          </Button>
        </form>
        {/* No computador largo tudo já está na barra; entre md e lg fica o menu. Abaixo de md vale a barra inferior. */}
        <div className="hidden md:block lg:hidden">
          <AppMenu />
        </div>
      </div>
    </header>
  );
}
