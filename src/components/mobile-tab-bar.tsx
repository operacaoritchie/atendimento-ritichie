'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LayoutDashboard, MessagesSquare, SquareKanban, LogOut, MoreHorizontal, Blocks, Funnel, Users, BookUser, Workflow } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { UsageDot, UsageMeterRow } from '@/components/usage/usage-meter';
import { useMe } from '@/hooks/useCrm';
import { canViewResults } from '@/lib/crm-access';
import { cn } from '@/lib/utils';

const TAB = 'relative flex flex-1 flex-col items-center gap-0.5 py-2 text-xs outline-none focus-visible:bg-accent';

/** Barra de abas do celular: as três telas de uso diário e "Mais" para o resto. */
export function MobileTabBar({ className }: { className?: string }) {
  const pathname = usePathname();
  const { data: me } = useMe();
  const admin = me?.role === 'admin';
  const tab = (href: string) => {
    const active = href === '/' ? pathname === '/' : pathname.startsWith(href);
    return cn(TAB, active ? 'font-medium text-primary' : 'text-muted-foreground');
  };
  const moreActive = ['/contatos', '/automacoes', '/settings', '/team'].some((p) => pathname.startsWith(p));

  return (
    <nav
      aria-label="Navegação principal"
      className={cn('flex flex-none border-t border-[var(--chat-border)] bg-[var(--chat-surface)] md:hidden', className)}
    >
      <Link href="/" className={tab('/')} aria-current={pathname === '/' ? 'page' : undefined}>
        <MessagesSquare className="size-5" />
        Conversas
      </Link>
      <Link href="/pipeline" className={tab('/pipeline')} aria-current={pathname.startsWith('/pipeline') ? 'page' : undefined}>
        <SquareKanban className="size-5" />
        Pipeline
      </Link>
      {(!me || canViewResults(me)) && (
        <Link href="/resultados" className={tab('/resultados')} aria-current={pathname.startsWith('/resultados') ? 'page' : undefined}>
          <LayoutDashboard className="size-5" />
          Dashboard
        </Link>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          className={cn(TAB, moreActive ? 'font-medium text-primary' : 'text-muted-foreground')}
          aria-label="Mais opções"
        >
          <span className="relative">
            <MoreHorizontal className="size-5" />
            <UsageDot />
          </span>
          Mais
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" collisionPadding={8} className="w-56">
          <DropdownMenuItem asChild>
            <Link href="/contatos">
              <BookUser /> Contatos
            </Link>
          </DropdownMenuItem>
          {admin && (
            <DropdownMenuItem asChild>
              <Link href="/automacoes">
                <Workflow /> Automações
              </Link>
            </DropdownMenuItem>
          )}
          {admin && (
            <DropdownMenuItem asChild>
              <Link href="/settings/funil">
                <Funnel /> Configurar funil
              </Link>
            </DropdownMenuItem>
          )}
          {admin && (
            <DropdownMenuItem asChild>
              <Link href="/team">
                <Users /> Equipe e acessos
              </Link>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem asChild>
            <Link href="/settings">
              <Blocks /> Integrações
            </Link>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <Link href="/resultados#consumo" className="flex-col items-stretch py-2">
              <UsageMeterRow />
            </Link>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <form action="/auth/signout" method="post" className="w-full">
              <button type="submit" className="flex w-full items-center gap-2">
                <LogOut /> Sair
              </button>
            </form>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </nav>
  );
}
