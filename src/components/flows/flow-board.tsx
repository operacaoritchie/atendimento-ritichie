'use client';

import '@xyflow/react/dist/base.css';
import { createContext, useContext, useImperativeHandle, useMemo, useState, type Ref } from 'react';
import {
  Background,
  BaseEdge,
  Controls,
  Handle,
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
import { AlertTriangle } from 'lucide-react';
import { BLOCK_COLOR, BLOCK_W, DRAG_TYPE, blockHeight, blockSummary, blockTitle, HEAD_H, hasRows, OUT_H, outputY, type Names } from '@/lib/flows/blocks';
import { TYPE_LABEL, type FlowEdge, type FlowNode, type NodeType } from '@/lib/flows/types';
import { outputsOf } from '@/lib/flows/validate';
import { cn } from '@/lib/utils';

/** O quadro: blocos que se arrastam e se ligam pela bolinha dourada. */

export interface BoardHandle {
  /** Ponto do quadro no meio do que está na tela. */
  center: () => { x: number; y: number };
  focus: (id: string) => void;
}

interface Extra {
  names: Names;
  people: Record<string, number> | null;
  issues: Map<string, 'error' | 'warning'>;
  visited: Set<string> | null;
}
const ExtraContext = createContext<Extra | null>(null);

type BlockNode = Node<{ block: FlowNode }, 'block'>;

const DOT =
  '!size-5 !rounded-full !border-[3px] !border-[var(--chat-surface)] !bg-[var(--flow-gold)] after:absolute after:-inset-3 after:content-[""]';

function BlockCard({ data, selected }: NodeProps<BlockNode>) {
  const extra = useContext(ExtraContext)!;
  const n = data.block;
  const outs = outputsOf(n);
  const rows = hasRows(n);
  const issue = extra.issues.get(n.id);
  const people = extra.people?.[n.id];
  const lit = extra.visited?.has(n.id);
  return (
    <div
      style={{ width: BLOCK_W, height: blockHeight(n) }}
      className={cn(
        'rounded-[10px] border-2 text-left text-foreground transition-colors',
        n.type === 'lead' ? 'bg-[var(--flow-lead-bg)]' : 'bg-[var(--chat-surface)]',
        selected ? 'border-[var(--flow-gold)]!' : lit ? 'border-[#2f6f4f]! dark:border-[#5fae86]!' : n.type === 'lead' ? 'border-[var(--flow-lead-border)]!' : 'border-[var(--flow-border)]!',
      )}
    >
      {n.type !== 'trigger' && (
        <Handle type="target" position={Position.Left} className="!size-3 !min-w-0 !border-0 !bg-transparent after:absolute after:-inset-3 after:content-['']" style={{ top: HEAD_H / 2 }} />
      )}
      <div className="flex flex-col gap-1 overflow-hidden px-2.5 py-2" style={{ height: HEAD_H - 4 }}>
        <span className="flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
          <span className="size-2 flex-none rounded-[2px]" style={{ background: BLOCK_COLOR[n.type] }} aria-hidden />
          <span className="truncate">{TYPE_LABEL[n.type]}</span>
          {people !== undefined && (
            <span className="ml-auto rounded-full bg-muted px-1.5 text-[11px] tabular-nums" title="Pessoas que passaram por este bloco">
              {people.toLocaleString('pt-BR')}
            </span>
          )}
          {issue && (
            <AlertTriangle
              className={cn('size-3.5 flex-none', people === undefined && 'ml-auto', issue === 'error' ? 'text-destructive' : 'text-[var(--chat-warning-fg)]')}
              aria-label={issue === 'error' ? 'Falta resolver algo neste bloco' : 'Há um aviso neste bloco'}
            />
          )}
        </span>
        <span className="truncate text-[13px] leading-[1.3] font-semibold">{blockTitle(n)}</span>
        <span className="truncate text-xs leading-[1.3] text-muted-foreground">{blockSummary(n, extra.names)}</span>
      </div>
      {rows &&
        outs.map((o) => (
          <div key={o.handle ?? 'main'} className="flex items-center justify-end border-t border-[var(--flow-border)]! pr-4 pl-2.5 text-xs" style={{ height: OUT_H }}>
            <span className={cn('truncate', !o.handle || o.handle === 'timeout' || o.handle === 'invalid' ? 'text-muted-foreground' : 'font-medium')}>{o.label ?? 'Segue'}</span>
          </div>
        ))}
      {outs.map((o) => (
        <Handle
          key={o.handle ?? 'main'}
          id={o.handle ?? MAIN}
          type="source"
          position={Position.Right}
          className={DOT}
          style={{ top: outputY(n, o.handle) - 2 }}
          title="Puxe até outro bloco para ligar"
        />
      ))}
    </div>
  );
}

/** A saída normal também precisa de nome: sem ele, o quadro pega a primeira bolinha do bloco. */
const MAIN = 'main';
const toHandle = (id?: string | null): string | null => (!id || id === MAIN ? null : id);

type Point = [number, number];

/** Linha que sai e chega pelo lado mais perto, como no desenho. Botão, prazo e condição saem sempre pela bolinha deles. */
function route(a: FlowNode, from: { x: number; y: number }, b: FlowNode, to: { x: number; y: number }, handle?: string | null) {
  const ha = blockHeight(a);
  const hb = blockHeight(b);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const multi = hasRows(a) && !!handle;
  const sideways = Math.abs(dx) >= BLOCK_W && dy < ha && -dy < hb;
  let s: Point, t: Point, out: Point, into: Point;
  if (multi || sideways) {
    out = multi || dx > 0 ? [1, 0] : [-1, 0];
    s = [out[0] > 0 ? from.x + BLOCK_W : from.x, from.y + (out[0] > 0 ? outputY(a, handle) : HEAD_H / 2)];
  } else {
    out = [0, dy > 0 ? 1 : -1];
    s = [from.x + BLOCK_W / 2, dy > 0 ? from.y + ha : from.y];
  }
  const right = to.x > s[0] + 10;
  if (sideways && !multi) {
    into = out;
    t = [out[0] > 0 ? to.x : to.x + BLOCK_W + 12, to.y + HEAD_H / 2];
  } else if (multi && right) {
    into = [1, 0];
    t = [to.x, to.y + HEAD_H / 2];
  } else if (multi && Math.abs(dx) < BLOCK_W) {
    // Na mesma coluna: contorna pela direita, sem passar por trás do bloco.
    into = [-1, 0];
    t = [to.x + BLOCK_W + 12, to.y + HEAD_H / 2];
  } else {
    into = [0, to.y >= from.y ? 1 : -1];
    t = [to.x + BLOCK_W / 2, into[1] > 0 ? to.y : to.y + hb];
  }
  const e: Point = [t[0] - into[0] * 8, t[1] - into[1] * 8];
  const k = Math.max(24, Math.min(60, Math.hypot(e[0] - s[0], e[1] - s[1]) / 2));
  return {
    line: `M ${s[0]} ${s[1]} C ${s[0] + out[0] * k} ${s[1] + out[1] * k} ${e[0] - into[0] * k} ${e[1] - into[1] * k} ${e[0]} ${e[1]}`,
    arrow: `M ${t[0]} ${t[1]} L ${e[0] + into[1] * 6} ${e[1] + into[0] * 6} L ${e[0] - into[1] * 6} ${e[1] - into[0] * 6} Z`,
  };
}

function FlowLine({ id, source, target, sourceHandleId, selected }: EdgeProps) {
  const a = useInternalNode<BlockNode>(source);
  const b = useInternalNode<BlockNode>(target);
  if (!a || !b) return null;
  const { line, arrow } = route(a.data.block, a.internals.positionAbsolute, b.data.block, b.internals.positionAbsolute, toHandle(sourceHandleId));
  const color = selected ? 'var(--flow-gold)' : 'var(--flow-line)';
  return (
    <>
      <BaseEdge id={id} path={line} style={{ stroke: color, strokeWidth: selected ? 3 : 2 }} interactionWidth={22} />
      <path d={arrow} fill={color} />
    </>
  );
}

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
  // Tela estreita: ver tudo deixaria o texto ilegível, então abre no começo do fluxo.
  const [narrow] = useState(() => window.innerWidth < 640);
  const [edgeId, setEdgeId] = useState<string | null>(null);
  const { names, people, issues, visited } = extra;
  const context = useMemo(() => ({ names, people, issues, visited }), [names, people, issues, visited]);

  useImperativeHandle(ref, () => ({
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
    () => edges.map((e) => ({ id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? MAIN, type: 'line', selected: e.id === edgeId, ariaLabel: 'Ligação entre blocos' })),
    [edges, edgeId],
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
        {...(narrow ? { defaultViewport: { x: 20, y: 80, zoom: 0.8 } } : { fitView: true })}
        fitViewOptions={{ maxZoom: 1, minZoom: 0.55, padding: { left: '28px', right: '64px', y: '28px' } }}
        minZoom={0.25}
        maxZoom={1.6}
        zoomOnDoubleClick={false}
        nodeDragThreshold={4}
        ariaLabelConfig={ARIA}
        className="flow-board"
      >
        <Background gap={20} size={1.5} color="var(--flow-dot)" />
        <Controls showInteractive={false} position="bottom-right" />
      </ReactFlow>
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
