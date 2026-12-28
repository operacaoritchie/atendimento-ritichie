import { BLOCK_W, blockHeight } from './blocks';
import type { FlowEdge, FlowNode } from './types';
import { outputsOf } from './validate';

/**
 * Botão Organizar: a conversa corre da esquerda para a direita. Cada passo fica em uma coluna depois de quem leva
 * a ele, o caminho principal segue reto e as outras saídas descem. Só muda a posição; textos e ligações ficam como estão.
 */

const COLUMN = BLOCK_W + 92;
const GAP_Y = 40;

export function arrange(nodes: FlowNode[], edges: FlowEdge[]): Map<string, { x: number; y: number }> {
  if (!nodes.length) return new Map();
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const outOf = new Map(nodes.map((n) => [n.id, [] as FlowEdge[]]));
  for (const e of edges) if (byId.has(e.source) && byId.has(e.target)) outOf.get(e.source)!.push(e);
  // As saídas na ordem em que o bloco as mostra, seja qual for a ordem em que foram ligadas.
  for (const [id, list] of outOf) {
    const shown = outputsOf(byId.get(id)!).map((o) => o.handle ?? '');
    list.sort((a, b) => shown.indexOf(a.sourceHandle ?? '') - shown.indexOf(b.sourceHandle ?? ''));
  }

  // 1. A partir dos começos: uma ordem em que cada passo vem depois de quem leva a ele, e quais ligações voltam para trás.
  const state = new Map<string, 'open' | 'done'>();
  const back = new Set<FlowEdge>();
  const order: string[] = [];
  const visit = (id: string) => {
    state.set(id, 'open');
    for (const e of outOf.get(id)!) {
      if (state.get(e.target) === 'open') back.add(e);
      else if (!state.has(e.target)) visit(e.target);
    }
    state.set(id, 'done');
    order.unshift(id);
  };
  // De trás para a frente porque cada visita entra no começo da lista: o primeiro começo termina em primeiro.
  for (const n of nodes.filter((x) => x.type === 'trigger').reverse()) if (!state.has(n.id)) visit(n.id);
  const loose = nodes.filter((n) => !state.has(n.id));

  // 2. Coluna: uma depois da mais distante que leva ao bloco, para nenhuma ligação que avança apontar para trás.
  const column = new Map(order.map((id) => [id, 0]));
  const into = new Map(order.map((id) => [id, [] as { from: string; output: number }[]]));
  for (const id of order)
    outOf.get(id)!.forEach((e, output) => {
      if (back.has(e)) return;
      column.set(e.target, Math.max(column.get(e.target)!, column.get(id)! + 1));
      into.get(e.target)!.push({ from: id, output });
    });
  const columns: string[][] = [];
  for (const id of order) (columns[column.get(id)!] ??= []).push(id);

  // 3. Altura: a do bloco mais alto que leva a ele; se já está ocupada, desce.
  const at = new Map<string, { x: number; y: number }>();
  let bottom = 0;
  columns.forEach((ids, c) => {
    const wanted = ids.map((id, i) => {
      let [y, rank] = [Infinity, i];
      for (const { from, output } of into.get(id)!) if (at.get(from)!.y < y) [y, rank] = [at.get(from)!.y, output];
      return { id, y: y === Infinity ? 0 : y, rank };
    });
    let free = 0;
    for (const { id, y } of wanted.sort((a, b) => a.y - b.y || a.rank - b.rank)) {
      const top = Math.max(y, free);
      at.set(id, { x: c * COLUMN, y: top });
      free = top + blockHeight(byId.get(id)!) + GAP_Y;
    }
    bottom = Math.max(bottom, free);
  });
  // Quem nenhum começo alcança espera em uma linha própria, embaixo de tudo.
  loose.forEach((n, i) => at.set(n.id, { x: i * COLUMN, y: bottom }));

  // O começo do fluxo continua onde estava, para a tela não "pular".
  const start = nodes.find((n) => n.type === 'trigger') ?? nodes[0];
  const [dx, dy] = [start.position.x - at.get(start.id)!.x, start.position.y - at.get(start.id)!.y];
  return new Map([...at].map(([id, p]) => [id, { x: Math.round(p.x + dx), y: Math.round(p.y + dy) }]));
}
