import { ArrowRightLeft, BellOff, Bot, FileText, GitBranch, Headset, Hourglass, MessageCircleQuestion, MessageSquare, MessagesSquare, Shuffle, Smartphone, Tag, UserPlus, Zap, type LucideIcon } from 'lucide-react';
import { BLOCK_COLOR } from '@/lib/flows/blocks';
import type { NodeType } from '@/lib/flows/types';
import { cn } from '@/lib/utils';

export const BLOCK_ICON: Record<NodeType, LucideIcon> = {
  trigger: Zap,
  agent: Bot,
  message: MessageSquare,
  question: MessageCircleQuestion,
  commentReply: MessagesSquare,
  whatsapp: Smartphone,
  condition: GitBranch,
  delay: Hourglass,
  split: Shuffle,
  goTo: ArrowRightLeft,
  setField: FileText,
  tag: Tag,
  lead: UserPlus,
  handoff: Headset,
  optOut: BellOff,
};

/** O ícone do bloco no quadradinho com a cor dele. */
export function BlockIcon({ type, className }: { type: NodeType; className?: string }) {
  const Icon = BLOCK_ICON[type];
  return (
    <span className={cn('grid size-7 flex-none place-items-center rounded-md text-white', className)} style={{ background: BLOCK_COLOR[type] }} aria-hidden>
      <Icon className={cn('size-4', type === 'agent' && 'text-[#f0c766]')} />
    </span>
  );
}
