import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TeamMember } from '@/lib/crm-types';
import type { FlowEdge, FlowNode } from '@/lib/flows/types';
import type { McpContext } from '@/lib/mcp/tools';
import { devolverAoRobo } from '@/lib/mcp/write-tools';
import { listarFluxos, opcoesParaFluxos, publicarFluxo, resultadosDoFluxo, salvarFluxo, testarFluxo, tirarFluxoDoAr, verFluxo } from '@/lib/server/mcp-flows';
import { enviarModeloParaAnalise, listarModelosWhatsapp, salvarModeloWhatsapp } from '@/lib/server/mcp-templates';
import { fakeDb, type FakeDbData } from './helpers/fake-db';

// Dados fictícios. Nenhum nome, telefone ou id é de pessoa real.
const NOW = new Date('2026-12-26T21:00:00Z');
const FLOW = '20000000-0000-4000-8000-000000000001';
const DRAFT = '30000000-0000-4000-8000-000000000001';
const LEAD = '10000000-0000-4000-8000-000000000001';
const REV = '2026-12-26T19:18:34.123456+00:00';

const admin = { user_id: 'u1', email: 'ana@exemplo.test', role: 'admin', approved: true, full_name: 'Ana Teste' } as TeamMember;
const at = { x: 0, y: 0 };
const nodes: FlowNode[] = [
  { id: 'comeco', type: 'trigger', position: at, data: { trigger: 'keyword', accountId: 'conta-wa', keywords: [{ value: 'live', match: 'contains' }] } },
  {
    id: 'pergunta', type: 'question', position: { x: 262, y: 0 },
    data: { messages: [{ text: 'Qual é o seu faturamento?' }], optionStyle: 'quick', options: ['Até 20', '20 a 40', '40 a 70', 'Acima de 70'].map((title, i) => ({ id: `f${i + 1}`, title })) },
  },
  { id: 'guarda', type: 'setField', position: { x: 524, y: 0 }, data: { field: 'faturamento', fieldLabel: 'Faturamento', fieldType: 'text' } },
  { id: 'card', type: 'lead', position: { x: 786, y: 0 }, data: { stageId: 's1', tagIds: [] } },
];
const edges: FlowEdge[] = [
  { id: 'a', source: 'comeco', target: 'pergunta', sourceHandle: null },
  { id: 'b', source: 'pergunta', target: 'guarda', sourceHandle: null },
  { id: 'c', source: 'guarda', target: 'card', sourceHandle: null },
];
const TEMPLATES = [
  { name: 'modelo05', language: 'pt_BR', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: 'Olá, {{1}}. Seu pedido segue aberto.' }] },
  { name: 'oferta', language: 'pt_BR', status: 'REJECTED', category: 'UTILITY', rejected_reason: 'PROMOTIONAL', components: [{ type: 'BODY', text: 'Compre já.' }] },
];

