'use client';

import { useQuery } from '@tanstack/react-query';
import { toApiError, type ApiError } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';
import { fetchConversation, matchesSelection } from '@/lib/selected-conversation';
import type { Conversation, Selection } from '@/lib/types';

/**
 * Objeto da conversa aberta. O normal é vir do clique ou da lista; quando ela não está na lista
 * (conversa antiga, aberta pelo card do lead), é buscada direto pelo id.
 */
export function useSelectedConversation(
  selected: Selection | null,
  known: Conversation | null,
): { conversation: Conversation | null; error: ApiError | null; retry: () => void } {
  const fromList = matchesSelection(known, selected) ? known : null;
  const missing = !!selected && !fromList;

  const query = useQuery({
    queryKey: queryKeys.conversation(selected?.conversationId ?? '', selected?.accountId ?? ''),
    queryFn: () => fetchConversation(selected!),
    enabled: missing,
  });

  const fetched = matchesSelection(query.data, selected) ? query.data : null;
  const conversation = fromList ?? fetched;

  return {
    conversation,
    // Enquanto tenta de novo, volta a mostrar o carregamento.
    error: conversation || query.isFetching ? null : toApiError(query.error),
    retry: () => void query.refetch(),
  };
}
