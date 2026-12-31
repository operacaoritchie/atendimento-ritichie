'use client';

import '@xyflow/react/dist/base.css';
import { createContext, useContext, useImperativeHandle, useMemo, useState, type Ref } from 'react';
import {
  Background,
  BaseEdge,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useInternalNode,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeChange,
  type NodeProps,
} from '@xyflow/react';
import { AlertTriangle, AudioLines, Clock, ExternalLink, FileText, Image as ImageIcon, Video } from 'lucide-react';
import { BLOCK_ICON } from '@/components/flows/block-icon';
import { BLOCK_COLOR, BLOCK_W, blockBody, blockHeight, blockTitle, BODY_GAP, BODY_PAD, bodyHeight, DRAG_TYPE, farthestZoom, HEAD_H, hasRows, LINE_H, lineCurve, linePath, lineRoute, openAt, OUT_H, outputY, partHeight, READ_ZOOM, type BodyPart, type Names } from '@/lib/flows/blocks';
import { TYPE_LABEL, type FlowEdge, type FlowNode, type NodeType } from '@/lib/flows/types';
import { outputsOf } from '@/lib/flows/validate';
import { cn } from '@/lib/utils';

/** O quadro: blocos que se arrastam e se ligam pela bolinha dourada. */

export interface BoardHandle {
  /** Ponto do quadro no meio do que está na tela. */
  center: () => { x: number; y: number };
  focus: (id: string) => void;
  /** Depois de organizar: o desenho inteiro ou, se ele é comprido demais para ler, o começo dele. */
  fit: () => void;
}

interface Extra {
  names: Names;
  people: Record<string, number> | null;
  issues: Map<string, 'error' | 'warning'>;
  visited: Set<string> | null;
}
const ExtraContext = createContext<(Extra & { linked: Set<string> }) | null>(null);
/** Onde estão todos os blocos. Separado para arrastar um bloco não redesenhar os outros cartões. */
const BlocksContext = createContext<FlowNode[]>([]);

type BlockNode = Node<{ block: FlowNode }, 'block'>;

/** Bolinha cheia: já leva a um bloco. Vazada: ainda termina ali. */
const DOT = '!size-[18px] !rounded-full after:absolute after:-inset-3 after:content-[""]';
const DOT_ON = '!border-[3px] !border-[var(--chat-surface)] !bg-[var(--flow-gold)]';
const DOT_OFF = '!border-[3px] !border-[var(--flow-gold)] !bg-[var(--chat-surface)]';
const outKey = (node: string, handle?: string | null) => `${node}|${handle ?? ''}`;

const MEDIA_ICON: Record<string, typeof ImageIcon> = { Imagem: ImageIcon, Vídeo: Video, Áudio: AudioLines, PDF: FileText };

/** Uma parte do conteúdo. A altura é a mesma que as linhas do quadro usam. */
function Part({ part }: { part: BodyPart }) {
  const style = { height: partHeight(part) };
  if (part.kind === 'bubble' || part.kind === 'empty')
    return (
      <div className={cn('overflow-hidden rounded-lg bg-muted px-2.5 py-[7px]', part.kind === 'empty' && 'border border-dashed border-[var(--flow-border)]! bg-transparent py-1.5')} style={style}>
        <p
          className={cn('overflow-hidden text-[13px] break-words whitespace-pre-wrap', part.kind === 'empty' && 'text-muted-foreground italic')}
          style={{ lineHeight: `${LINE_H}px`, display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: part.lines }}
        >
          {part.text}
        </p>
      </div>
    );
  if (part.kind === 'text' || part.kind === 'note')
    return (
      <p className={cn('truncate', part.kind === 'note' ? 'text-xs text-muted-foreground' : 'text-[13px]')} style={{ ...style, lineHeight: `${LINE_H}px` }}>
        {part.text}
      </p>
    );
  const Icon = part.kind === 'link' ? ExternalLink : part.kind === 'wait' ? Clock : (MEDIA_ICON[part.text] ?? ImageIcon);
  return (
    <p
      className={cn(
        'flex items-center gap-1.5 rounded-lg px-2.5 text-xs',
        part.kind === 'wait' ? 'bg-[#7046b8]/10 text-[#5f3aa3] dark:text-[#c4a8f0]' : part.kind === 'link' ? 'justify-center border border-[var(--flow-border)]! font-medium' : 'bg-muted text-muted-foreground',
      )}
      style={style}
    >
      <Icon className="size-3.5 flex-none" aria-hidden />
      <span className="truncate">{part.text}</span>
      {part.kind === 'link' && <span className="sr-only"> (abre um link)</span>}
    </p>
  );
}

