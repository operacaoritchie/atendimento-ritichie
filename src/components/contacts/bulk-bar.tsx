'use client';

import { Tag as TagIcon, Trash2, UserRound, X } from 'lucide-react';
import { useConfirm } from '@/components/confirm-dialog';
import { TagDot } from '@/components/contacts/contact-filters';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useBulkLeadActions, useDeleteLeads } from '@/hooks/useCrm';
import { memberName } from '@/lib/crm-access';
import type { Lead, Tag, TeamMember } from '@/lib/crm-types';
import { toast } from 'sonner';

/** Barra que aparece quando há contatos marcados: etiqueta e responsável de uma vez. */
export function BulkBar({
  ids,
  people,
  leads,
  canDelete,
  totalFiltered,
  onSelectAllFiltered,
  onClear,
  tags,
  team,
}: {
  /** Os negócios que recebem etiqueta e responsável. */
  ids: string[];
  /** Quantos contatos estão marcados. */
  people: number;
  /** Todos os negócios dos contatos marcados: excluir o contato leva todos, e o telefone entra na lista de bloqueio. */
  leads: Pick<Lead, 'id' | 'phone' | 'person_id'>[];
  /** Só o administrador exclui (o banco também exige). */
  canDelete: boolean;
  totalFiltered: number;
  onSelectAllFiltered: () => void;
  onClear: () => void;
  tags: Tag[];
  team: TeamMember[];
}) {
  const { tag, owner } = useBulkLeadActions();
  const del = useDeleteLeads();
  const { ask, dialog } = useConfirm();
  const busy = tag.isPending || owner.isPending || del.isPending;
  const n = people;
  const plural = n === 1 ? '1 contato' : `${n} contatos`;

  const applyTag = (t: Tag, on: boolean) =>
    tag.mutate(
      { leadIds: ids, tagId: t.id, on },
      { onSuccess: () => toast.success(on ? `Etiqueta "${t.name}" adicionada a ${plural}` : `Etiqueta "${t.name}" removida de ${plural}`) },
    );
  const applyOwner = (ownerId: string | null, label: string) =>
    owner.mutate(
      { leadIds: ids, ownerId },
      { onSuccess: () => toast.success(ownerId ? `${plural} agora com ${label}` : `${plural} sem responsável`) },
    );

  async function remove() {
    const noPhone = n - new Set(leads.filter((l) => l.phone).map((l) => l.person_id)).size;
    const ok = await ask({
      title: n === 1 ? 'Excluir 1 contato?' : `Excluir ${n} contatos?`,
      description:
        (leads.length > n ? `Apaga os ${leads.length} negócios, com ` : 'Apaga o lead com ') +
        'as notas, o histórico, as etiquetas e o registro de envios à Meta. Não dá para desfazer. ' +
        'O telefone vai para a lista de bloqueio, então a sincronização não cria o card de novo; a conversa continua na Zernio, só escondida aqui.' +
        (noPhone > 0 ? ` ${noPhone === 1 ? '1 contato não tem' : `${noPhone} contatos não têm`} telefone (Instagram) e não entra na lista de bloqueio.` : ''),
      confirmLabel: 'Excluir',
      destructive: true,
    });
    if (!ok) return;
    del.mutate(leads, {
      onSuccess: () => {
        toast.success(n === 1 ? 'Contato excluído' : `${n} contatos excluídos`);
        onClear();
      },
    });
  }

  return (
    <div className="flex flex-none flex-wrap items-center gap-2 border-b border-[var(--chat-border)] bg-primary/5 px-4 py-2 text-sm">
      <span className="font-medium">{n === 1 ? '1 selecionado' : `${n} selecionados`}</span>
      {n < totalFiltered && (
        <Button variant="link" size="sm" className="h-auto p-0" onClick={onSelectAllFiltered}>
          Selecionar os {totalFiltered} da busca
        </Button>
      )}
      <div className="ml-auto flex flex-wrap items-center gap-1.5">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" disabled={busy || tags.length === 0}>
              <TagIcon /> Etiqueta
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-80 w-56 overflow-y-auto">
            <DropdownMenuLabel className="text-xs text-muted-foreground">Adicionar etiqueta</DropdownMenuLabel>
            {tags.map((t) => (
              <DropdownMenuItem key={`add-${t.id}`} onSelect={() => applyTag(t, true)}>
                <TagDot color={t.color} /> {t.name}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs text-muted-foreground">Remover etiqueta</DropdownMenuLabel>
            {tags.map((t) => (
              <DropdownMenuItem key={`rm-${t.id}`} onSelect={() => applyTag(t, false)}>
                <TagDot color={t.color} /> {t.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" disabled={busy}>
              <UserRound /> Responsável
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-80 w-56 overflow-y-auto">
            <DropdownMenuLabel className="text-xs text-muted-foreground">Passar para</DropdownMenuLabel>
            {team.map((m) => (
              <DropdownMenuItem key={m.user_id} onSelect={() => applyOwner(m.user_id, memberName(m))}>
                {memberName(m)}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => applyOwner(null, '')}>Sem responsável</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {canDelete && (
          <Button variant="outline" size="sm" className="text-destructive hover:text-destructive" onClick={() => void remove()} disabled={busy}>
            <Trash2 /> Excluir
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={onClear} disabled={busy}>
          <X /> Limpar seleção
        </Button>
      </div>
      {dialog}
    </div>
  );
}