function data(over: Partial<FakeDbData['tables']> = {}, live = false, settings = { allow_write: true, allow_send: true }): FakeDbData {
  const flows = over.flows ?? [{ id: FLOW, name: 'Live', nodes, edges, live_version: live ? 2 : null, updated_at: REV }];
  const tables: FakeDbData['tables'] = {
    mcp_settings: [{ id: true, enabled: true, ...settings }],
    pipelines: [{ id: 'p1', name: 'Vendas', position: 1 }],
    pipeline_stages: [
      { id: 's1', pipeline_id: 'p1', name: 'Novo lead', kind: 'open', position: 1 },
      { id: 's9', pipeline_id: 'p1', name: 'Ganho', kind: 'won', position: 2 },
    ],
    tags: [{ id: 't1', name: 'Quente' }],
    team_members: [{ user_id: 'u1', email: 'ana@exemplo.test', full_name: 'Ana Teste', approved: true }],
    flow_versions: [{ flow_id: FLOW, version: 2, name: 'Live', nodes: nodes.slice(0, 2), edges: edges.slice(0, 1) }],
    whatsapp_template_drafts: [],
    leads: [{ id: LEAD, name: 'João Fictício', stage_id: 's1', platform: 'instagram', account_id: 'conta-ig', conversation_id: 'c-ig' }],
    lead_conversations: [{ lead_id: LEAD, account_id: 'conta-wa', conversation_id: 'c-wa', platform: 'whatsapp' }],
    ...over,
    flows,
  };
  return {
    tables,
    rpc: {
      flow_list: () => tables.flows.map((f) => ({ id: f.id, name: f.name, live: f.live_version !== null && f.live_version !== undefined, dirty: true, updated_at: f.updated_at, published_at: null, nodes: f.nodes, started: 3, leads: 2, waiting: 1 })),
      flow_publish: () => 3,
      flow_unpublish: () => 1,
      flow_stats: () => ({ nodes: { pergunta: 3 }, totals: { started: 3, sent: 5 } }),
      flow_robot_paused: (a) => (a.p_conversation === 'c-wa' ? NOW.toISOString() : null),
      flow_robot_resume: () => null,
    },
  };
}
const ctx = (d = data(), me = admin) => {
  const db = fakeDb(d);
  return { db, me, now: NOW } as unknown as McpContext & { db: ReturnType<typeof fakeDb> };
};

let upstream: ReturnType<typeof vi.fn>;
beforeEach(() => {
  process.env.ZERNIO_API_KEY = 'zrk_fake';
  upstream = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return Response.json({ template: { id: 'x' } });
    if (url.includes('/v1/accounts')) return Response.json({ accounts: [{ _id: 'conta-wa', platform: 'whatsapp', displayName: 'Oficial' }, { _id: 'conta-ig', platform: 'instagram', username: 'conta.teste' }] });
    if (url.includes('/v1/profiles')) return Response.json({ profiles: [] });
    return Response.json({ templates: TEMPLATES });
  });
  vi.stubGlobal('fetch', upstream);
});
afterEach(() => vi.unstubAllGlobals());
const posts = () => upstream.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST');

