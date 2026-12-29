'use client';

import type { ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Bot, Loader2, MessageSquare, Phone } from 'lucide-react';
import { toast } from 'sonner';
import { Composer } from '@/components/composer/composer';
import { BlockMenu } from '@/components/thread/block-menu';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { useMe } from '@/hooks/useCrm';
import { useConversationMessages } from '@/hooks/useConversationMessages';
import { canSend } from '@/lib/crm-access';
import { apiFetch, ApiError } from '@/lib/api-client';
import { toggleReaction } from '@/lib/reactions';
import { searchMessageIds } from '@/lib/search';
import { countryCodeFromE164, isBicBlocked } from '@/lib/whatsapp/calling';
import { cn } from '@/lib/utils';
import type { Account, Conversation, Message, Selection } from '@/lib/types';
import { EagleBackdrop } from './eagle-backdrop';
import { MessageList, type MessageListApi } from './message-list';
import { RobotPaused } from './robot-paused';
import { StartFlowDialog } from './start-flow';
import { TeamCalled } from './team-called';
import { ThreadHeader } from './thread-header';
import { ThreadSearch } from './thread-search';
import { useConfirm } from '@/components/confirm-dialog';

export interface ThreadPaneProps {
  selected: Selection | null;
  conversation: Conversation | null;
  account: Account | null;
  /** A conversa selecionada não pôde ser carregada. */
  loadError?: ApiError | null;
  onRetry?: () => void;
  onBack: () => void;
  /** Optimistic sidebar bump after a send; forwarded to the composer. */
  patchConversation?: (id: string, patch: Partial<Conversation>) => void;
  /** Extra header actions (ex.: botão da ficha do lead). */
  headerExtra?: ReactNode;
}

const HIGHLIGHT_MS = 2_000;

function errorToast(err: unknown, fallback: string) {
  toast.error(err instanceof ApiError ? err.message : fallback);
}

// O discador só abre pelo botão de ligar: fica fora da primeira carga e começa a baixar quando o
// ponteiro ou o foco chega no botão.
const loadCallDialpad = () => import('@/components/call-dialpad-dialog').then((m) => m.CallDialpadDialog);
const CallDialpadDialog = dynamic(loadCallDialpad, { ssr: false });
function preloadCallDialpad() {
  void loadCallDialpad();
}