/** Sim em verde; o que deu errado ou ficou sem resposta, em vermelho. */
const rowTone = (handle?: string) =>
  handle === 'true' ? 'font-medium text-[#0f7a55] dark:text-[#5fce9f]' : handle === 'false' || handle === 'timeout' || handle === 'invalid' || handle === 'opt:urgencia' ? 'font-medium text-[#b03a1c] dark:text-[#f0967c]' : handle ? 'font-medium' : 'text-muted-foreground';

function BlockCard({ data, selected }: NodeProps<BlockNode>) {
  const extra = useContext(ExtraContext)!;
  const n = data.block;
  const outs = outputsOf(n);
  const rows = hasRows(n);
  const issue = extra.issues.get(n.id);
  const people = extra.people?.[n.id];
  const lit = extra.visited?.has(n.id);
  const Icon = BLOCK_ICON[n.type];
  const color = BLOCK_COLOR[n.type];
  return (
    <div
      style={{ width: BLOCK_W, height: blockHeight(n), ...(selected || lit ? { boxShadow: `0 0 0 3px ${selected ? 'var(--flow-gold)' : '#2f9e6b'}` } : {}) }}
      className="relative rounded-[10px] bg-[var(--chat-surface)] text-left text-foreground shadow-sm ring-1 ring-[var(--flow-border)] transition-shadow data-[agent]:ring-2 data-[agent]:ring-[#c99a33]"
      data-agent={n.type === 'agent' || undefined}
    >
      {n.type !== 'trigger' && (
        <Handle type="target" position={Position.Left} className="!size-3 !min-w-0 !border-0 !bg-transparent after:absolute after:-inset-3 after:content-['']" style={{ top: HEAD_H / 2 }} />
      )}
      <div className="flex items-center gap-2 rounded-t-[10px] pr-4 pl-2.5 text-white" style={{ height: HEAD_H, background: color }}>
        <Icon className={cn('size-4 flex-none', n.type === 'agent' && 'text-[#f0c766]')} aria-hidden />
        <span className="truncate text-[13px] font-semibold" title={TYPE_LABEL[n.type]}>
          {n.type === 'trigger' && !n.data.label?.trim() ? TYPE_LABEL.trigger : blockTitle(n)}
        </span>
        {people !== undefined && (
          <span className="ml-auto flex-none rounded-full bg-white/25 px-1.5 text-[11px] font-medium tabular-nums" title="Pessoas que passaram por este bloco">
            {people.toLocaleString('pt-BR')}
          </span>
        )}
        {issue && (
          <span className={cn('grid size-5 flex-none place-items-center rounded-full bg-white', people === undefined && 'ml-auto')}>
            <AlertTriangle className={cn('size-3.5', issue === 'error' ? 'text-[#b3261e]' : 'text-[#8a5a00]')} aria-label={issue === 'error' ? 'Falta resolver algo neste bloco' : 'Há um aviso neste bloco'} />
          </span>
        )}
      </div>
      <div className="flex flex-col overflow-hidden" style={{ height: bodyHeight(n), padding: BODY_PAD, gap: BODY_GAP }}>
        {blockBody(n, extra.names).map((part, i) => (
          <Part key={i} part={part} />
        ))}
      </div>
      {rows &&
        outs.map((o) => (
          <div key={o.handle ?? 'main'} className="flex items-center pr-4 pl-2.5 text-xs" style={{ height: OUT_H }}>
            {o.handle?.startsWith('opt:') && n.type !== 'agent' ? (
              <span className="flex h-[26px] w-full min-w-0 items-center justify-center rounded-md border border-[var(--flow-border)]! bg-[var(--chat-surface)] px-2 font-medium">
                <span className="truncate">{o.label}</span>
              </span>
            ) : (
              <span className={cn('ml-auto truncate', rowTone(o.handle))}>{o.label ?? 'Segue'}</span>
            )}
          </div>
        ))}
      {outs.map((o) => (
        <Handle
          key={o.handle ?? 'main'}
          id={o.handle ?? MAIN}
          type="source"
          position={Position.Right}
          className={cn(DOT, extra.linked.has(outKey(n.id, o.handle)) ? DOT_ON : DOT_OFF)}
          style={{ top: outputY(n, o.handle) }}
          title={extra.linked.has(outKey(n.id, o.handle)) ? 'Puxe até outro bloco para trocar a ligação' : 'Puxe até outro bloco para ligar'}
        />
      ))}
    </div>
  );
}

