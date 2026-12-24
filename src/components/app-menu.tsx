'use client';

import Link from 'next/link';
import {
  LayoutDashboard,
  MessagesSquare,
  SquareKanban,
  LogOut,
  Menu,
  Blocks,
  Funnel,
  Users,
  BookUser,
  Workflow,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { UsageDot, UsageMeterRow } from '@/components/usage/usage-meter';
import { useMe } from '@/hooks/useCrm';
import { canViewResults } from '@/lib/crm-access';

/** One menu with every area of the CRM, so the headers stay clean on small screens. */
export function AppMenu() {
  const { data: me } = useMe();
  const admin = me?.role === 'admin';

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Menu" className="relative">
          <Menu className="size-4" />
          <UsageDot />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="text-xs text-muted-foreground">Atendimento</DropdownMenuLabel>
        <DropdownMenuItem asChild>
          <Link href="/">
            <MessagesSquare /> Conversas
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/pipeline">
            <SquareKanban /> Pipeline
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/contatos">
            <BookUser /> Contatos
          </Link>
        </DropdownMenuItem>
        {(!me || canViewResults(me)) && (
          <DropdownMenuItem asChild>
            <Link href="/resultados">
              <LayoutDashboard /> Dashboard
            </Link>
          </DropdownMenuItem>
        )}
        {admin && (
          <DropdownMenuItem asChild>
            <Link href="/automacoes">
              <Workflow /> Automações
            </Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs text-muted-foreground">Configurações</DropdownMenuLabel>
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
  );
}
