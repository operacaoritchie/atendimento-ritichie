'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Copy, History, MoreHorizontal, Play, Plus, Power, Trash2, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { useConfirm } from '@/components/confirm-dialog';
import { BlockPanel } from '@/components/flows/block-panel';
import type { BoardHandle } from '@/components/flows/flow-board';
import { PublishDialog } from '@/components/flows/publish-dialog';
import { TestPanel } from '@/components/flows/test-panel';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { FlowConflict, loadLiveVersion, saveFlowDraft, useFlowActions, useFlowStats, type FlowContext, type FlowDraft } from '@/hooks/useFlows';
import { BLOCK_COLOR, BLOCK_W, cleanEdges, connect, DRAG_TYPE, freeSpot, lastInLine, MORE_BLOCKS, newBlock, PALETTE } from '@/lib/flows/blocks';
import { TYPE_LABEL, type FlowEdge, type FlowNode, type FlowNodeData, type NodeType } from '@/lib/flows/types';
import { outputsOf, validateFlow, type FlowIssue } from '@/lib/flows/validate';
import { cn } from '@/lib/utils';

const FlowBoard = dynamic(() => import('@/components/flows/flow-board'), { ssr: false, loading: () => <Skeleton className="h-full w-full rounded-none" /> });

interface Drawing {
  name: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
}
type SaveState = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict';
const SAVE_LABEL: Record<SaveState, string> = {
  saved: 'Salvo',
  dirty: 'Salvando…',
  saving: 'Salvando…',
  error: 'Não salvou. Tentando de novo…',
  conflict: 'Não salvou',
};
const UNDO_LIMIT = 50;

function PaletteItem({ type, onAdd }: { type: NodeType; onAdd: (t: NodeType) => void }) {
  return (
    <button
      type="button"
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, type);
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onClick={() => onAdd(type)}
      className={cn(
        'flex h-11 w-full cursor-grab items-center gap-2.5 rounded-lg border px-3 text-left text-[13px] font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 active:cursor-grabbing',
        type === 'lead' ? 'border-[var(--flow-lead-border)]! bg-[var(--flow-lead-bg)]' : 'border-[var(--flow-border)]! bg-[var(--chat-surface)] hover:bg-[var(--chat-hover)]',
      )}
    >
      <span className="size-2.5 flex-none rounded-[3px]" style={{ background: BLOCK_COLOR[type] }} aria-hidden />
      {TYPE_LABEL[type]}
    </button>
  );
}

function Palette({ onAdd, className }: { onAdd: (t: NodeType) => void; className?: string }) {
  return (
    <div className={className}>
      {PALETTE.map((t) => (
        <PaletteItem key={t} type={t} onAdd={onAdd} />
      ))}
      <details className="group col-span-full">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-[13px] font-medium text-muted-foreground outline-none focus-visible:underline [&::-webkit-details-marker]:hidden">
          <Plus className="size-4 transition-transform group-open:rotate-45" aria-hidden /> Mais blocos
        </summary>
        <div className="grid grid-cols-2 gap-[7px] lg:grid-cols-1">
          {MORE_BLOCKS.map((t) => (
            <PaletteItem key={t} type={t} onAdd={onAdd} />
          ))}
        </div>
      </details>
    </div>
  );
}