describe('consultar fluxos pelo assistente', () => {
  it('lista, abre com as saídas e diz como as opções aparecem', async () => {
    expect((await listarFluxos(ctx())).fluxos[0]).toMatchObject({ nome: 'Live', situacao: 'rascunho, fora do ar', comeca_com: ['mensagem: live (WhatsApp · Oficial)'], entradas: 3, alterado_em: '26/12, 16:18' });
    const f = await verFluxo(ctx(), { fluxo: 'live' });
    expect(f).toMatchObject({ id: FLOW, revisao: REV, canais: ['whatsapp'], conferencia: { pode_publicar: true, erros: [] } });
    const q = f.blocos.find((b) => b.id === 'pergunta')!;
    expect(q.opcoes_aparecem_como).toEqual(['WhatsApp: lista de tocar, aberta pelo botão “Ver opções”']);
    expect(q.saidas).toEqual([...[1, 2, 3, 4].map((i) => expect.objectContaining({ saida: `opt:f${i}`, para: null })), { saida: '', quando: 'Outra resposta', para: 'guarda' }]);
    expect(f.blocos.find((b) => b.id === 'card')!.resumo).toBe('Vendas › Novo lead');
  });

  it('abre a versão que está no ar e mostra os resultados por bloco', async () => {
    expect((await verFluxo(ctx(data({}, true)), { fluxo: FLOW, versao: 'no_ar' })).blocos).toHaveLength(2);
    await expect(verFluxo(ctx(), { fluxo: FLOW, versao: 'no_ar' })).rejects.toThrow(/não está no ar/);
    const r = await resultadosDoFluxo(ctx(data({}, true)), { fluxo: FLOW, periodo: 'hoje' });
    expect(r.totais).toMatchObject({ entradas: 3, mensagens_enviadas: 5, envios_que_falharam: 0 });
    expect(r.pessoas_por_bloco.map((b) => b.pessoas)).toEqual([3]);
  });

  it('dá os ids que os blocos pedem, só com etapas em andamento e modelos aprovados', async () => {
    const o = await opcoesParaFluxos(ctx());
    expect(o.etapas).toEqual([{ id: 's1', nome: 'Vendas › Novo lead' }]);
    expect(o.modelos_aprovados).toEqual([{ accountId: 'conta-wa', name: 'modelo05', language: 'pt_BR', body: TEMPLATES[0].components[0].text, variaveis: 1 }]);
    expect(o.contas.map((c) => c.nome)).toEqual(['WhatsApp · Oficial', 'Instagram · @conta.teste']);
    expect(o.tipos_de_bloco).toHaveLength(14);
  });

  it('ensaia a conversa tocando na lista, sem enviar nem gravar', async () => {
    const c = ctx();
    const t = await testarFluxo(c, { fluxo: 'Live', passos: [{ escreve: 'quero a live' }, { toca: 'acima de 70' }] });
    expect(t.conversa).toContainEqual({ robo: 'Qual é o seu faturamento?', aparece_como: 'lista de tocar, aberta pelo botão “Ver opções”', opcoes: ['Até 20', '20 a 40', '40 a 70', 'Acima de 70'] });
    expect(t.respostas_guardadas).toEqual({ faturamento: 'Acima de 70' });
    expect(t.conversa).toContainEqual({ nota: 'No card: Faturamento: Acima de 70' });
    expect(c.db.writes).toEqual([]);
    expect(posts()).toEqual([]);
    await expect(testarFluxo(ctx(), { fluxo: 'Live', passos: [{ escreve: 'live' }, { toca: 'Outra' }] })).rejects.toThrow(/Passo 2: não há a opção "Outra"/);
    await expect(testarFluxo(ctx(), { fluxo: 'Live', passos: [{ escreve: 'live', toca: 'x' }] })).rejects.toThrow(/use um só/);
    await expect(testarFluxo(ctx(), { fluxo: 'Live', passos: [{ espera: true }] })).rejects.toThrow(/não está esperando/);
    // “segue” só muda a pessoa do ensaio: pode vir sozinho ou junto de um passo.
    await expect(testarFluxo(ctx(), { fluxo: 'Live', passos: [{ segue: true }, { segue: false, escreve: 'live' }] })).resolves.toMatchObject({ canal: expect.any(String) });
    await expect(testarFluxo(ctx(), { fluxo: 'Live', passos: [{}] })).rejects.toThrow(/use um só/);
  });

  it('só administrador', async () => {
    const member = { ...admin, role: 'member' } as TeamMember;
    const c = () => ctx(data(), member);
    for (const call of [
      listarFluxos(c()), verFluxo(c(), { fluxo: 'Live' }), opcoesParaFluxos(c()), resultadosDoFluxo(c(), { fluxo: 'Live' }), testarFluxo(c(), { fluxo: 'Live', passos: [{ escreve: 'x' }] }),
      salvarFluxo(c(), { nome: 'x' }), tirarFluxoDoAr(c(), { fluxo: 'Live' }), publicarFluxo(c(), { fluxo: 'Live', revisao: REV }),
      listarModelosWhatsapp(c(), {}), salvarModeloWhatsapp(c(), { nome: 'x' }), enviarModeloParaAnalise(c(), { id: DRAFT }),
    ])
      await expect(call).rejects.toThrow(/Só um administrador/);
  });
});