export function ThreadPane({
  selected,
  conversation,
  account,
  loadError,
  onRetry,
  onBack,
  patchConversation,
  headerExtra,
}: ThreadPaneProps) {
  const threadKey = selected ? `${selected.accountId}:${selected.conversationId}` : 'none';
  const { data: me } = useMe();

  const {
    messages,
    isLoading,
    hasMore,
    loadOlder,
    loadingOlder,
    addOptimistic,
    removeOptimistic,
    patchMessage,
    clearPatch,
    refreshHead,
    resetThread,
  } = useConversationMessages({
    conversationId: selected?.conversationId ?? null,
    accountId: selected?.accountId ?? null,
  });

  const [replyingTo, setReplyingTo] = useState<Message | null>(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [editText, setEditText] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [callOpen, setCallOpen] = useState(false);
  const [flowOpen, setFlowOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  // Active match tracked by ID, not index: when loadOlder prepends new
  // matches, the same message stays active while its index shifts.
  const [activeMatchId, setActiveMatchId] = useState<string | null>(null);

  // Reset all thread-local state when the selected conversation changes.
  // useLayoutEffect so stale older/pending pages from the previous thread are
  // cleared before paint (the head query key already switched).
  useLayoutEffect(() => {
    resetThread();
    setReplyingTo(null);
    setHighlightedMessageId(null);
    setEditing(null);
    setCallOpen(false);
    setFlowOpen(false);
    setSearchOpen(false);
    setSearchQuery('');
    setActiveMatchId(null);
  }, [threadKey, resetThread]);

  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightMessage = useCallback((id: string) => {
    setHighlightedMessageId(id);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => setHighlightedMessageId(null), HIGHLIGHT_MS);
  }, []);
  useEffect(
    () => () => {
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    },
    [],
  );

  // Fast lookup for rendering a reply's quoted block.
  const messageById = useMemo(() => {
    const map = new Map<string, Message>();
    for (const m of messages) map.set(m.id, m);
    return map;
  }, [messages]);

  // --- In-thread search ---
  // The message list registers its imperative bits (scroll-to-message with the
  // quote-click highlight, position-preserving load-older) so search reuses
  // those paths instead of duplicating them.
  const listApiRef = useRef<MessageListApi | null>(null);
  const registerListApi = useCallback((api: MessageListApi) => {
    listApiRef.current = api;
  }, []);

  const matchIds = useMemo(
    () => (searchOpen ? searchMessageIds({ messages, query: searchQuery }) : []),
    [searchOpen, messages, searchQuery],
  );
  const activeMatchIndex = activeMatchId === null ? -1 : matchIds.indexOf(activeMatchId);

  const goToMatch = useCallback((id: string) => {
    setActiveMatchId(id);
    listApiRef.current?.scrollToMessage(id);
  }, []);

  // Keep the active match valid as matches recompute (typing, polls,
  // load-older). When it's stale or unset, snap to the newest match; an
  // unchanged id is left alone so prepended pages don't move the cursor.
  useEffect(() => {
    if (!searchOpen) return;
    if (matchIds.length === 0) {
      setActiveMatchId(null);
      return;
    }
    if (activeMatchId !== null && matchIds.includes(activeMatchId)) return;
    goToMatch(matchIds[matchIds.length - 1]);
  }, [searchOpen, matchIds, activeMatchId, goToMatch]);

  // "Next" walks back in time from the newest match (chat-search convention),
  // "previous" walks forward; both wrap around.
  const goToNextMatch = useCallback(() => {
    if (matchIds.length === 0) return;
    const i = activeMatchId === null ? matchIds.length : matchIds.indexOf(activeMatchId);
    goToMatch(matchIds[i <= 0 ? matchIds.length - 1 : i - 1]);
  }, [matchIds, activeMatchId, goToMatch]);

  const goToPrevMatch = useCallback(() => {
    if (matchIds.length === 0) return;
    const i = activeMatchId === null ? -1 : matchIds.indexOf(activeMatchId);
    goToMatch(matchIds[i === -1 || i >= matchIds.length - 1 ? 0 : i + 1]);
  }, [matchIds, activeMatchId, goToMatch]);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery('');
    setActiveMatchId(null);
  }, []);

  const toggleSearch = useCallback(() => {
    if (searchOpen) closeSearch();
    else setSearchOpen(true);
  }, [searchOpen, closeSearch]);

  // Optimistic reaction toggle, reconciled by the head poll (the hook drops
  // the patch once a fresh head includes this message id).
  const handleReact = useCallback(
    async (msg: Message, emoji: string) => {
      if (!selected) return;
      const { next, removed } = toggleReaction({ reactions: msg.reactions, emoji });
      patchMessage(msg.id, { reactions: next });
      const base = `/api/conversations/${encodeURIComponent(selected.conversationId)}/messages/${encodeURIComponent(msg.id)}/reactions`;
      try {
        if (removed) {
          await apiFetch(`${base}?accountId=${encodeURIComponent(selected.accountId)}`, {
            method: 'DELETE',
          });
        } else {
          await apiFetch(base, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ accountId: selected.accountId, emoji }),
          });
        }
      } catch (err) {
        clearPatch(msg.id);
        errorToast(err, 'Não foi possível reagir');
      }
    },
    [selected, patchMessage, clearPatch],
  );

  const handleReply = useCallback((msg: Message) => setReplyingTo(msg), []);

  const handleEdit = useCallback((msg: Message) => {
    setEditing(msg);
    setEditText(msg.message);
  }, []);

  const saveEdit = async () => {
    if (!selected || !editing || savingEdit) return;
    const text = editText.trim();
    if (!text) return;
    setSavingEdit(true);
    try {
      await apiFetch(
        `/api/conversations/${encodeURIComponent(selected.conversationId)}/messages/${encodeURIComponent(editing.id)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ accountId: selected.accountId, text }),
        },
      );
      setEditing(null);
      await refreshHead();
      toast.success('Mensagem editada');
    } catch (err) {
      errorToast(err, 'Não foi possível editar a mensagem');
    } finally {
      setSavingEdit(false);
    }
  };

  const { ask: askConfirm, dialog: confirmDialog } = useConfirm();

  const handleDelete = useCallback(
    async (msg: Message) => {
      if (!selected) return;
      const ok = await askConfirm({
        title: 'Apagar esta mensagem?',
        description: 'A mensagem some da conversa. Isso não pode ser desfeito.',
        confirmLabel: 'Apagar',
        destructive: true,
      });
      if (!ok) return;
      try {
        await apiFetch(
          `/api/conversations/${encodeURIComponent(selected.conversationId)}/messages/${encodeURIComponent(msg.id)}?accountId=${encodeURIComponent(selected.accountId)}`,
          { method: 'DELETE' },
        );
        await refreshHead();
      } catch (err) {
        errorToast(err, 'Não foi possível apagar a mensagem');
      }
    },
    [selected, refreshHead, askConfirm],
  );

  if (!selected || !conversation) {
    return (
      <main
        className={cn(
          'relative h-full flex-1 flex-col items-center justify-center gap-3 overflow-hidden bg-[var(--chat-canvas)]',
          // Without a selection the list owns the mobile viewport; with a
          // selection but no resolved conversation yet, stay visible.
          selected ? 'flex' : 'hidden md:flex',
        )}
      >
        {selected ? (
          <>
            {/* Refresh-on-mobile lands here with the list hidden: the back
                button keeps it from being a dead end while the list resolves
                the URL selection. */}
            <Button
              variant="ghost"
              size="icon"
              className="absolute top-2.5 left-2 md:hidden"
              onClick={onBack}
              aria-label="Voltar para as conversas"
            >
              <ArrowLeft className="size-4" />
            </Button>
            {loadError ? (
              <>
                <p className="px-6 text-center text-sm text-muted-foreground" role="alert">
                  Não foi possível abrir a conversa. {loadError.message}
                </p>
                <Button variant="outline" size="sm" onClick={onRetry}>
                  Tentar de novo
                </Button>
              </>
            ) : (
              <>
                <Loader2 className="size-6 animate-spin text-muted-foreground/50" />
                <p className="text-sm text-muted-foreground">Carregando conversa</p>
              </>
            )}
          </>
        ) : (
          <>
            <EagleBackdrop />
            <MessageSquare className="relative size-8 text-muted-foreground/60" />
            <p className="relative text-sm text-muted-foreground">Selecione uma conversa</p>
          </>
        )}
      </main>
    );
  }

  // WhatsApp-only header actions: block/unblock menu, plus the outbound
  // calling dial pad when the feature flag is on and the BUSINESS number's
  // country supports business-initiated calling (Meta blocks US/CA/EG/VN/NG;
  // the business number is the WhatsApp account's username digits).
  const isWhatsAppThread = conversation.platform === 'whatsapp' && !!conversation.participantId;
  // Quem pode enviar mensagem pode pôr a pessoa em um fluxo.
  const canStartFlow = !!me && canSend(me) && (conversation.platform === 'instagram' || conversation.platform === 'whatsapp');
  // Ligação falada pelo navegador, ainda em teste: só administrador (a rota da sessão de áudio confere o mesmo).
  const canCall =
    me?.role === 'admin' &&
    isWhatsAppThread &&
    !isBicBlocked(countryCodeFromE164(account?.username ?? ''));

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col bg-[var(--chat-canvas)]">
      <ThreadHeader
        conversation={conversation}
        onBack={onBack}
        onToggleSearch={toggleSearch}
        actionsSlot={
          <>
            {headerExtra}
            {canStartFlow && !isWhatsAppThread && (
              <Button variant="ghost" size="icon" className="text-muted-foreground" onClick={() => setFlowOpen(true)} title="Iniciar fluxo" aria-label="Iniciar fluxo">
                <Bot className="size-4" />
              </Button>
            )}
            {isWhatsAppThread && (
              <>
                {canCall && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="text-muted-foreground"
                    onClick={() => setCallOpen(true)}
                    onPointerEnter={preloadCallDialpad}
                    onFocus={preloadCallDialpad}
                    title="Ligar para este contato no WhatsApp"
                    aria-label="Ligar para este contato no WhatsApp"
                  >
                    <Phone className="size-4" />
                  </Button>
                )}
                {/* No WhatsApp o topo já tem muitos botões: no celular, mais um esconderia o nome. */}
                <BlockMenu conversation={conversation} onStartFlow={canStartFlow ? () => setFlowOpen(true) : undefined} />
              </>
            )}
          </>
        }
      />
      {selected && <TeamCalled accountId={selected.accountId} conversationId={selected.conversationId} />}
      {selected && <RobotPaused accountId={selected.accountId} conversationId={selected.conversationId} />}
      {searchOpen && (
        <ThreadSearch
          query={searchQuery}
          onQueryChange={setSearchQuery}
          matchCount={matchIds.length}
          activePosition={activeMatchIndex === -1 ? null : matchIds.length - activeMatchIndex}
          onNext={goToNextMatch}
          onPrev={goToPrevMatch}
          onClose={closeSearch}
          hasMore={hasMore}
          loadingOlder={loadingOlder}
          onLoadOlder={() => void listApiRef.current?.loadOlder()}
        />
      )}
      <MessageList
        threadKey={threadKey}
        conversation={conversation}
        messages={messages}
        isLoading={isLoading}
        hasMore={hasMore}
        loadingOlder={loadingOlder}
        loadOlder={loadOlder}
        messageById={messageById}
        highlightedMessageId={highlightedMessageId}
        onHighlight={highlightMessage}
        registerApi={registerListApi}
        bubbleHandlers={{
          onReact: handleReact,
          onReply: handleReply,
          onEdit: handleEdit,
          onDelete: handleDelete,
        }}
      />
      {/* Keyed by thread so drafts/sending state never bleed across threads. */}
      {me && !canSend(me) ? (
        <p className="border-t border-[var(--chat-border)] bg-[var(--chat-surface)] p-3 text-center text-sm text-muted-foreground">
          Você não tem permissão para enviar mensagens. Fale com um administrador.
        </p>
      ) : (
      <Composer
        key={threadKey}
        conversation={conversation}
        account={account}
        replyingTo={replyingTo}
        onCancelReply={() => setReplyingTo(null)}
        addOptimistic={addOptimistic}
        removeOptimistic={removeOptimistic}
        refreshHead={refreshHead}
        patchConversation={patchConversation}
        messages={messages}
        messagesLoading={isLoading}
      />
      )}

      {canStartFlow && (
        <StartFlowDialog
          key={`fluxo:${threadKey}`}
          accountId={conversation.accountId}
          conversationId={conversation.id}
          open={flowOpen}
          setOpen={setFlowOpen}
          onStarted={() => void refreshHead()}
        />
      )}

      {/* WhatsApp Business Calling dial pad; mounted per open so its polling
          and state reset cleanly on close. */}
      {callOpen && canCall && conversation.participantId && (
        <CallDialpadDialog
          accountId={conversation.accountId}
          initialTo={`+${conversation.participantId.replace(/^\+/, '')}`}
          onClose={() => setCallOpen(false)}
        />
      )}

      {/* Telegram message edit */}
      <Dialog open={!!editing} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Editar mensagem</DialogTitle>
          </DialogHeader>
          <Textarea
            value={editText}
            onChange={(e) => setEditText(e.target.value)}
            rows={4}
            aria-label="Texto da mensagem editada"
          />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setEditing(null)} disabled={savingEdit}>
              Cancelar
            </Button>
            <Button onClick={() => void saveEdit()} disabled={savingEdit || !editText.trim()}>
              {savingEdit && <Loader2 className="size-4 animate-spin" />}
              Salvar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </main>
  );
}