/** A saída normal também precisa de nome: sem ele, o quadro pega a primeira bolinha do bloco. */
const MAIN = 'main';
const toHandle = (id?: string | null): string | null => (!id || id === MAIN ? null : id);

/** Tamanho da seta. A linha para antes dela. */
const ARROW = 6;

function FlowLine({ id, source, target, sourceHandleId, selected, data }: EdgeProps<Edge<{ near: boolean }>>) {
  const a = useInternalNode<BlockNode>(source);
  const b = useInternalNode<BlockNode>(target);
  const blocks = useContext(BlocksContext);
  if (!a || !b) return null;
  const from = a.internals.positionAbsolute;
  const to = b.internals.positionAbsolute;
  const handle = toHandle(sourceHandleId);
  const [tx, ty] = [to.x, to.y + HEAD_H / 2];
  const tip = { x: tx - ARROW, y: ty };
  const line = lineCurve({ x: from.x + BLOCK_W, y: from.y + outputY(a.data.block, handle) }, tip) ?? linePath([...lineRoute(a.data.block, from, b.data.block, to, handle, blocks).slice(0, -1), tip]);
  const color = selected || data?.near ? 'var(--flow-gold)' : 'var(--flow-line)';
  return (
    <>
      <BaseEdge id={id} path={line} style={{ stroke: color, strokeWidth: selected ? 3 : data?.near ? 2 : 1.25 }} interactionWidth={22} />
      <path d={`M ${tx} ${ty} l ${-ARROW - 1} -4 v 8 Z`} fill={color} />
    </>
  );
}

/** Zoom de quem olha o caminho de longe: dá para ver a ordem dos blocos e ler os nomes maiores. */
const FAR_ZOOM = 0.4;
/** Fluxo pequeno cabe na tela: o mapa só ocuparia espaço. */
const MAP_FROM = 6;

const nodeTypes = { block: BlockCard };
const edgeTypes = { line: FlowLine };

const ARIA = {
  'node.a11yDescription.default': 'Enter para abrir o bloco. Setas para mover.',
  'node.a11yDescription.keyboardDisabled': 'Enter para abrir o bloco.',
  'edge.a11yDescription.default': 'Enter para escolher a ligação. Delete para apagar.',
  'controls.ariaLabel': 'Controles do quadro',
  'controls.zoomIn.ariaLabel': 'Aproximar',
  'controls.zoomOut.ariaLabel': 'Afastar',
  'controls.fitView.ariaLabel': 'Ver tudo',
};

