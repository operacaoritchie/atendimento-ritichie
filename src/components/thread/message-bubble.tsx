'use client';

import { useEffect, useRef, useState } from 'react';
import { Copy, MapPin, Pencil, Reply, Trash2, User } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { QUICK_REACTIONS, supportsDelete, supportsEdit, supportsReactions, supportsReply } from '@/lib/capabilities';
import { messagePreviewText, systemNotice } from '@/lib/format';
import {
  getContacts,
  getLocation,
  getQuickReplyBadge,
  getQuotedMessageId,
  getWaInteractive,
} from '@/lib/message-metadata';
import { safeHref } from '@/lib/media';
import { isOptimisticId } from '@/lib/optimistic';
import { cn } from '@/lib/utils';
import type { Conversation, Message } from '@/lib/types';
import { AttachmentView, isInlineImage } from './attachment';
import { DeliveryStatusIcon } from './delivery-status-icon';
import { EditedLabel } from './edited-label';
import { InteractivePreview } from './interactive-preview';

export interface MessageBubbleProps {
  msg: Message;
  conversation: Conversation;
  /** Resolve metadata.quotedMessageId to the quoted message (when loaded). */
  messageById: Map<string, Message>;
  highlighted: boolean;
  onQuoteClick: (id: string) => void;
  onReact: (msg: Message, emoji: string) => void;
  onReply: (msg: Message) => void;
  onEdit: (msg: Message) => void;
  onDelete: (msg: Message) => void;
  /** First bubble of a same-side run: gets the WhatsApp tail. */
  tail?: boolean;
}

/** Quick-reaction emoji + contextual action buttons, shared by the hover toolbar (sm+) and the long-press popover (touch). */
function MessageActionButtons({
  msg,
  canReact,
  canReply,
  canEdit,
  canDelete,
  onReact,
  onReply,
  onEdit,
  onDelete,
  onCopy,
  onAction,
}: {
  msg: Message;
  canReact: boolean;
  canReply: boolean;
  canEdit: boolean;
  canDelete: boolean;
  onReact: (msg: Message, emoji: string) => void;
  onReply: (msg: Message) => void;
  onEdit: (msg: Message) => void;
  onDelete: (msg: Message) => void;
  /** Copy the message text (touch menu only; on desktop the text is selectable). */
  onCopy?: () => void;
  /** Called after any action is selected (used to close the mobile popover). */
  onAction?: () => void;
}) {
  return (
    <>
      {canReact &&
        QUICK_REACTIONS.map((emoji) => (
          <button
            key={emoji}
            type="button"
            onClick={() => {
              onReact(msg, emoji);
              onAction?.();
            }}
            title={`Reagir ${emoji}`}
            aria-label={`Reagir ${emoji}`}
            className="px-0.5 text-base leading-none transition-transform hover:scale-125"
          >
            {emoji}
          </button>
        ))}
      {canReply && (
        <button
          type="button"
          onClick={() => {
            onReply(msg);
            onAction?.();
          }}
          title="Responder"
          aria-label="Responder"
          className="p-1 text-muted-foreground hover:text-foreground"
        >
          <Reply className="size-4" />
        </button>
      )}
      {onCopy && (
        <button
          type="button"
          onClick={() => {
            onCopy();
            onAction?.();
          }}
          title="Copiar"
          aria-label="Copiar mensagem"
          className="p-1 text-muted-foreground hover:text-foreground"
        >
          <Copy className="size-4" />
        </button>
      )}
      {canEdit && (
        <button
          type="button"
          onClick={() => {
            onEdit(msg);
            onAction?.();
          }}
          title="Editar"
          aria-label="Editar mensagem"
          className="p-1 text-muted-foreground hover:text-foreground"
        >
          <Pencil className="size-4" />
        </button>
      )}
      {canDelete && (
        <button
          type="button"
          onClick={() => {
            onDelete(msg);
            onAction?.();
          }}
          title="Apagar"
          aria-label="Apagar mensagem"
          className="p-1 text-muted-foreground hover:text-destructive"
        >
          <Trash2 className="size-4" />
        </button>
      )}
    </>
  );
}

