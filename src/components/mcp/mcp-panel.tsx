'use client';

import { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { useConfirm } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Disclosure } from '@/components/ui/disclosure';
import { Skeleton } from '@/components/ui/skeleton';
import { useMe } from '@/hooks/useCrm';
import { useMcpGrants, useMcpSettings, useRevokeMcpGrant, useSaveMcpSettings, type McpGrant } from '@/hooks/useMcp';
import {
  MCP_KIND_TITLE,
  MCP_NEVER,
  MCP_TOOLS,
  kindEnabled,
  switchesSummary,
  type McpSwitches,
  type McpToolKind,
} from '@/lib/mcp/catalog';
import { cn } from '@/lib/utils';

const TONE_CLASS = {
  off: 'bg-muted text-muted-foreground',
  read: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
  write: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
  send: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
} as const;

const KINDS: McpToolKind[] = ['read', 'write', 'send'];

function formatDay(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

/** Endereço do servidor MCP deste CRM, para colar no aplicativo de IA. */
function Address() {
  // Só no navegador: no servidor não há como saber o endereço público.
  const [url, setUrl] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => setUrl(`${window.location.origin}/api/mcp`), []);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      toast.error('Não foi possível copiar. Selecione o endereço e copie à mão.');
    }
  };

  return (
    <div>
      <p className="text-sm font-medium" id="mcp-endereco">
        Endereço para conectar
      </p>
      <div className="mt-2 flex items-center gap-2">
        <code
          aria-labelledby="mcp-endereco"
          translate="no"
          className="min-w-0 flex-1 rounded-lg border border-[var(--chat-border)] bg-[var(--chat-input)] px-3 py-2 text-xs break-all select-all"
        >
          {url || '…'}
        </code>
        <Button variant="outline" size="sm" disabled={!url} onClick={() => void copy()} className="flex-none">
          {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
          {copied ? 'Copiado' : 'Copiar'}
        </Button>
      </div>
      <ol className="mt-3 list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
        <li>No aplicativo de IA (o Claude, por exemplo), adicione um conector personalizado e cole este endereço.</li>
        <li>Ele abre o login do Zerncrm. Entre com o seu e-mail e a sua senha.</li>
        <li>Confira o nome do aplicativo e toque em Permitir.</li>
      </ol>
    </div>
  );
}

function Switch({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className={cn('flex items-start gap-2 text-sm', disabled && 'opacity-60')}>
      <input
        type="checkbox"
        className="mt-0.5 size-4 flex-none accent-primary"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        {label}
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </span>
    </label>
  );
}

