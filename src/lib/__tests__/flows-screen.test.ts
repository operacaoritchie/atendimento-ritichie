import { describe, expect, it } from 'vitest';
import { BLOCK_W, blockHeight, cleanEdges, connect, freeSpot, HEAD_H, lastInLine, lineEnds, newBlock, outputY } from '@/lib/flows/blocks';
import { inboundFromWebhook } from '@/lib/flows/inbound';
import { simSay, simWait, startSim } from '@/lib/flows/simulate';
import { buildTemplate, parseWords, type TemplateInput } from '@/lib/flows/templates';
import type { FlowGraph } from '@/lib/flows/types';
import { validateFlow } from '@/lib/flows/validate';

const ID = '00000000-0000-4000-8000-000000000001';
const known = { stageIds: new Set(['S']), tagIds: new Set(['T']), liveFlows: [], accounts: [{ id: 'IG', platform: 'instagram' }, { id: 'WA', platform: 'whatsapp' }] };
const input = (patch: Partial<TemplateInput> = {}): TemplateInput => ({
  template: 'capture', platform: 'instagram', accountId: 'IG', trigger: 'comment', word: 'CURSO', tagId: 'T', lead: { stageId: 'S', ownerId: '' }, ...patch,
});
const graph = (v: TemplateInput): FlowGraph => ({ id: ID, name: 'Teste', version: 1, ...buildTemplate(v) });
const names = { stage: () => 'Curso › Novo lead', flow: () => undefined };

describe('modelos do "Criar fluxo"', () => {
  it('saem prontos para publicar, sem erro nem aviso', () => {
    for (const v of [
      input(),
      input({ trigger: 'keyword' }),
      input({ platform: 'whatsapp', accountId: 'WA', trigger: 'keyword' }),
      input({ template: 'link', link: 'https://exemplo.com/grupo' }),
      input({ tagId: undefined, lead: null }),
    ]) {
      const f = graph(v);
      expect(validateFlow(f.nodes, f.edges, known, ID), JSON.stringify(v)).toEqual([]);
    }
  });
  it('nenhum texto pronto traz campo entre chaves', () => {
    for (const template of ['capture', 'link', 'blank'] as const)
      for (const platform of ['instagram', 'whatsapp'] as const) expect(JSON.stringify(buildTemplate(input({ template, platform })))).not.toContain('{{');
  });
  it('blocos não nascem um em cima do outro', () => {
    const { nodes } = graph(input());
    for (const a of nodes) for (const b of nodes) {
      if (a === b) continue;
      const apart = Math.abs(a.position.x - b.position.x) >= 200 || a.position.y + blockHeight(a) <= b.position.y || b.position.y + blockHeight(b) <= a.position.y;
      expect(apart, `${a.data.label} e ${b.data.label}`).toBe(true);
    }
  });
  it('separa e limpa as palavras', () => {
    expect(parseWords(' CURSO, quero ,, CURSO').map((k) => k.value)).toEqual(['CURSO', 'quero']);
  });
});