export function MessageBubble({
  msg,
  conversation,
  messageById,
  highlighted,
  onQuoteClick,
  onReact,
  onReply,
  onEdit,
  onDelete,
  tail = true,
}: MessageBubbleProps) {
  const outgoing = msg.direction === 'outgoing';
  const platform = conversation.platform;
  const optimistic = isOptimisticId(msg.id);
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const quotedId = getQuotedMessageId(msg.metadata);
  const quoted = quotedId ? messageById.get(quotedId) : undefined;
  // Aviso em inglês no lugar do texto: mostra em português.
  const unsupported = msg.metadata?.unsupported as { type?: unknown } | undefined;
  const notice = outgoing ? null : systemNotice(msg.message, unsupported?.type);
  const shownText = notice?.long ?? msg.message;
  const badgeLabel = getQuickReplyBadge(msg.metadata);
  const waInteractive = getWaInteractive(msg.metadata);
  const location = getLocation(msg.metadata);
  const contacts = getContacts(msg.metadata);

  const canReact = supportsReactions(platform);
  const canReply = supportsReply(platform);
  const canEdit = outgoing && supportsEdit(platform);
  const canDelete = outgoing && supportsDelete(platform);
  // No toolbar on optimistic stubs: they have no server id to act on yet.
  const hasToolbar = !optimistic && (canReact || canReply || canEdit || canDelete);
  // On touch screens the actions live behind a long press, like in WhatsApp.
  const hasTouchMenu = hasToolbar || (!optimistic && Boolean(msg.message));

  // WhatsApp "photo only" bubble: just the picture(s), with the time laid over the corner.
  const photoOnly =
    !msg.message &&
    !quotedId &&
    !badgeLabel &&
    !waInteractive &&
    !location &&
    contacts.length === 0 &&
    !(msg.reactions && msg.reactions.length > 0) &&
    !!msg.attachments?.length &&
    msg.attachments.every(isInlineImage);

  // Time and ticks share the last line of the text when nothing else is in the way.
  const inlineMeta =
    Boolean(msg.message) &&
    !msg.isEdited &&
    !waInteractive &&
    !location &&
    contacts.length === 0 &&
    !(msg.reactions && msg.reactions.length > 0);

  const cancelPress = () => {
    if (pressTimer.current) {
      clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
  };
  const startPress = () => {
    if (!hasTouchMenu) return;
    cancelPress();
    pressTimer.current = setTimeout(() => {
      pressTimer.current = null;
      setMobileActionsOpen(true);
      if (typeof navigator !== 'undefined') navigator.vibrate?.(10);
    }, 450);
  };
  useEffect(() => cancelPress, []);

  const copyText = () => {
    if (shownText) void navigator.clipboard?.writeText(shownText);
  };

  const metaContent = (
    <>
      <span className={photoOnly ? 'opacity-95' : undefined}>
        {new Date(msg.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
      </span>
      {msg.isEdited && (
        <>
          <span className="opacity-60">·</span>
          <EditedLabel msg={msg} />
        </>
      )}
      {outgoing && (
        <DeliveryStatusIcon status={msg.deliveryStatus} error={msg.deliveryError} optimistic={optimistic} />
      )}
    </>
  );
  const metaColor = photoOnly
    ? 'text-white'
    : cn('text-[var(--wa-meta)]', outgoing && 'dark:text-white/60');

  return (
    <Popover open={mobileActionsOpen} onOpenChange={setMobileActionsOpen}>
      <div className={cn('group flex items-center gap-1', outgoing ? 'justify-end' : 'justify-start')}>
        {/* Desktop: reactions and actions appear beside the bubble on hover/focus.
            Touch: long-press the bubble (see the popover below). */}
        {hasToolbar && (
          <div
            className={cn(
              'hidden shrink-0 items-center gap-0.5 transition-opacity sm:flex sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100',
              outgoing ? 'order-first' : 'order-last',
            )}
          >
            <MessageActionButtons
              msg={msg}
              canReact={canReact}
              canReply={canReply}
              canEdit={canEdit}
              canDelete={canDelete}
              onReact={onReact}
              onReply={onReply}
              onEdit={onEdit}
              onDelete={onDelete}
            />
          </div>
        )}

        <PopoverAnchor asChild>
          <div
            data-message-id={msg.id}
            onTouchStart={startPress}
            onTouchEnd={cancelPress}
            onTouchMove={cancelPress}
            onTouchCancel={cancelPress}
            className={cn(
              'relative max-w-[85%] rounded-lg text-[#111b21] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)] transition-shadow sm:max-w-[70%] dark:text-[#e9edef]',
              outgoing ? 'bg-[var(--wa-out)]' : 'bg-[var(--wa-in)]',
              tail && (outgoing ? 'wa-tail wa-tail-out rounded-tr-none' : 'wa-tail wa-tail-in rounded-tl-none'),
              photoOnly ? 'p-1' : 'px-[9px] py-[6px]',
              hasTouchMenu && '[@media(hover:none)]:select-none',
              highlighted && 'ring-2 ring-primary/70',
            )}
          >
            {/* Quoted message this one replies to (WhatsApp context / Telegram reply). */}
            {quotedId && (
              <button
                type="button"
                onClick={() => onQuoteClick(quotedId)}
                className="mb-1 block w-full rounded-md border-l-4 border-emerald-500 bg-black/[0.06] px-2 py-1 text-left text-xs dark:bg-black/20"
              >
                <span className="block truncate font-medium text-emerald-700 dark:text-emerald-400">
                  {quoted
                    ? quoted.direction === 'outgoing'
                      ? 'Você'
                      : conversation.participantName || quoted.senderName || 'Mensagem'
                    : 'Mensagem'}
                </span>
                <span className="block truncate opacity-70">
                  {quoted ? messagePreviewText(quoted) : 'Mensagem original'}
                </span>
              </button>
            )}

            {badgeLabel && (
              <Badge variant="secondary" className="mb-1 rounded-full">
                {badgeLabel}
              </Badge>
            )}

            {msg.attachments && msg.attachments.length > 0 && (
              <div className={cn('space-y-2', !photoOnly && 'mb-1.5')}>
                {msg.attachments.map((att, i) => (
                  <AttachmentView key={att.id ?? i} att={att} platform={platform} />
                ))}
              </div>
            )}

            {msg.message && (
              <div className="relative">
                <p className="whitespace-pre-wrap break-words text-[14.2px] leading-[19px]">
                  {notice ? <em className="opacity-80">{shownText}</em> : shownText}
                  {inlineMeta && (
                    <span
                      aria-hidden
                      className={cn('inline-block h-0 align-bottom', outgoing ? 'w-[4.6rem]' : 'w-[2.6rem]')}
                    />
                  )}
                </p>
                {inlineMeta && (
                  <div
                    className={cn(
                      'absolute bottom-0 right-0 flex items-center gap-1 text-xs leading-none',
                      metaColor,
                    )}
                  >
                    {metaContent}
                  </div>
                )}
              </div>
            )}

            {waInteractive && <InteractivePreview meta={waInteractive} />}

            {/* Location pin card (opens Google Maps). */}
            {location && (
              <a
                href={safeHref(
                  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${location.latitude},${location.longitude}`)}`,
                )}
                target="_blank"
                rel="nofollow noopener noreferrer"
                className="mt-1 flex items-center gap-2 rounded-lg border border-foreground/15 bg-foreground/5 p-2 text-sm hover:opacity-90"
              >
                <MapPin className="size-4 shrink-0" />
                <span className="min-w-0">
                  <span className="block truncate font-medium">{location.name || 'Localização'}</span>
                  {location.address && (
                    <span className="block truncate text-xs opacity-70">{location.address}</span>
                  )}
                </span>
              </a>
            )}

            {contacts.map((contact, i) => (
              <div
                key={i}
                className="mt-1 flex items-center gap-2 rounded-lg border border-foreground/15 bg-foreground/5 p-2 text-sm"
              >
                <User className="size-4 shrink-0" />
                <span className="min-w-0">
                  <span className="block truncate font-medium">{contact.formattedName}</span>
                  {contact.phone && <span className="block truncate text-xs opacity-70">{contact.phone}</span>}
                </span>
              </div>
            ))}

            {msg.reactions && msg.reactions.length > 0 && (
              <div className="mt-1 flex flex-wrap gap-1">
                {msg.reactions.map((r, i) => (
                  <span
                    key={i}
                    className="inline-flex items-center rounded-full bg-foreground/10 px-1.5 py-0.5 text-xs"
                    title={r.fromMe ? 'Você reagiu' : 'O contato reagiu'}
                  >
                    {r.emoji}
                  </span>
                ))}
              </div>
            )}

            {!inlineMeta && (
              <div
                className={cn(
                  'flex items-center justify-end gap-1 text-xs leading-none',
                  metaColor,
                  photoOnly
                    ? 'pointer-events-none absolute bottom-2 right-2.5 rounded-full bg-black/45 px-1.5 py-1'
                    : 'mt-1',
                )}
              >
                {metaContent}
              </div>
            )}
          </div>
        </PopoverAnchor>
      </div>

      {hasTouchMenu && (
        <PopoverContent
          side="top"
          align={outgoing ? 'end' : 'start'}
          className="flex w-auto items-center gap-0.5 p-1.5"
        >
          <MessageActionButtons
            msg={msg}
            canReact={canReact}
            canReply={canReply}
            canEdit={canEdit}
            canDelete={canDelete}
            onReact={onReact}
            onReply={onReply}
            onEdit={onEdit}
            onDelete={onDelete}
            onCopy={msg.message ? copyText : undefined}
            onAction={() => setMobileActionsOpen(false)}
          />
        </PopoverContent>
      )}
    </Popover>
  );
}