export function FlowEditor({ draft, ctx, onReload }: { draft: FlowDraft; ctx: FlowContext; onReload: () => void }) {
  const router = useRouter();
  const actions = useFlowActions();
  const { ask, dialog } = useConfirm();
  const board = useRef<BoardHandle>(null);

  const [doc, setDoc] = useState<Drawing>({ name: draft.name, nodes: draft.nodes, edges: draft.edges });
  const [past, setPast] = useState<Drawing[]>([]);
  const [undos, setUndos] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [mode, setMode] = useState<'edit' | 'test'>('edit');
  const [visited, setVisited] = useState<Set<string> | null>(null);
  const [adding, setAdding] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [live, setLive] = useState(draft.live_version);
  const [save, setSave] = useState<SaveState>('saved');
  // O que está no ar é igual ao desenho? O servidor sabe ao abrir; depois, qualquer mudança conta.
  const [changed, setChanged] = useState(() => ctx.flows.find((f) => f.id === draft.id)?.dirty ?? false);

  // ── Salvar sozinho ──
  const docRef = useRef(doc);
  const savedRef = useRef(doc);
  const revision = useRef(draft.updated_at);
  const running = useRef<Promise<boolean> | null>(null);
  const stuck = useRef(false);
  useEffect(() => {
    docRef.current = doc;
  }, [doc]);

  /** Grava o que falta. Um envio de cada vez; o que mudar no meio vai no próximo. */
  const flush = useCallback(async (): Promise<boolean> => {
    if (stuck.current) return false;
    if (running.current) await running.current;
    if (docRef.current === savedRef.current) return true;
    const job = (async () => {
      const now = docRef.current;
      setSave('saving');
      try {
        revision.current = await saveFlowDraft({ id: draft.id, name: now.name.trim() || draft.name, nodes: now.nodes, edges: now.edges, updated_at: revision.current });
        savedRef.current = now;
        setSave(docRef.current === now ? 'saved' : 'dirty');
        return true;
      } catch (err) {
        stuck.current = err instanceof FlowConflict;
        setSave(stuck.current ? 'conflict' : 'error');
        return false;
      }
    })();
    running.current = job;
    const ok = await job;
    running.current = null;
    return ok;
  }, [draft.id, draft.name]);

  useEffect(() => {
    if (doc === savedRef.current || stuck.current) return;
    setSave('dirty');
    setChanged(true);
    const timer = setTimeout(() => void flush(), 900);
    return () => clearTimeout(timer);
  }, [doc, flush]);
  useEffect(() => {
    if (save !== 'error') return;
    const timer = setTimeout(() => void flush(), 5000);
    return () => clearTimeout(timer);
  }, [save, flush]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (docRef.current !== savedRef.current) e.preventDefault();
    };
    const hide = () => document.visibilityState === 'hidden' && void flush();
    window.addEventListener('beforeunload', warn);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('visibilitychange', hide);
      void flush();
    };
  }, [flush]);

  // ── Mudanças no desenho ──
  const lastEdit = useRef({ key: '', at: 0 });
  /** Guarda o passo para o Desfazer. Digitação seguida no mesmo bloco conta como um passo só. */
  const remember = useCallback((key = '') => {
    const now = Date.now();
    const same = key !== '' && lastEdit.current.key === key && now - lastEdit.current.at < 1500;
    lastEdit.current = { key, at: now };
    if (!same) setPast((p) => [...p.slice(1 - UNDO_LIMIT), docRef.current]);
  }, []);
  const change = useCallback((fn: (d: Drawing) => Drawing, key?: string) => {
    remember(key);
    setDoc(fn);
  }, [remember]);
  const undo = useCallback(() => {
    const last = past.at(-1);
    if (!last) return;
    lastEdit.current = { key: '', at: 0 };
    setPast((p) => p.slice(0, -1));
    setDoc(last);
    setUndos((n) => n + 1);
    setSelected((s) => (last.nodes.some((n) => n.id === s) ? s : null));
  }, [past]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.key.toLowerCase() !== 'z') return;
      if ((e.target as HTMLElement).closest('input, textarea, [contenteditable]')) return;
      e.preventDefault();
      undo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo]);

  function addBlock(type: NodeType, at?: { x: number; y: number }) {
    // Tocado na lista: entra depois do bloco escolhido (ou do último da linha) e já nasce ligado.
    const open = (n: FlowNode) => outputsOf(n).find((o) => !doc.edges.some((e) => e.source === n.id && (e.sourceHandle ?? null) === (o.handle ?? null)));
    const from = at ? undefined : (doc.nodes.find((n) => n.id === selected) ?? lastInLine(doc.nodes, doc.edges));
    const out = from && open(from);
    const want = at ?? (from ? { x: from.position.x + BLOCK_W + 62, y: from.position.y } : (board.current?.center() ?? { x: 0, y: 0 }));
    const block = newBlock(type, at ?? freeSpot(doc.nodes, want));
    change((d) => ({ ...d, nodes: [...d.nodes, block], edges: from && out ? connect(d.edges, from.id, block.id, out.handle) : d.edges }));
    setAdding(false);
    setMode('edit');
    setSelected(block.id);
    if (!at) requestAnimationFrame(() => requestAnimationFrame(() => board.current?.focus(block.id)));
  }
  const setData = (id: string, data: FlowNodeData) =>
    change((d) => {
      const nodes = d.nodes.map((n) => (n.id === id ? { ...n, data } : n));
      return { ...d, nodes, edges: cleanEdges(nodes, d.edges) };
    }, `data:${id}`);
  const removeNode = (id: string) => {
    if (doc.nodes.find((n) => n.id === id)?.type === 'trigger') return;
    change((d) => {
      const nodes = d.nodes.filter((n) => n.id !== id);
      return { ...d, nodes, edges: cleanEdges(nodes, d.edges) };
    });
    setSelected(null);
  };

  // ── Conferência e publicação ──
  const issues = useMemo<FlowIssue[]>(() => (ctx.ready ? validateFlow(doc.nodes, doc.edges, ctx.known, draft.id) : []), [doc.nodes, doc.edges, ctx, draft.id]);
  const marks = useMemo(() => {
    const m = new Map<string, 'error' | 'warning'>();
    for (const i of issues) if (i.nodeId && m.get(i.nodeId) !== 'error') m.set(i.nodeId, i.level);
    return m;
  }, [issues]);
  const stats = useFlowStats(live ? draft.id : null);
  const people = live ? (stats.data?.nodes ?? null) : null;

  async function publish() {
    if (!(await flush())) return toast.error('O fluxo não foi salvo. Tente de novo.');
    try {
      const version = await actions.publish.mutateAsync({ id: draft.id, updated_at: revision.current });
      setLive(version);
      setChanged(docRef.current !== savedRef.current);
      setPublishing(false);
      toast.success('Fluxo no ar');
    } catch {
      // o aviso de erro já saiu no hook
    }
  }
  async function turnOff() {
    const ok = await ask({ title: 'Tirar este fluxo do ar?', description: 'Ninguém novo entra, e quem está no meio para de receber. O desenho continua aqui.', confirmLabel: 'Tirar do ar', destructive: true });
    if (!ok) return;
    const stopped = await actions.unpublish.mutateAsync(draft.id).catch(() => null);
    if (stopped === null) return;
    setLive(null);
    toast.success(stopped ? `Fluxo fora do ar. ${stopped} ${stopped === 1 ? 'pessoa estava' : 'pessoas estavam'} no meio.` : 'Fluxo fora do ar');
  }
  async function backToLive() {
    const ok = await ask({ title: 'Voltar ao que está no ar?', description: 'As mudanças ainda não publicadas saem do desenho. Dá para desfazer.', confirmLabel: 'Voltar' });
    if (!ok || !live) return;
    const version = await loadLiveVersion(draft.id, live).catch(() => null);
    if (!version) return toast.error('Não foi possível abrir a versão que está no ar.');
    change(() => version);
    setUndos((n) => n + 1);
    setSelected(null);
  }
  async function duplicate() {
    if (!(await flush())) return;
    const id = await actions.duplicate.mutateAsync(draft.id).catch(() => null);
    if (id) router.push(`/flows/${id}`);
  }
  async function remove() {
    const ok = await ask({ title: `Excluir o fluxo “${doc.name}”?`, description: 'O desenho e os números dele somem. Os leads que ele criou continuam no CRM.', confirmLabel: 'Excluir', destructive: true });
    if (!ok) return;
    const done = await actions.remove.mutateAsync(draft.id).then(() => true, () => false);
    if (!done) return;
    savedRef.current = docRef.current; // nada mais a salvar
    router.push('/flows');
  }

  const node = doc.nodes.find((n) => n.id === selected);
  const panelOpen = mode === 'test' || !!node;
  const badge = !live ? { text: 'Rascunho', cls: 'bg-muted text-foreground' } : changed ? { text: 'No ar · falta publicar', cls: 'bg-[var(--chat-warning-bg)] text-[var(--chat-warning-fg)]' } : { text: 'No ar', cls: 'bg-[#2f6f4f] text-white' };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-none flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-[var(--chat-border)] bg-[var(--chat-surface)] px-2 py-1.5 sm:px-4">
        <Button asChild variant="ghost" size="icon" className="size-10">
          <Link href="/flows" aria-label="Voltar para os fluxos">
            <ArrowLeft className="size-4" />
          </Link>
        </Button>
        <input
          aria-label="Nome do fluxo"
          maxLength={120}
          value={doc.name}
          onChange={(e) => change((d) => ({ ...d, name: e.target.value }), 'name')}
          className="h-9 min-w-0 flex-1 rounded-md border border-transparent! bg-transparent px-2 text-[15px] font-bold outline-none hover:border-input! focus-visible:border-ring! focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:max-w-80 sm:flex-initial sm:basis-80"
        />
        {/* No celular o nome e o menu ficam em cima; estado e botões, na linha de baixo. */}
        <div className="order-1 flex w-full items-center gap-1.5 sm:order-none sm:w-auto sm:flex-1">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5 pl-2 sm:flex-row sm:items-center sm:gap-2 sm:pl-0">
            <span className={cn('w-fit max-w-full truncate rounded-full px-2.5 py-0.5 text-xs font-semibold', badge.cls)}>{badge.text}</span>
            <span className={cn('text-xs', save === 'error' || save === 'conflict' ? 'text-destructive' : 'text-muted-foreground')} role="status">
              {SAVE_LABEL[save]}
            </span>
          </div>
          <Button variant="ghost" size="icon" className="size-10" disabled={!past.length} onClick={undo} aria-label="Desfazer" title="Desfazer">
            <Undo2 className="size-4" />
          </Button>
          <Button
            variant="outline"
            className={cn('h-10', mode === 'test' && 'border-[var(--flow-gold)]! bg-[var(--flow-lead-bg)]')}
            aria-pressed={mode === 'test'}
            aria-label="Testar"
            onClick={() => {
              setMode((m) => (m === 'test' ? 'edit' : 'test'));
              setVisited(mode === 'test' ? null : new Set());
              setSelected(null);
              setAdding(false);
            }}
          >
            <Play className="sm:hidden" /> <span className="hidden sm:inline">Testar</span>
          </Button>
          <Button className="h-10" disabled={!ctx.ready || save === 'conflict' || (!!live && !changed)} onClick={() => setPublishing(true)}>
            Publicar
          </Button>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="size-10" aria-label="Mais opções do fluxo">
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            {live && changed && (
              <DropdownMenuItem onSelect={() => void backToLive()}>
                <History /> Voltar ao que está no ar
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => void duplicate()}>
              <Copy /> Duplicar
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {live ? (
              <DropdownMenuItem onSelect={() => void turnOff()}>
                <Power /> Tirar do ar
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem variant="destructive" onSelect={() => void remove()}>
                <Trash2 /> Excluir
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {save === 'conflict' && (
        <div role="alert" className="flex flex-wrap items-center gap-3 bg-[var(--chat-warning-bg)] px-4 py-2 text-sm text-[var(--chat-warning-fg)]">
          Este fluxo foi mudado em outra janela. Recarregue para continuar do que está salvo.
          <Button size="sm" variant="outline" className="h-9 text-foreground" onClick={onReload}>
            Recarregar
          </Button>
        </div>
      )}

      <div className="relative flex min-h-0 flex-1">
        <aside aria-label="Blocos" className="hidden w-[210px] flex-none overflow-y-auto border-r border-[var(--chat-border)] bg-[var(--flow-side)] p-3.5 lg:block">
          <h2 className="text-[13px] font-bold">Blocos</h2>
          <p className="mt-1 mb-2.5 text-xs leading-snug text-muted-foreground">Arraste para o quadro ou toque para adicionar.</p>
          <Palette onAdd={addBlock} className="space-y-[7px]" />
        </aside>

        <div className="relative min-w-0 flex-1 bg-[var(--chat-canvas)]">
          <FlowBoard
            ref={board}
            nodes={doc.nodes}
            edges={doc.edges}
            selectedId={selected}
            names={ctx.names}
            people={people}
            issues={marks}
            visited={visited}
            onSelect={(id) => {
              if (mode === 'test') return;
              setSelected(id);
              setAdding(false);
            }}
            onMoveStart={() => remember()}
            onMove={(moves) => setDoc((d) => ({ ...d, nodes: d.nodes.map((n) => (moves.has(n.id) ? { ...n, position: moves.get(n.id)! } : n)) }))}
            onConnect={(source, target, handle) => change((d) => ({ ...d, edges: connect(d.edges, source, target, handle) }))}
            onRemoveEdge={(id) => change((d) => ({ ...d, edges: d.edges.filter((e) => e.id !== id) }))}
            onRemoveNode={removeNode}
            onDropBlock={addBlock}
          />
          <p className="pointer-events-none absolute bottom-3 left-4 hidden max-w-md text-xs leading-normal text-muted-foreground lg:block">
            Mova os blocos pelo corpo. Puxe a bolinha dourada até outro bloco para ligar.
          </p>
          {!panelOpen && !adding && (
            <Button className="absolute bottom-4 left-4 h-12 rounded-full px-5 shadow-lg lg:hidden" onClick={() => setAdding(true)}>
              <Plus /> Bloco
            </Button>
          )}
        </div>

        {/* No celular o painel sobe por cima do quadro; no computador fica ao lado. */}
        {(panelOpen || adding) && (
          <button type="button" aria-label="Fechar" tabIndex={-1} className="absolute inset-0 z-10 bg-black/30 lg:hidden" onClick={() => { setSelected(null); setAdding(false); if (mode === 'test') { setMode('edit'); setVisited(null); } }} />
        )}
        {adding && (
          <div className="absolute inset-x-0 bottom-0 z-20 max-h-[75%] overflow-y-auto rounded-t-2xl border-t border-[var(--chat-border)] bg-[var(--chat-surface)] p-4 pb-6 lg:hidden" role="dialog" aria-label="Adicionar bloco">
            <h2 className="mb-3 text-base font-bold">Adicionar bloco</h2>
            <Palette onAdd={addBlock} className="grid grid-cols-2 gap-[7px]" />
          </div>
        )}
        <aside
          aria-label={mode === 'test' ? 'Teste do fluxo' : 'Configurar o bloco'}
          className={cn(
            'z-20 overflow-y-auto border-[var(--chat-border)] bg-[var(--chat-surface)] lg:static lg:block lg:max-h-none lg:w-[340px] lg:flex-none lg:rounded-none lg:border-t-0 lg:border-l',
            panelOpen ? 'absolute inset-x-0 bottom-0 block max-h-[80%] rounded-t-2xl border-t' : 'hidden',
            mode === 'test' && 'h-[80%] lg:h-auto',
          )}
        >
          {mode === 'test' ? (
            <TestPanel
              flow={{ id: draft.id, name: doc.name, version: 0, nodes: doc.nodes, edges: doc.edges }}
              ctx={ctx}
              onVisited={(ids) => setVisited(new Set(ids))}
              onClose={() => {
                setMode('edit');
                setVisited(null);
              }}
            />
          ) : node ? (
            <BlockPanel
              key={`${node.id}:${undos}`}
              node={node}
              nodes={doc.nodes}
              edges={doc.edges}
              ctx={ctx}
              flowId={draft.id}
              issues={issues.filter((i) => i.nodeId === node.id)}
              onChange={(data) => setData(node.id, data)}
              onLink={(handle, target) => change((d) => ({ ...d, edges: connect(d.edges, node.id, target, handle) }))}
              onRemove={() => removeNode(node.id)}
              onClose={() => setSelected(null)}
            />
          ) : (
            <p className="p-4 text-sm leading-normal text-muted-foreground">Toque em um bloco para editar o que ele faz.</p>
          )}
        </aside>
      </div>

      {publishing && (
        <PublishDialog
          issues={issues}
          live={!!live}
          pending={actions.publish.isPending}
          onPublish={() => void publish()}
          onClose={() => setPublishing(false)}
          onGoTo={(id) => {
            setPublishing(false);
            setMode('edit');
            setVisited(null);
            setSelected(id);
            board.current?.focus(id);
          }}
        />
      )}
      {dialog}
    </div>
  );
}
