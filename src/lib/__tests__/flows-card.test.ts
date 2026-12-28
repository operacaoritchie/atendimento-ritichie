import { describe, expect, it } from 'vitest';
import { BLOCK_W, blockBody, blockHeight, HEAD_H, farthestZoom, newBlock, openAt, OUT_H, outputY, PALETTE_GROUPS, spread, textLines } from '@/lib/flows/blocks';
import { TYPE_LABEL, type FlowNode, type FlowNodeData, type NodeType } from '@/lib/flows/types';

const block = (type: NodeType, data: FlowNodeData, x = 0, y = 0): FlowNode => ({ ...newBlock(type, { x, y }), data });
const kinds = (n: FlowNode) => blockBody(n).map((p) => p.kind);

describe('o cartão mostra o conteúdo do bloco', () => {
  it('mensagem: textos, mídia e botão de link, na ordem', () => {
    const n = block('message', {
      messages: [{ text: 'Oi!' }, { text: 'Veja', mediaUrl: 'https://x.com/a.jpg', mediaType: 'image' }],
      options: [{ id: 'a', title: 'Quero' }, { id: 'b', title: 'Site', url: 'https://x.com' }],
    });
    expect(blockBody(n)).toEqual([
      { kind: 'bubble', text: 'Oi!', lines: 1 },
      { kind: 'bubble', text: 'Veja', lines: 1 },
      { kind: 'media', text: 'Imagem' },
      { kind: 'link', text: 'Site' },
    ]);
  });
  it('mensagem vazia pede o texto, e pergunta diz que espera', () => {
    expect(blockBody(block('message', { messages: [{ text: ' ' }] }))).toEqual([{ kind: 'empty', text: 'Escreva o texto', lines: 1 }]);
    expect(kinds(block('question', { messages: [{ text: 'Qual?' }] }))).toEqual(['bubble', 'wait']);
  });
  it('modelo do WhatsApp mostra o nome e o texto', () => {
    const n = block('message', { via: 'template', template: { accountId: 'a', name: 'retorno', language: 'pt_BR', body: 'Olá, {{1}}.', params: [] } });
    expect(blockBody(n)).toEqual([{ kind: 'note', text: 'Modelo: retorno' }, { kind: 'bubble', text: 'Olá, {{1}}.', lines: 1 }]);
  });
  it('condição mostra até três regras e conta o resto', () => {
    const rule = (value: string) => ({ field: 'message', op: 'contains' as const, value });
    const body = blockBody(block('condition', { logic: 'or', conditions: ['a', 'b', 'c', 'd', 'e'].map(rule) }));
    expect(body.map((p) => p.text)).toEqual(['Resposta contém “a”', 'ou Resposta contém “b”', 'ou Resposta contém “c”', '+ 2 regras']);
  });
  it('todo tipo de bloco tem o que mostrar', () => {
    for (const type of Object.keys(TYPE_LABEL) as NodeType[]) expect(blockBody(newBlock(type, { x: 0, y: 0 })).length, type).toBeGreaterThan(0);
  });
});

describe('o tamanho sai do conteúdo', () => {
  it('quebra por palavra, sem linhas em branco, até o limite', () => {
    expect(textLines('Oi')).toBe(1);
    expect(textLines('Oi\n\nTudo bem?')).toBe(2);
    expect(textLines('palavra '.repeat(12))).toBeGreaterThan(2);
    expect(textLines('palavra '.repeat(400))).toBe(6);
    expect(textLines('a'.repeat(200))).toBeGreaterThan(3);
  });
  it('mais texto, bloco mais alto; as saídas ficam dentro dele, na ordem', () => {
    const n = (text: string) => block('question', { messages: [{ text }], amount: 1, options: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }] });
    expect(blockHeight(n('texto comprido '.repeat(10)))).toBeGreaterThan(blockHeight(n('Oi')));
    const ys = ['opt:a', 'opt:b', null, 'timeout'].map((h) => outputY(n('Oi'), h));
    expect(ys[0]).toBeGreaterThan(HEAD_H);
    ys.slice(1).forEach((y, i) => expect(y - ys[i]).toBe(OUT_H));
    expect(ys[3] + OUT_H / 2).toBeLessThanOrEqual(blockHeight(n('Oi')));
  });
});

describe('desenhos feitos com o cartão antigo', () => {
  const text = 'Um texto comprido o bastante para ocupar algumas linhas do cartão novo. '.repeat(3);
  const old = [0, 1, 2].flatMap((c) => [0, 1].map((r) => ({ ...block('message', { messages: [{ text }] }, 40 + c * 262, 60 + r * 120), id: `${c}${r}` })));
  const hits = (list: FlowNode[]) =>
    list.some((a, i) => list.slice(i + 1).some((b) => Math.abs(a.position.x - b.position.x) < BLOCK_W && a.position.y < b.position.y + blockHeight(b) && b.position.y < a.position.y + blockHeight(a)));
  it('abrem com espaço, na mesma ordem, e só mudam de lugar', () => {
    expect(hits(old)).toBe(true);
    const now = spread(old);
    expect(hits(now)).toBe(false);
    expect(now[0].position).toEqual(old[0].position);
    expect(now.map(({ id, data }) => ({ id, data }))).toEqual(old.map(({ id, data }) => ({ id, data })));
    const at = (id: string) => now.find((n) => n.id === id)!.position;
    expect(at('01').y).toBeGreaterThan(at('00').y);
    expect(at('10').x).toBeGreaterThan(at('00').x);
    expect(at('10').x).toBe(at('11').x);
  });
  it('desenho que já cabe não é tocado', () => {
    const now = spread(old);
    expect(spread(now)).toBe(now);
    expect(spread([])).toEqual([]);
  });
});

it('a lista de blocos tem cada tipo uma vez só, menos o começo', () => {
  const all = PALETTE_GROUPS.flatMap((g) => g.types);
  expect([...all].sort()).toEqual((Object.keys(TYPE_LABEL) as NodeType[]).filter((t) => t !== 'trigger').sort());
});

describe('por onde o quadro abre', () => {
  const far = [block('trigger', {}, 1000, 500), block('message', { messages: [{ text: 'a' }] }, 5000, 500)];
  it('fluxo que não cabe abre no começo dele; o que cabe aparece inteiro', () => {
    const v = openAt(far, { width: 900, height: 700 })!;
    expect(1000 * v.zoom + v.x).toBeGreaterThan(0);
    expect(1000 * v.zoom + v.x).toBeLessThan(100);
    expect(500 * v.zoom + v.y).toBeGreaterThan(0);
    expect(500 * v.zoom + v.y).toBeLessThan(300);
    expect(openAt([far[0], block('tag', {}, 1400, 500)], { width: 900, height: 700 })).toBeNull();
    expect(openAt([], { width: 900, height: 700 })).toBeNull();
  });
});

describe('afastar o quadro', () => {
  const at = (x: number, y: number) => newBlock('tag', { x, y });
  it('fluxo pequeno não some da tela', () => {
    expect(farthestZoom([])).toBe(0.25);
    expect(farthestZoom([at(0, 0), at(500, 0)])).toBe(0.25);
  });
  it('fluxo comprido ou alto cabe inteiro, até na tela do celular', () => {
    for (const far of [at(25696, 0), at(0, 25696)]) expect((25696 + BLOCK_W) * farthestZoom([at(0, 0), far])).toBeLessThanOrEqual(300);
  });
});