describe('testar sem enviar', () => {
  it('percorre a captura do comentário até o card, pedindo o número de novo quando vem errado', async () => {
    const f = graph(input());
    let s = await simSay(f, startSim('instagram', 'IG'), { text: 'quero o curso', kind: 'comment' }, names);
    const invite = s.lines.at(-1);
    expect(invite).toMatchObject({ from: 'robot', message: { text: 'Oi! Vi o seu comentário. Quer receber as informações por aqui?' } });
    const button = invite!.from === 'robot' ? invite!.message.buttons![0] : null;
    s = await simSay(f, s, { text: button!.title, payload: button!.payload }, names);
    expect(s.wait?.waiting).toBe('reply');
    s = await simSay(f, s, { text: 'não sei' }, names);
    expect(s.lines.at(-1)).toMatchObject({ message: { text: expect.stringContaining('não parece completo') } });
    s = await simSay(f, s, { text: '11 90000-0000' }, names);
    expect(s.wait).toBeNull();
    expect(s.lines).toContainEqual({ from: 'note', text: 'Criaria o card em Curso › Novo lead (Pessoa Teste, 11900000000)' });
    expect(s.visited).toHaveLength(f.nodes.length);
  });
  it('quem escreve em vez de tocar no botão segue em frente', async () => {
    const f = graph(input());
    for (const said of ['sim', 'quanto custa?']) {
      const s = await simSay(f, await simSay(f, startSim('instagram', 'IG'), { text: 'curso', kind: 'comment' }, names), { text: said }, names);
      expect(s.lines.at(-1), said).toMatchObject({ message: { text: expect.stringContaining('WhatsApp com DDD') } });
    }
  });
  it('PARAR, VOLTAR e a equipe assumindo valem como no envio de verdade', async () => {
    const f = graph(input({ template: 'blank', trigger: 'keyword', lead: null, tagId: undefined }));
    const team = newBlock('handoff', { x: 0, y: 0 });
    f.nodes.push(team);
    f.edges = connect(f.edges, f.nodes[0].id, team.id);
    const said = async (s: Awaited<ReturnType<typeof simSay>>, text: string) => simSay(f, s, { text }, names);
    const paused = await said(await said(startSim('instagram', 'IG'), 'curso'), 'curso');
    expect(paused.lines.at(-1)).toEqual({ from: 'note', text: 'A conversa está com a equipe: o robô não responde.' });
    const out = await said(startSim('instagram', 'IG'), 'Parar');
    expect(out.lines.at(-1)).toMatchObject({ from: 'robot' });
    expect((await said(out, 'curso')).lines.at(-1)).toMatchObject({ text: expect.stringContaining('VOLTAR') });
    expect((await said(await said(out, 'voltar'), 'curso')).person.paused).toBe(true);
  });
  it('avisa quando a palavra não começa o fluxo e deixa pular a espera', async () => {
    const f = graph(input({ template: 'blank', trigger: 'keyword', lead: null, tagId: undefined }));
    const wait = newBlock('delay', { x: 0, y: 0 }, { amount: 2, unit: 'hours' });
    f.nodes.push(wait);
    f.edges = connect(f.edges, f.nodes[0].id, wait.id);
    const no = await simSay(f, startSim('instagram', 'IG'), { text: 'oi' }, names);
    expect(no.lines.at(-1)).toEqual({ from: 'note', text: 'Isso não começa este fluxo.' });
    const waiting = await simSay(f, no, { text: 'curso' }, names);
    expect(waiting.lines.at(-1)).toEqual({ from: 'note', text: 'Espera 2 horas.' });
    expect((await simWait(f, waiting, names)).lines.at(-1)).toEqual({ from: 'note', text: 'Fim do fluxo.' });
  });
});

describe('relógio do teste', () => {
  const f = graph(input({ template: 'blank', trigger: 'keyword', lead: null, tagId: undefined }));
  const wait = newBlock('delay', { x: 0, y: 0 }, { amount: 1, unit: 'days' });
  const late = newBlock('message', { x: 0, y: 0 }, { messages: [{ text: 'Voltei' }] });
  f.nodes.push(wait, late);
  f.edges = connect(connect(f.edges, f.nodes[0].id, wait.id), wait.id, late.id);
  it('depois de 24 horas a mensagem não sai; antes, sai', async () => {
    const s = await simSay(f, startSim('instagram', 'IG'), { text: 'curso' }, names);
    expect((await simWait(f, s, names)).lines).toContainEqual({ from: 'note', text: expect.stringContaining('passaram 24 horas') });
    wait.data = { amount: 2, unit: 'hours' };
    const near = await simSay(f, startSim('instagram', 'IG'), { text: 'curso' }, names);
    expect((await simWait(f, near, names)).lines).toContainEqual({ from: 'robot', message: { text: 'Voltei' } });
  });
});

describe('ligações do quadro', () => {
  const a = newBlock('message', { x: 0, y: 0 }, { options: [{ id: 'x', title: 'Sim' }] });
  const b = newBlock('tag', { x: 300, y: 0 });
  const c = newBlock('tag', { x: 300, y: 200 });
  it('cada saída leva a um lugar só', () => {
    const edges = connect(connect(connect([], a.id, b.id, 'opt:x'), a.id, b.id), a.id, c.id, 'opt:x');
    expect(edges.map((e) => [e.target, e.sourceHandle])).toEqual([[b.id, null], [c.id, 'opt:x']]);
    expect(connect(edges, a.id, null, 'opt:x')).toHaveLength(1);
  });
  it('botão apagado leva a ligação junto', () => {
    const edges = connect(connect([], a.id, b.id, 'opt:x'), a.id, c.id);
    expect(cleanEdges([{ ...a, data: { ...a.data, options: [] } }, b, c], edges).map((e) => e.target)).toEqual([c.id]);
    expect(cleanEdges([a, b], edges)).toHaveLength(1);
  });
  it('acha o fim do caminho principal, mesmo passando por botão', () => {
    const { nodes, edges } = graph(input());
    expect(lastInLine(nodes, edges)?.data.label).toBe('Confirmação');
  });
  it('bloco novo não cai em cima de outro', () => {
    expect(freeSpot([b], { x: 310, y: 10 }).y).toBeGreaterThanOrEqual(HEAD_H + 10);
    expect(outputY(a, 'opt:x')).toBeLessThan(outputY(a));
  });
});

