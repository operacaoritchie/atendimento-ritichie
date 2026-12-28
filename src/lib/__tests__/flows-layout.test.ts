import { describe, expect, it } from 'vitest';
import { BLOCK_W, blockHeight, connect, newBlock } from '@/lib/flows/blocks';
import { arrange } from '@/lib/flows/layout';
import type { FlowEdge, FlowNode, NodeType } from '@/lib/flows/types';

const block = (id: string, type: NodeType, x = 0, y = 0): FlowNode => ({ ...newBlock(type, { x, y }), id });
const link = (list: [string, string, string?][]) => list.reduce<FlowEdge[]>((e, [a, b, h]) => connect(e, a, b, h), []);

function overlaps(nodes: FlowNode[], at: Map<string, { x: number; y: number }>) {
  return nodes.flatMap((a, i) =>
    nodes.slice(i + 1).filter((b) => {
      const [p, q] = [at.get(a.id)!, at.get(b.id)!];
      return Math.abs(p.x - q.x) < BLOCK_W && p.y < q.y + blockHeight(b) && q.y < p.y + blockHeight(a);
    }).map((b) => `${a.id}+${b.id}`),
  );
}

describe('arrange', () => {
  const nodes = [
    block('inicio', 'trigger', 40, 60),
    block('pergunta', 'message', 900, 900),
    block('c1', 'condition'),
    block('c2', 'condition'),
    block('a', 'message'),
    block('b', 'message'),
    block('solto', 'message'),
  ];
  const edges = link([
    ['inicio', 'pergunta'],
    ['pergunta', 'c1'],
    ['c1', 'a', 'true'],
    ['c1', 'c2', 'false'],
    ['c2', 'b', 'true'],
    ['b', 'pergunta'], // volta para trás
  ]);
  const at = arrange(nodes, edges);

  it('dá um lugar a cada bloco, sem sobrepor', () => {
    expect([...at.keys()].sort()).toEqual(nodes.map((n) => n.id).sort());
    expect(overlaps(nodes, at)).toEqual([]);
  });
  it('mantém o começo no lugar e segue da esquerda para a direita', () => {
    expect(at.get('inicio')).toEqual({ x: 40, y: 60 });
    expect(at.get('pergunta')!.x).toBeGreaterThan(at.get('inicio')!.x);
    expect(at.get('c1')!.x).toBeGreaterThan(at.get('pergunta')!.x);
    expect(at.get('a')!.x).toBeGreaterThan(at.get('c1')!.x);
  });
  it('põe cada condição da fila em uma coluna nova, e não uma embaixo da outra', () => {
    const queue = [block('t', 'trigger'), ...Array.from({ length: 12 }, (_, i) => block(`f${i}`, 'condition')), ...Array.from({ length: 12 }, (_, i) => block(`s${i}`, 'message'))];
    const wires = link([
      ['t', 'f0'],
      ...Array.from({ length: 12 }, (_, i): [string, string, string] => [`f${i}`, `s${i}`, 'true']),
      ...Array.from({ length: 11 }, (_, i): [string, string, string] => [`f${i}`, `f${i + 1}`, 'false']),
    ]);
    const place = arrange(queue, wires);
    for (let i = 0; i < 11; i++) expect(place.get(`f${i + 1}`)!.x).toBeGreaterThan(place.get(`f${i}`)!.x);
    // Doze condições em pé passariam de 1.500 de altura só elas.
    const [xs, ys] = [[...place.values()].map((p) => p.x), [...place.values()].map((p) => p.y)];
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(Math.max(...ys) - Math.min(...ys));
    expect(overlaps(queue, place)).toEqual([]);
  });
  it('o caminho principal segue em linha reta e as outras saídas descem', () => {
    expect(at.get('pergunta')!.y).toBe(at.get('inicio')!.y);
    expect(at.get('a')!.y).toBe(at.get('c1')!.y);
    expect(at.get('c2')!.y).toBeGreaterThan(at.get('a')!.y);
  });
  it('nenhuma ligação para a frente fica para trás: quem vem depois está à direita de todos que levam a ele', () => {
    const list = [block('t', 'trigger'), block('x', 'message'), block('y', 'message'), block('z', 'message')];
    const place = arrange(list, link([['t', 'x', 'opt:a'], ['x', 'y'], ['y', 'z'], ['t', 'z']]));
    expect(place.get('z')!.x).toBeGreaterThan(place.get('y')!.x);
  });
  it('bloco solto vai para baixo de tudo', () => {
    const lowest = Math.max(...nodes.filter((n) => n.id !== 'solto').map((n) => at.get(n.id)!.y));
    expect(at.get('solto')!.y).toBeGreaterThan(lowest);
  });
  it('dá o mesmo resultado se apertar de novo', () => {
    expect(arrange(nodes.map((n) => ({ ...n, position: at.get(n.id)! })), edges)).toEqual(at);
  });
  it('aguenta ligações em volta fechada e fluxo vazio', () => {
    const loop = [block('x', 'condition'), block('y', 'condition')];
    expect(arrange(loop, link([['x', 'y', 'false'], ['y', 'x', 'false']])).size).toBe(2);
    expect(arrange([], []).size).toBe(0);
  });
});
