import { apiFetch, ApiError } from '@/lib/api-client';
import type { Conversation, Selection } from '@/lib/types';

/** A conversa é a da seleção? Ids de conversa só são únicos dentro de uma conta. */
export function matchesSelection(
  conversation: Conversation | null | undefined,
  selection: Selection | null,
): conversation is Conversation {
  return (
    !!conversation &&
    !!selection &&
    conversation.id === selection.conversationId &&
    conversation.accountId === selection.accountId
  );
}

/** Busca uma conversa pelo id. Serve para as antigas, que ficam fora da página de 100 da lista. */
export async function fetchConversation({ accountId, conversationId }: Selection): Promise<Conversation> {
  const params = new URLSearchParams({ accountId });
  const body = await apiFetch<{ data?: Conversation }>(
    `/api/conversations/${encodeURIComponent(conversationId)}?${params}`,
  );
  if (!matchesSelection(body.data, { accountId, conversationId })) {
    throw new ApiError({ message: 'Conversa não encontrada', status: 404 });
  }
  return body.data;
}