function ToolList({ s }: { s: McpSwitches }) {
  return (
    <Disclosure
      title="O que o assistente pode fazer"
      hint="Consultar, alterar dados e enviar mensagens, e o que ele nunca faz"
    >
      <div className="divide-y divide-[var(--chat-border)] rounded-lg border border-[var(--chat-border)]">
        {KINDS.map((kind) => {
          const on = kindEnabled(kind, s);
          return (
            <div key={kind} className="px-3 py-2.5">
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm font-medium">{MCP_KIND_TITLE[kind]}</p>
                <span
                  className={cn(
                    'rounded-full px-2 py-0.5 text-xs font-medium',
                    on ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400' : 'bg-muted text-muted-foreground',
                  )}
                >
                  {on ? 'Ligado' : 'Desligado'}
                </span>
              </div>
              <ul className={cn('mt-1.5 space-y-1 text-xs text-muted-foreground', !on && 'opacity-60')}>
                {MCP_TOOLS.filter((t) => t.kind === kind).map((t) => (
                  <li key={t.name}>
                    {t.label}
                    {t.who ? ` (só ${t.who})` : ''}
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Nunca faz: {MCP_NEVER.charAt(0).toLowerCase() + MCP_NEVER.slice(1)}</p>
    </Disclosure>
  );
}

function Grants() {
  const grants = useMcpGrants();
  const revoke = useRevokeMcpGrant();
  const { ask, dialog } = useConfirm();

  const disconnect = async (g: McpGrant) => {
    const ok = await ask({
      title: `Desconectar ${g.name}?`,
      description:
        'O aplicativo perde o acesso ao CRM com o seu login. Um acesso já aberto pode durar até cerca de 1 hora. Para conectar de novo, é só repetir o passo a passo.',
      confirmLabel: 'Desconectar',
      destructive: true,
    });
    if (!ok) return;
    revoke.mutate(g.clientId, {
      onSuccess: () => toast.success(`${g.name} desconectado`),
      onError: (err) => toast.error(err instanceof Error ? err.message : 'Não foi possível desconectar'),
    });
  };

  return (
    <div>
      <p className="text-sm font-medium">Aplicativos conectados com o seu login</p>
      <div className="mt-2">
        {grants.isLoading ? (
          <Skeleton className="h-12 w-full rounded-lg" />
        ) : grants.isError ? (
          <div className="flex items-center justify-between gap-3 text-sm">
            <p className="text-muted-foreground">Não foi possível listar os aplicativos.</p>
            <Button variant="ghost" size="sm" onClick={() => void grants.refetch()}>
              Tentar de novo
            </Button>
          </div>
        ) : (grants.data ?? []).length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nenhum ainda. Depois de conectar, o aplicativo aparece aqui e você pode desconectar quando quiser.
          </p>
        ) : (
          <ul className="divide-y divide-[var(--chat-border)] rounded-lg border border-[var(--chat-border)]">
            {(grants.data ?? []).map((g) => (
              <li key={g.clientId} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium" translate="no">
                    {g.name}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {g.host ? <span translate="no">{g.host} · </span> : null}
                    conectado em {formatDay(g.grantedAt)}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="flex-none"
                  disabled={revoke.isPending}
                  onClick={() => void disconnect(g)}
                >
                  Desconectar
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Cada pessoa da equipe vê e desconecta só os aplicativos dela.</p>
      {dialog}
    </div>
  );
}

/** Integrações: o servidor MCP do CRM (assistente de IA conectado com o login da pessoa). */
export function McpPanel() {
  const { data: me } = useMe();
  const isAdmin = me?.role === 'admin';
  const settings = useMcpSettings(!!me);
  const save = useSaveMcpSettings();
  const { ask, dialog } = useConfirm();
  const s = settings.data;

  const change = (patch: Partial<McpSwitches>, ok: string) =>
    save.mutate(patch, {
      onSuccess: () => toast.success(ok),
      onError: (err) => toast.error(err instanceof Error ? err.message : 'Não foi possível salvar'),
    });

  const toggleSend = async (next: boolean) => {
    if (!next) return change({ allow_send: false }, 'Envio de mensagens desligado');
    const ok = await ask({
      title: 'Deixar o assistente enviar mensagens?',
      description:
        'Ele vai poder mandar texto de verdade aos leads, pelo WhatsApp e pelo Instagram, em nome de quem estiver conectado. É orientado a confirmar o destinatário e o texto antes, mas uma mensagem enviada não volta. Você pode desligar aqui a qualquer momento.',
      confirmLabel: 'Ligar envio',
    });
    if (ok) change({ allow_send: true }, 'Envio de mensagens ligado');
  };

  const header = (
    <div>
      <h2 className="text-sm font-semibold">Assistente de IA (MCP)</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Conecta um assistente, como o Claude, ao CRM. Ele entra com o login de cada pessoa: vê e altera só o que ela pode.
      </p>
    </div>
  );

  if (settings.isLoading || (!s && !settings.isError)) {
    return (
      <section className="mt-8" id="assistente">
        {header}
        <Skeleton className="mt-3 h-40 w-full rounded-xl" />
      </section>
    );
  }

  if (!s) {
    return (
      <section className="mt-8" id="assistente">
        {header}
        <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface)] p-4 text-sm">
          <p className="text-muted-foreground">Não foi possível carregar a configuração do assistente.</p>
          <Button variant="ghost" size="sm" onClick={() => void settings.refetch()}>
            Tentar de novo
          </Button>
        </div>
      </section>
    );
  }

  const summary = switchesSummary(s);
  const busy = save.isPending;

  return (
    <section className="mt-8" id="assistente">
      <div className="flex items-start justify-between gap-3">
        {header}
        <span className={cn('flex-none rounded-full px-2.5 py-1 text-xs font-medium', TONE_CLASS[summary.tone])}>
          {summary.text}
        </span>
      </div>

      <div className="mt-3 space-y-5 rounded-xl border border-[var(--chat-border)] bg-[var(--chat-surface)] p-4">
        <Address />

        <div className="space-y-3 border-t border-[var(--chat-border)] pt-4">
          <p className="text-sm font-medium">Permissões do assistente</p>
          {isAdmin ? (
            <>
              <Switch
                label="Assistente ligado"
                hint="Desligado, ele para na hora para toda a equipe, inclusive a consulta."
                checked={s.enabled}
                disabled={busy}
                onChange={(next) => change({ enabled: next }, next ? 'Assistente ligado' : 'Assistente desligado')}
              />
              <Switch
                label="Pode alterar dados"
                hint="Mover leads de etapa, etiquetar, criar e renomear pipelines, etapas e etiquetas. Não exclui nada."
                checked={s.allow_write}
                disabled={busy || !s.enabled}
                onChange={(next) => change({ allow_write: next }, next ? 'Alterações ligadas' : 'Alterações desligadas')}
              />
              <Switch
                label="Pode enviar mensagens aos leads"
                hint="Texto de verdade pelo WhatsApp e pelo Instagram. Uma mensagem enviada não volta."
                checked={s.allow_send}
                disabled={busy || !s.enabled}
                onChange={(next) => void toggleSend(next)}
              />
            </>
          ) : (
            <p className="text-xs text-muted-foreground">Só o administrador liga ou desliga o que o assistente pode fazer.</p>
          )}
        </div>

        <div className="border-t border-[var(--chat-border)] pt-4">
          <ToolList s={s} />
        </div>

        <div className="border-t border-[var(--chat-border)] pt-4">
          <Grants />
        </div>
      </div>
      {dialog}
    </section>
  );
}