describe('montar fluxos pelo assistente', () => {
  it('cria do zero com dois começos, completa o que falta e arruma o quadro', async () => {
    const c = ctx();
    const r = await salvarFluxo(c, {
      nome: 'Nova live',
      blocos: [
        { id: 'comentou', tipo: 'trigger', dados: { trigger: 'comment', accountId: 'conta-ig', keywords: [{ value: 'live', match: 'contains' }] } },
        { id: 'escreveu', tipo: 'trigger', dados: { trigger: 'keyword', accountId: 'conta-ig', keywords: [{ value: 'live', match: 'contains' }] } },
        { id: 'convite', tipo: 'message', dados: { messages: [{ text: 'Quer entrar?' }], options: [{ title: 'Quero sim' }] } },
        { id: 'link', tipo: 'message', dados: { messages: [{ text: 'Aqui:' }], options: [{ title: 'Abrir', url: 'https://exemplo.test' }] } },
        { id: 'nome', tipo: 'setField', dados: { fieldLabel: 'Área de atuação' } },
      ],
      ligacoes: [
        { de: 'comentou', para: 'convite' }, { de: 'escreveu', para: 'convite' }, { de: 'convite', saida: 'opt:quero_sim', para: 'link' }, { de: 'link', para: 'nome' },
      ],
    });
    expect(r).toMatchObject({ salvo: true, no_ar: 'não: é um rascunho', conferencia: { erros: [] } });
    const saved = c.db.writes[0].values as { nodes: FlowNode[]; edges: FlowEdge[] };
    expect(saved.nodes.find((n) => n.id === 'convite')!.data).toMatchObject({ options: [{ id: 'quero_sim', title: 'Quero sim' }], optionStyle: 'buttons' });
    expect(saved.nodes.find((n) => n.id === 'nome')!.data.field).toBe('area_de_atuacao');
    expect(new Set(saved.nodes.map((n) => `${n.position.x}:${n.position.y}`)).size).toBe(5);
    expect(saved.nodes.find((n) => n.id === 'link')!.position.x).toBeGreaterThan(saved.nodes.find((n) => n.id === 'convite')!.position.x);
  });

  it('muda só o que foi citado: um caminho por opção', async () => {
    const c = ctx();
    const r = await salvarFluxo(c, {
      fluxo: FLOW, revisao: REV,
      blocos: [{ id: 'vip', tipo: 'message', dados: { messages: [{ text: 'Nosso time fala com você.' }] } }],
      ligacoes: [{ de: 'pergunta', saida: 'opt:f4', para: 'vip' }],
    });
    const [w] = c.db.writes;
    expect(w).toMatchObject({ table: 'flows', op: 'update', filters: [['id', FLOW], ['updated_at', REV]] });
    const saved = w.values as { name: string; nodes: FlowNode[]; edges: FlowEdge[] };
    expect(saved.name).toBe('Live');
    expect(saved.nodes.slice(0, 4)).toEqual(nodes);
    expect(saved.edges).toHaveLength(4);
    expect(r.blocos.find((b) => b.id === 'pergunta')!.saidas[3]).toMatchObject({ saida: 'opt:f4', para: 'vip' });
  });

  it('tira bloco com as ligações dele e avisa', async () => {
    const c = ctx();
    expect(await salvarFluxo(c, { fluxo: FLOW, revisao: REV, remover_blocos: ['guarda'] })).toMatchObject({ ligacoes_removidas: 2 });
    expect((c.db.writes[0].values as { edges: FlowEdge[] }).edges).toHaveLength(1);
  });

  it('copia um fluxo sem mexer no original', async () => {
    const c = ctx();
    await salvarFluxo(c, { copiar_de: 'Live', nome: 'Live 2' });
    expect(c.db.writes).toEqual([{ table: 'flows', op: 'insert', values: { name: 'Live 2', nodes, edges }, filters: [] }]);
  });

  it('recusa sem gravar: revisão velha, ligação impossível, tipo trocado, sem nome e chave desligada', async () => {
    const cases: [Parameters<typeof salvarFluxo>[1], RegExp][] = [
      [{ fluxo: FLOW }, /Informe a revisao/],
      [{ fluxo: FLOW, revisao: 'velha' }, /mudou depois que você o leu/],
      [{ fluxo: FLOW, revisao: REV, ligacoes: [{ de: 'pergunta', saida: 'opt:f9', para: 'card' }] }, /não tem a saída "opt:f9". Saídas: opt:f1/],
      [{ fluxo: FLOW, revisao: REV, ligacoes: [{ de: 'pergunta', para: 'nada' }] }, /leva a "nada"/],
      [{ fluxo: FLOW, revisao: REV, ligacoes: [{ de: 'card', para: 'comeco' }] }, /bloco de começo/],
      [{ fluxo: FLOW, revisao: REV, blocos: [{ id: 'card', tipo: 'delay', dados: {} }] }, /é do tipo lead/],
      [{ fluxo: FLOW, revisao: REV, remover_blocos: ['nada'] }, /Não existe o bloco/],
      [{}, /Dê um nome/],
    ];
    for (const [args, message] of cases) {
      const c = ctx();
      await expect(salvarFluxo(c, args)).rejects.toThrow(message);
      expect(c.db.writes).toEqual([]);
    }
    const off = data({}, true, { allow_write: false, allow_send: true });
    await expect(salvarFluxo(ctx(off), { nome: 'x' })).rejects.toThrow(/alterações pelo assistente estão desligadas/);
    await expect(tirarFluxoDoAr(ctx(off), { fluxo: 'Live' })).rejects.toThrow(/estão desligadas/);
  });

  it('gravação que perde a corrida não finge sucesso', async () => {
    await expect(salvarFluxo(ctx({ ...data(), denyWrites: ['flows'] }), { fluxo: FLOW, revisao: REV, nome: 'x' })).rejects.toThrow(/mudou em outra janela/);
  });
});