describe('linhas do quadro', () => {
  const at = (x: number, y: number) => ({ x, y });
  const a = newBlock('message', at(300, 300), { options: [{ id: 'x', title: 'Sim' }] });
  it('toda saída sai da bolinha dela e chega na entrada do outro bloco, esteja ele onde estiver', () => {
    for (const to of [at(600, 300), at(0, 300), at(300, 600), at(300, 0), at(0, 0), at(900, 900)]) {
      const b = newBlock('tag', to);
      for (const handle of ['opt:x', null]) {
        const l = lineEnds(a, a.position, b, to, handle);
        expect([l.sx, l.sy]).toEqual([300 + BLOCK_W, 300 + outputY(a, handle)]);
        expect([l.tx, l.ty]).toEqual([to.x, to.y + HEAD_H / 2]);
      }
    }
  });
  it('quando volta para trás, passa pelo vão entre os blocos', () => {
    const below = newBlock('tag', at(0, 600));
    const l = lineEnds(a, a.position, below, below.position, null);
    expect(l.centerY).toBeGreaterThan(300 + blockHeight(a));
    expect(l.centerY).toBeLessThan(600);
    const beside = newBlock('tag', at(0, 300));
    expect(lineEnds(a, a.position, beside, beside.position, null).centerY).toBeGreaterThan(300 + blockHeight(a));
  });
  it('nos modelos, só volta para trás quem muda de linha', () => {
    const { nodes, edges } = graph(input());
    const pos = new Map(nodes.map((x) => [x.id, x.position]));
    for (const e of edges) {
      const [p, q] = [pos.get(e.source)!, pos.get(e.target)!];
      expect(q.x > p.x || q.y !== p.y).toBe(true);
    }
  });
});

describe('aviso da Zernio no formato do motor', () => {
  const account = { id: 'IG', platform: 'instagram', username: 'clinica.teste' };
  it('comentário em publicação feita fora da Zernio usa o código da plataforma', () => {
    const e = inboundFromWebhook({
      id: 'ev', event: 'comment.received', account, timestamp: '2026-12-24T12:00:00Z',
      comment: { id: 'c1', postId: null, platformPostId: 'p9', platform: 'instagram', text: 'CURSO', author: { id: 'u1', username: 'pessoa', name: 'Pessoa' } },
    });
    expect(e).toMatchObject({ eventId: 'comment:c1', kind: 'comment', conversationId: 'u1', commentId: 'c1', postId: 'p9', at: '2026-12-24T12:00:00Z' });
  });
  it('mensagem do Instagram usa o código da pessoa; do WhatsApp, o da conversa e o telefone', () => {
    const ig = inboundFromWebhook({
      id: 'e1', event: 'message.received', account, metadata: { quickReplyPayload: 'zf' },
      message: { id: 'm', conversationId: 'conv', platform: 'instagram', direction: 'incoming', text: 'oi', sender: { id: 'u1', username: 'pessoa' }, sentAt: '2026-12-24T12:00:00Z' },
    });
    expect(ig).toMatchObject({ conversationId: 'u1', phone: null, payload: 'zf' });
    const wa = inboundFromWebhook({
      id: 'e2', event: 'message.received', account: { id: 'WA', platform: 'whatsapp' },
      message: { id: 'm', conversationId: 'conv', platform: 'whatsapp', direction: 'incoming', text: 'oi', sender: { id: '5511900000000', name: 'Pessoa' } },
    });
    expect(wa).toMatchObject({ conversationId: 'conv', phone: '+5511900000000', payload: null });
    expect(Number.isNaN(Date.parse(wa!.at))).toBe(false);
  });
  it('comentário em transmissão ao vivo não começa fluxo', () => {
    expect(inboundFromWebhook({ event: 'comment.received', account, comment: { id: 'c', isLive: true, platform: 'instagram', text: 'oi', author: { id: 'u1', username: 'pessoa' } } })).toBeNull();
  });
  it('ignora o que a própria conta escreveu', () => {
    const own = { id: 'dono', username: 'Clinica.Teste' };
    expect(inboundFromWebhook({ event: 'comment.received', account, comment: { id: 'c', platform: 'instagram', text: 'CURSO', author: own } })).toBeNull();
    expect(inboundFromWebhook({ event: 'message.received', account, message: { id: 'm', platform: 'instagram', direction: 'outgoing', sender: { id: 'x' } } })).toBeNull();
    expect(inboundFromWebhook({ event: 'post.published', account })).toBeNull();
  });
});
