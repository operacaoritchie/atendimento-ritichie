import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchConversation, matchesSelection } from '@/lib/selected-conversation';
import type { Conversation } from '@/lib/types';

const selection = { accountId: 'acc1', conversationId: 'conv/antiga' };
const conversation = { id: 'conv/antiga', accountId: 'acc1', platform: 'whatsapp' } as Conversation;

function respond(body: unknown, status = 200) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('abrir conversa que não está na lista das mais recentes', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('busca a conversa pelo id, informando a conta', async () => {
    const fetchMock = respond({ data: conversation });
    await expect(fetchConversation(selection)).resolves.toEqual(conversation);
    expect(fetchMock).toHaveBeenCalledWith('/api/conversations/conv%2Fantiga?accountId=acc1', expect.anything());
  });

  it('falha com o erro da API', async () => {
    respond({ error: 'Esta conversa pertence a outro responsável.' }, 403);
    await expect(fetchConversation(selection)).rejects.toMatchObject({ status: 403, message: 'Esta conversa pertence a outro responsável.' });
  });

  it('falha quando a resposta vem sem conversa, em vez de girar para sempre', async () => {
    respond({});
    await expect(fetchConversation(selection)).rejects.toMatchObject({ status: 404, message: 'Conversa não encontrada' });
  });

  it('só aceita a conversa da seleção atual (mesmo id e mesma conta)', () => {
    expect(matchesSelection(conversation, selection)).toBe(true);
    expect(matchesSelection(conversation, { ...selection, accountId: 'acc2' })).toBe(false);
    expect(matchesSelection(conversation, { ...selection, conversationId: 'outra' })).toBe(false);
    expect(matchesSelection(null, selection)).toBe(false);
    expect(matchesSelection(conversation, null)).toBe(false);
  });
});