describe('publicar e tirar do ar', () => {
  it('consultas seguidas dividem a leitura dos modelos, mas publicar confere de novo na Zernio', async () => {
    const reads = () => upstream.mock.calls.filter(([url]) => String(url).includes('/v1/whatsapp/templates')).length;
    await verFluxo(ctx(), { fluxo: 'live' });
    const before = reads();
    await verFluxo(ctx(), { fluxo: 'live' });
    expect(reads()).toBe(before);
    await publicarFluxo(ctx(), { fluxo: FLOW, revisao: REV });
    expect(reads()).toBe(before + 1);
  });
  it('publica com a chave de envio, a revisão lida e a conferência limpa', async () => {
    const c = ctx();
    expect(await publicarFluxo(c, { fluxo: FLOW, revisao: REV })).toMatchObject({ publicado: true, versao: 3 });
    expect(c.db.log).toContain('rpc:flow_publish');
  });

  it('não publica com erro, revisão velha, chave desligada ou Zernio fora do ar', async () => {
    const broken = [{ id: FLOW, name: 'Live', nodes: nodes.slice(0, 1), edges: [], live_version: null, updated_at: REV }];
    const cases: [FakeDbData, string, RegExp][] = [
      [data({ flows: broken }), REV, /não está ligado a nenhum bloco/],
      [data(), 'velha', /mudou depois que você o leu/],
      [data({}, false, { allow_write: true, allow_send: false }), REV, /envio pelo assistente está desligado/],
    ];
    for (const [d, revisao, message] of cases) {
      const c = ctx(d);
      await expect(publicarFluxo(c, { fluxo: FLOW, revisao })).rejects.toThrow(message);
      expect(c.db.log).not.toContain('rpc:flow_publish');
    }
    upstream.mockImplementation(async () => Response.json({}, { status: 500 }));
    const c = ctx();
    await expect(publicarFluxo(c, { fluxo: FLOW, revisao: REV })).rejects.toThrow(/Zernio não respondeu/);
    expect(c.db.log).not.toContain('rpc:flow_publish');
  });

  it('tira do ar e conta quem estava no meio; fora do ar, só avisa', async () => {
    expect(await tirarFluxoDoAr(ctx(data({}, true)), { fluxo: 'Live' })).toEqual({ alterado: true, fluxo: 'Live', pessoas_que_estavam_no_meio: 1 });
    expect(await tirarFluxoDoAr(ctx(), { fluxo: 'Live' })).toMatchObject({ alterado: false });
  });

  it('devolve ao robô só a conversa que estava parada', async () => {
    const c = ctx();
    expect(await devolverAoRobo(c, { id: LEAD })).toEqual({ lead: 'João Fictício', alterado: true, robo_voltou_em: ['WhatsApp'] });
    expect(c.db.log.filter((l) => l === 'rpc:flow_robot_resume')).toHaveLength(1);
  });
});

