import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Bloco que abre e fecha (details nativo: funciona com teclado e leitor de tela sem script).
 * Serve para o que é longo e consultado de vez em quando, como listas de referência e painéis de saúde.
 */
export function Disclosure({
  title,
  hint,
  badge,
  defaultOpen = false,
  className,
  children,
}: {
  title: string;
  /** Uma linha curta sob o título, visível mesmo com o bloco fechado. */
  hint?: ReactNode;
  /** Etiqueta à direita do título (ex.: "2 com erro"). */
  badge?: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <details
      open={defaultOpen}
      className={cn('group rounded-lg border border-[var(--chat-border)]', className)}
    >
      <summary
        className={cn(
          'flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-3 py-2',
          'hover:bg-[var(--chat-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
          '[&::-webkit-details-marker]:hidden',
        )}
      >
        <span className="min-w-0">
          <span className="block text-sm font-medium">{title}</span>
          {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
        </span>
        <span className="flex flex-none items-center gap-2">
          {badge}
          <ChevronDown
            aria-hidden="true"
            className="size-4 text-muted-foreground transition-transform group-open:rotate-180"
          />
        </span>
      </summary>
      <div className="border-t border-[var(--chat-border)] px-3 py-3">{children}</div>
    </details>
  );
}