export interface BoardProps extends Extra {
  ref?: Ref<BoardHandle>;
  nodes: FlowNode[];
  edges: FlowEdge[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Começou a arrastar: hora de guardar o passo para o Desfazer. */
  onMoveStart: () => void;
  onMove: (moves: Map<string, { x: number; y: number }>) => void;
  onConnect: (source: string, target: string, handle: string | null) => void;
  onRemoveEdge: (id: string) => void;
  onRemoveNode: (id: string) => void;
  onDropBlock: (type: NodeType, at: { x: number; y: number }) => void;
}

function Board({ ref, nodes, edges, selectedId, onSelect, onMoveStart, onMove, onConnect, onRemoveEdge, onRemoveNode, onDropBlock, ...extra }: BoardProps) {
  const flow = useReactFlow();
  const [sizes, setSizes] = useState<Record<string, { width: number; height: number }>>({});
  // No computador, a lista de blocos e o painel ficam dos lados do quadro.
  const [start] = useState(() => openAt(nodes, { width: window.innerWidth - (window.innerWidth >= 1024 ? 560 : 0), height: window.innerHeight - 120 }));
  const [edgeId, setEdgeId] = useState<string | null>(null);
  const { names, people, issues, visited } = extra;
  const minZoom = useMemo(() => farthestZoom(nodes), [nodes]);
  const linked = useMemo(() => new Set(edges.map((e) => outKey(e.source, e.sourceHandle))), [edges]);
  const context = useMemo(() => ({ names, people, issues, visited, linked }), [names, people, issues, visited, linked]);

  useImperativeHandle(ref, () => ({
    fit: () => {
      const r = document.querySelector('[data-flow-board]')!.getBoundingClientRect();
      const all = flow.getNodesBounds(nodes.map((n) => n.id));
      if (Math.min(r.width / all.width, r.height / all.height) >= FAR_ZOOM) return void flow.fitView({ maxZoom: 1, padding: 0.08, duration: 300 });
      const first = nodes.find((n) => n.type === 'trigger') ?? nodes[0];
      void flow.setViewport({ x: 40 - first.position.x * FAR_ZOOM, y: r.height / 4 - first.position.y * FAR_ZOOM, zoom: FAR_ZOOM }, { duration: 300 });
    },
    center: () => {
      const r = document.querySelector('[data-flow-board]')!.getBoundingClientRect();
      const p = flow.screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
      return { x: p.x - BLOCK_W / 2, y: p.y - HEAD_H / 2 };
    },
    focus: (id) => {
      const n = nodes.find((x) => x.id === id);
      if (n) void flow.setCenter(n.position.x + BLOCK_W / 2, n.position.y + HEAD_H / 2, { zoom: Math.max(0.8, flow.getZoom()), duration: 250 });
    },
  }));

  const rfNodes = useMemo<BlockNode[]>(
    () =>
      nodes.map((n) => ({
        id: n.id,
        type: 'block',
        position: n.position,
        data: { block: n },
        selected: n.id === selectedId,
        measured: sizes[n.id],
        deletable: n.type !== 'trigger',
        ariaLabel: `${TYPE_LABEL[n.type]}: ${blockTitle(n)}`,
      })),
    [nodes, selectedId, sizes],
  );
  const rfEdges = useMemo<Edge[]>(
    () =>
      edges.map((e) => {
        // As ligações do bloco escolhido aparecem em dourado, por cima das outras.
        const near = !!selectedId && (e.source === selectedId || e.target === selectedId);
        return { id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? MAIN, type: 'line', selected: e.id === edgeId, data: { near }, zIndex: near ? 1 : 0, ariaLabel: 'Ligação entre blocos' };
      }),
    [edges, edgeId, selectedId],
  );

  const change = (changes: Iterable<NodeChange<BlockNode>>) => {
    const moves = new Map<string, { x: number; y: number }>();
    const measured: typeof sizes = {};
    for (const c of changes) {
      if (c.type === 'position' && c.position) moves.set(c.id, c.position);
      else if (c.type === 'dimensions' && c.dimensions) measured[c.id] = c.dimensions;
      else if (c.type === 'remove') onRemoveNode(c.id);
      // Teclado: Enter no bloco escolhe por aqui, sem clique.
      else if (c.type === 'select' && c.selected) {
        setEdgeId(null);
        onSelect(c.id);
      }
    }
    if (moves.size) onMove(moves);
    if (Object.keys(measured).length) setSizes((s) => ({ ...s, ...measured }));
  };

  return (
    <ExtraContext.Provider value={context}>
      <BlocksContext.Provider value={nodes}>
        <ReactFlow<BlockNode>
          data-flow-board
          nodes={rfNodes}
          edges={rfEdges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={change}
          onEdgesChange={(changes) => {
            for (const c of changes) {
              if (c.type === 'remove') onRemoveEdge(c.id);
              else if (c.type === 'select') setEdgeId((now) => (c.selected ? c.id : now === c.id ? null : now));
            }
          }}
          onNodeClick={(_e, n) => onSelect(n.id)}
          onEdgeClick={() => onSelect(null)}
          onPaneClick={() => {
            setEdgeId(null);
            onSelect(null);
          }}
          onNodeDragStart={onMoveStart}
          onConnect={(c) => onConnect(c.source, c.target, toHandle(c.sourceHandle))}
          onConnectEnd={(e, c) => {
            // Soltou em cima do bloco, longe da borda: vale como ligação do mesmo jeito.
            if (c.isValid || !c.fromHandle || c.fromHandle.type !== 'source' || !c.fromNode) return;
            const p = 'changedTouches' in e ? e.changedTouches[0] : e;
            const id = document.elementFromPoint(p.clientX, p.clientY)?.closest<HTMLElement>('.react-flow__node')?.dataset.id;
            const node = nodes.find((n) => n.id === id);
            if (node && node.id !== c.fromNode.id && node.type !== 'trigger') onConnect(c.fromNode.id, node.id, toHandle(c.fromHandle.id));
          }}
          isValidConnection={(c) => c.source !== c.target && nodes.find((n) => n.id === c.target)?.type !== 'trigger'}
          connectionRadius={60}
          connectionLineStyle={{ stroke: 'var(--flow-gold)', strokeWidth: 2 }}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
          }}
          onDrop={(e) => {
            const type = e.dataTransfer.getData(DRAG_TYPE) as NodeType;
            if (!type) return;
            e.preventDefault();
            const p = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
            onDropBlock(type, { x: p.x - BLOCK_W / 2, y: p.y - HEAD_H / 2 });
          }}
          deleteKeyCode={['Delete', 'Backspace']}
          multiSelectionKeyCode={null}
          selectionKeyCode={null}
          {...(start ? { defaultViewport: start } : { fitView: true })}
          fitViewOptions={{ maxZoom: 1, minZoom: READ_ZOOM, padding: { left: '28px', right: '64px', y: '28px' } }}
          minZoom={minZoom}
          maxZoom={1.6}
          zoomOnDoubleClick={false}
          nodeDragThreshold={4}
          ariaLabelConfig={ARIA}
          className="flow-board"
        >
          <Background gap={20} size={1.5} color="var(--flow-dot)" />
          <Controls showInteractive={false} position="bottom-right" />
          {nodes.length > MAP_FROM && (
            <MiniMap<BlockNode>
              position="bottom-right"
              pannable
              zoomable
              className="hidden lg:block"
              style={{ width: 170, height: 110, marginRight: 68 }}
              nodeColor={(n) => BLOCK_COLOR[n.data.block.type]}
              nodeBorderRadius={12}
              bgColor="var(--chat-surface)"
              maskColor="color-mix(in srgb, var(--chat-canvas) 70%, transparent)"
              ariaLabel="Mapa do fluxo"
            />
          )}
        </ReactFlow>
      </BlocksContext.Provider>
    </ExtraContext.Provider>
  );
}

export default function FlowBoard(props: BoardProps) {
  return (
    <ReactFlowProvider>
      <Board {...props} />
    </ReactFlowProvider>
  );
}