describe('modelos do WhatsApp pelo assistente', () => {
  it('lista os da conta por situação, com o motivo da recusa', async () => {
    const all = (await listarModelosWhatsapp(ctx(), {})).modelos!;
    expect(all.map((t) => [t.nome, t.situacao, t.serve_em_fluxo])).toEqual([['modelo05', 'Aprovado', true], ['oferta', 'Recusado', false]]);
    expect((await listarModelosWhatsapp(ctx(), { situacao: 'recusados' })).modelos).toMatchObject([{ nome: 'oferta', motivo: expect.stringContaining('promocional') }]);
    expect((await listarModelosWhatsapp(ctx(), { origem: 'biblioteca' })).biblioteca!.length).toBeGreaterThan(30);
  });

  it('guarda rascunho, diz o que falta e não fala com a Meta', async () => {
    const c = ctx();
    const r = await salvarModeloWhatsapp(c, { nome: 'Lembrete da Live', mensagem: 'Oi, {{1}}. A aula é hoje.' });
    expect(r).toMatchObject({ nome: 'lembrete_da_live', falta: ['Escreva um exemplo para cada variável.'], pronto_para_enviar: false });
    expect(posts()).toEqual([]);
    const lib = await salvarModeloWhatsapp(ctx(), { da_biblioteca: 'appointment_reminder_2' });
    expect(lib).toMatchObject({ da_biblioteca: 'appointment_reminder_2', pronto_para_enviar: false });
    await expect(salvarModeloWhatsapp(ctx(), { da_biblioteca: 'appointment_reminder_2', mensagem: 'x' })).rejects.toThrow(/texto de um modelo da biblioteca é fixo/);
    expect((await salvarModeloWhatsapp(ctx(), { recomecar_de: 'oferta' })).nome).toBe('oferta_2');
  });

  it('manda para a Meta só o que está pronto e com a chave ligada', async () => {
    const draft = { name: 'aviso', category: 'UTILITY', header: '', body: 'Seu pedido segue aberto.', footer: '', examples: [], buttons: [] };
    const with_ = (d: object, settings?: { allow_write: boolean; allow_send: boolean }) => data({ whatsapp_template_drafts: [{ id: DRAFT, data: d, updated_at: REV }] }, false, settings);
    await expect(enviarModeloParaAnalise(ctx(with_({ ...draft, body: '' })), { id: DRAFT })).rejects.toThrow(/Escreva a mensagem/);
    await expect(enviarModeloParaAnalise(ctx(with_(draft, { allow_write: true, allow_send: false })), { id: DRAFT })).rejects.toThrow(/desligado/);
    expect(posts()).toEqual([]);
    const c = ctx(with_(draft));
    expect(await enviarModeloParaAnalise(c, { id: DRAFT })).toMatchObject({ enviado: true, nome: 'aviso' });
    expect(JSON.parse(String((posts()[0][1] as RequestInit).body))).toMatchObject({ accountId: 'conta-wa', name: 'aviso', category: 'UTILITY' });
    expect(c.db.writes).toMatchObject([{ table: 'whatsapp_template_drafts', op: 'delete' }]);
  });

  it('recusa da Meta mantém o rascunho', async () => {
    const draft = { name: 'aviso', category: 'UTILITY', header: '', body: 'Seu pedido segue aberto.', footer: '', examples: [], buttons: [] };
    const c = ctx(data({ whatsapp_template_drafts: [{ id: DRAFT, data: draft, updated_at: REV }] }));
    const ok = upstream.getMockImplementation()!;
    upstream.mockImplementation(async (url: string, init?: RequestInit) => (init?.method === 'POST' ? Response.json({ error: 'Nome repetido' }, { status: 400 }) : ok(url, init)));
    await expect(enviarModeloParaAnalise(c, { id: DRAFT })).rejects.toThrow('A Meta não recebeu o modelo: Nome repetido');
    expect(c.db.writes).toEqual([]);
  });
});
