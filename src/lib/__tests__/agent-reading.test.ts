import { readFileSync } from 'node:fs';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ pushToTeam: vi.fn(), askAgent: vi.fn() }));
vi.mock('@/lib/server/push-team', () => ({ pushToTeam: m.pushToTeam }));
vi.mock('@/lib/server/agent', () => ({ askAgent: m.askAgent, hasAgentKey: () => true }));

import { ReadingMarks, ReadingSection } from '@/components/pipeline/lead-reading';
import { systemPrompt } from '@/lib/agent/prompt';
import { FEELINGS, INTENTS, marksOf, OBJECTIONS, readingOf, type AgentReading, type LeadReading } from '@/lib/agent/reading';
import { READING_SCHEMA, readReply, REPLY_SCHEMA } from '@/lib/agent/rules';
import { NO_NOTES } from '@/lib/agent/types';
import { upsetPayload } from '@/lib/push';
import { liveAgent } from '@/lib/server/agent-live';

// O vitest traduz o JSX da tela para React.createElement.
vi.stubGlobal('React', React);

const BASE = 'Preenchimento: R$ 500 por ml.';
const raw = (over: object = {}) => ({ acao: 'responder', mensagens: ['O preenchimento é R$ 500 por ml.'], botoes: [], area: '', dia: '', horario: '', intencao: 'duvidas', pesando: 'preco', sentimento: 'inseguranca', ...over });
const read = (over: object = {}) => readReply(JSON.stringify(raw(over)), BASE, {});
const reading = (over: Partial<AgentReading> = {}): AgentReading => ({ intent: 'duvidas', objection: 'nada', feeling: 'neutro', ...over });
const texts = (over: Partial<AgentReading>) => marksOf(reading(over)).map((x) => x.text);

describe('o que a IA marca', () => {
  it('vem com a resposta e também na saída', () => {
    const want = { intent: 'duvidas', objection: 'preco', feeling: 'inseguranca' };
    expect(read()).toMatchObject({ exit: null, texts: ['O preenchimento é R$ 500 por ml.'], reading: want });
    expect(read({ acao: 'equipe' })).toMatchObject({ exit: 'equipe', reading: want });
  });
  it.each([{ intencao: 'gravida' }, { pesando: 'depressão' }, { sentimento: 'toString' }, { sentimento: undefined }, { pesando: 3 }])('fora das listas (%o) some, e a resposta sai do mesmo jeito', (over) => {
    const r = read(over);
    expect(r.texts).toHaveLength(1);
    expect(r).not.toHaveProperty('reading');
  });
  it('com a chave desligada, o texto e o formato pedidos à IA são os de antes', () => {
    expect(systemPrompt(BASE, {})).toBe(systemPrompt(BASE, {}, false));
    expect(systemPrompt(BASE, {})).not.toMatch(/intencao|sentimento|pesando/);
    expect(REPLY_SCHEMA.required).toEqual(['acao', 'mensagens', 'botoes', 'area', 'dia', 'horario']);
  });
  it('com a chave ligada, só acrescenta: cada opção está explicada e a base continua lá', () => {
    const on = systemPrompt(BASE, {}, true);
    for (const id of [...Object.keys(INTENTS), ...Object.keys(OBJECTIONS), ...Object.keys(FEELINGS)]) expect(on).toContain(id);
    expect(on).toContain(BASE);
    expect(READING_SCHEMA.required).toEqual([...REPLY_SCHEMA.required, 'intencao', 'pesando', 'sentimento']);
    expect(READING_SCHEMA.required.every((k) => k in READING_SCHEMA.properties)).toBe(true);
  });
  it('o banco aceita exatamente os mesmos códigos', () => {
    const sql = readFileSync('supabase/migrations/20270101030000_reading_bothered.sql', 'utf8');
    for (const [key, list] of [['intent', INTENTS], ['objection', OBJECTIONS], ['feeling', FEELINGS]] as const) {
      const codes = new RegExp(`ai_reading ->> '${key}' in \\(([^)]*)\\)`).exec(sql)?.[1].match(/\w+/g);
      expect(codes).toEqual(Object.keys(list));
    }
  });
});

describe('no card do Pipeline', () => {
  it('no máximo duas marcas, primeiro o que pede atenção', () => {
    expect(texts({ objection: 'preco', feeling: 'irritacao', intent: 'agendar' })).toEqual(['Irritação', 'Preço']);
    expect(texts({ objection: 'dor', intent: 'agendar', feeling: 'animacao' })).toEqual(['Dor ou segurança', 'Quer agendar']);
    expect(texts({ objection: 'dor', feeling: 'inseguranca' })).toEqual(['Dor ou segurança', 'Insegurança']);
    expect(texts({ feeling: 'incomodo' })).toEqual(['Incômodo', 'Tirando dúvidas']);
    expect(marksOf(reading({ feeling: 'incomodo' }))[0].tone).toBe('care');
    expect(texts({})).toEqual(['Tirando dúvidas']);
    for (const intent of Object.keys(INTENTS)) for (const objection of Object.keys(OBJECTIONS)) for (const feeling of Object.keys(FEELINGS)) {
      const n = marksOf(readingOf(intent, objection, feeling)).length;
      expect(n >= 1 && n <= 2).toBe(true);
    }
  });
  it('sem leitura, ou com leitura estranha, não mostra nada', () => {
    for (const x of [null, undefined, {} as LeadReading, { intent: 'x', objection: 'preco', feeling: 'neutro', at: '' } as unknown as LeadReading]) {
      expect(renderToStaticMarkup(React.createElement(ReadingMarks, { reading: x }))).toBe('');
      expect(renderToStaticMarkup(React.createElement(ReadingSection, { reading: x }))).toBe('');
    }
  });
  it('no lead aberto: as três leituras, a hora e o aviso de palpite', () => {
    const html = renderToStaticMarkup(React.createElement(ReadingSection, { reading: { ...reading({ objection: 'alguem' }), at: '2026-12-31T22:10:00Z' } }));
    for (const t of ['Leitura da IA', 'Tirando dúvidas', 'Precisa falar com alguém', 'Neutro', '31/12', '19:10', 'Pode errar']) expect(html).toContain(t);
  });
  it('só o Pipeline pede a leitura; Conversas e Contatos não', () => {
    const src = (p: string) => readFileSync(p, 'utf8');
    expect(src('src/app/pipeline/page.tsx')).toContain('fromPipeline');
    for (const p of ['src/components/thread/lead-side-panel.tsx', 'src/app/contatos/page.tsx', 'src/app/page.tsx']) expect(src(p)).not.toMatch(/fromPipeline|ai_reading|lead-reading|lead-attendance|lead-history/);
  });
});

describe('nas conversas de verdade', () => {
  const person = { id: 'P', accountId: 'WA', conversationId: 'c', platform: 'whatsapp', username: null, name: 'Ana', phone: null } as never;
  const flow = { id: 'F', name: 'IA', nodes: [], edges: [] } as never;
  const turn = { base: BASE, can: {}, known: NO_NOTES };
  const calls: [string, Record<string, unknown>][] = [];
  const db = (o: { on?: boolean | 'erro'; upset?: boolean; fails?: boolean } = {}) => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push([name, args]);
      if (name === 'agent_may_reply') return { data: 'ok', error: null };
      if (name === 'agent_reads') return o.on === 'erro' ? { data: null, error: { message: 'x' } } : { data: !!o.on, error: null };
      if (name === 'agent_read') return o.fails ? { data: null, error: { message: 'x' } } : { data: !!o.upset, error: null };
      return { data: false, error: null };
    },
  }) as never;
  const go = (d: never, t: object = turn) => liveAgent(d, 'tk', person, flow, t as never, [{ from: 'person', text: 'Achei caro' }]);
  const angry = reading({ feeling: 'irritacao' });
  const answers = (r?: AgentReading, exit: string | null = null) => m.askAgent.mockResolvedValue({ reply: { exit, texts: exit ? [] : ['Oi'], buttons: [], notes: NO_NOTES, ...(r && { reading: r }) }, usd: 0.01 });
  const saved = () => calls.filter(([n]) => n === 'agent_read');

  beforeEach(() => {
    calls.length = 0;
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    m.pushToTeam.mockResolvedValue(null);
  });

  it.each([false, 'erro'] as const)('chave desligada ou sem resposta do banco (%s): não pede, não grava', async (on) => {
    answers();
    await go(db({ on }));
    expect(m.askAgent.mock.calls[0][0]).not.toHaveProperty('reads');
    expect(saved()).toEqual([]);
  });
  it('ligada: pede e grava só os três códigos; sem irritação nova, ninguém é avisado', async () => {
    answers(reading({ objection: 'preco' }));
    await go(db({ on: true }));
    expect(m.askAgent.mock.calls[0][0]).toMatchObject({ reads: true });
    expect(saved()).toEqual([['agent_read', { p_token: 'tk', p_person: 'P', p_data: { intent: 'duvidas', objection: 'preco', feeling: 'neutro' } }]]);
    expect(m.pushToTeam).not.toHaveBeenCalled();
  });
  it('incômodo com o rosto: grava, sem aviso no celular', async () => {
    answers(reading({ feeling: 'incomodo' }));
    await go(db({ on: true }));
    expect(saved()[0][1]).toMatchObject({ p_data: { feeling: 'incomodo' } });
    expect(m.pushToTeam).not.toHaveBeenCalled();
  });
  it('irritação nova: avisa a equipe, sem o que a pessoa escreveu', async () => {
    answers(angry);
    await go(db({ on: true, upset: true }));
    expect(m.pushToTeam).toHaveBeenCalledTimes(1);
    expect(m.pushToTeam.mock.calls[0][2]).toMatchObject({ title: '⚠️ Possível irritação: Ana', force: true });
    expect(JSON.stringify(m.pushToTeam.mock.calls)).not.toContain('Achei caro');
  });
  it.each(['equipe', 'urgencia'])('já está indo para a equipe (%s): um aviso só, o de sempre', async (exit) => {
    answers(angry, exit);
    await go(db({ on: true, upset: true }));
    expect(saved()).toHaveLength(1);
    expect(m.pushToTeam).not.toHaveBeenCalled();
  });
  it('se gravar ou avisar falhar, a pessoa recebe a resposta', async () => {
    answers(angry);
    expect((await go(db({ on: true, fails: true }))).texts).toEqual(['Oi']);
    m.pushToTeam.mockRejectedValue(new Error('x'));
    expect((await go(db({ on: true, upset: true }))).texts).toEqual(['Oi']);
  });
  it('na retomada não lê: a pessoa não disse nada de novo', async () => {
    answers();
    await go(db({ on: true }), { ...turn, followUp: { guide: '' } });
    expect(calls.map(([n]) => n)).not.toContain('agent_reads');
    expect(m.askAgent.mock.calls[0][0]).not.toHaveProperty('reads');
  });
  it('o aviso abre a conversa certa', () => {
    expect(upsetPayload({ name: '', username: 'ana', phone: null, accountId: 'a'.repeat(24), conversationId: 'b'.repeat(24) })).toMatchObject({ title: expect.stringContaining('ana'), url: expect.stringContaining('b'.repeat(24)) });
  });
});
