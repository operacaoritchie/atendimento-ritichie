import { describe, expect, it } from 'vitest';
import type { Lead, PipelineStage } from '@/lib/crm-types';
import {
  cardToKeep,
  dealCounts,
  hasConversation,
  mergesIntoOne,
  newDealStages,
  onePerPerson,
  otherDeals,
  possibleDuplicates,
} from '@/lib/person';

const stage = (id: string, pipeline_id: string, position: number, kind: PipelineStage['kind'] = 'open') =>
  ({ id, pipeline_id, position, kind }) as PipelineStage;
const stages = [
  stage('a1', 'A', 1),
  stage('a2', 'A', 2),
  stage('aw', 'A', 3, 'won'),
  stage('b2', 'B', 2),
  stage('b1', 'B', 1),
  stage('bl', 'B', 3, 'lost'),
];
const mk = (id: string, person_id: string, over: Partial<Lead> = {}) =>
  ({ id, person_id, stage_id: 'a1', platform: 'whatsapp', conversation_id: `c-${id}`, phone: null, form_answers: {}, created_at: '2026-12-10T10:00:00Z', ...over }) as Lead;

describe('negócios da pessoa', () => {
  const one = mk('1', 'p');
  const two = mk('2', 'p', { stage_id: 'b1', conversation_id: 'deal:2', created_at: '2026-12-12T10:00:00Z' });
  const other = mk('3', 'q');

  it('conversa provisória não é conversa', () => {
    expect(['c-1', 'form:9', 'deal:2', '', null].map(hasConversation)).toEqual([true, false, false, false, false]);
  });
  it('lista os outros negócios, conta e deixa uma linha por pessoa na ordem recebida', () => {
    expect(otherDeals(one, [one, two, other]).map((l) => l.id)).toEqual(['2']);
    expect([...dealCounts([one, two, other])]).toEqual([['p', 2], ['q', 1]]);
    expect(onePerPerson([two, one, other]).map((l) => l.id)).toEqual(['2', '3']);
  });
  it('só oferece abrir negócio em funil sem um aberto, na primeira etapa dele', () => {
    expect(newDealStages(one, [one], stages).map((s) => s.id)).toEqual(['b1']);
    expect(newDealStages(one, [one, two], stages)).toEqual([]);
    expect(newDealStages(one, [{ ...one, stage_id: 'aw' }, two], stages).map((s) => s.id)).toEqual(['a1']);
  });
});

describe('possível duplicado', () => {
  const wa = mk('wa', 'p', { phone: '+55 85 99999-0001' });
  it('telefone igual, com ou sem o 9 e o 55', () => {
    expect(possibleDuplicates(wa, [wa, mk('x', 'q', { phone: '8599990001' }), mk('y', 'r', { phone: '85988880000' })], stages)).toMatchObject([
      { lead: { id: 'x' }, reason: 'phone' },
    ]);
  });
  it('telefone digitado no fluxo, com o aviso junto, dos dois lados', () => {
    const ig = mk('ig', 'q', { platform: 'instagram', form_answers: { 'Telefone informado': '(85) 99999-0001 (já está em outro card: confirme com a pessoa)' } });
    expect(possibleDuplicates(wa, [ig], stages)).toHaveLength(1);
    expect(possibleDuplicates(ig, [wa], stages)).toHaveLength(1);
  });
  it('mesma pessoa só é aviso com dois cards abertos no mesmo funil', () => {
    expect(possibleDuplicates(wa, [mk('z', 'p', { stage_id: 'a2' })], stages)).toMatchObject([{ reason: 'funnel' }]);
    expect(possibleDuplicates(wa, [mk('z', 'p', { stage_id: 'aw' }), mk('k', 'p', { stage_id: 'b1' })], stages)).toEqual([]);
  });
  it('sem telefone não acusa ninguém', () => {
    expect(possibleDuplicates(mk('n', 'n'), [mk('m', 'm')], stages)).toEqual([]);
  });
  it('fica o card do WhatsApp; entre iguais, o mais antigo', () => {
    const ig = mk('ig', 'q', { platform: 'instagram', created_at: '2026-12-01T10:00:00Z' });
    expect(cardToKeep(ig, wa).map((l) => l.id)).toEqual(['wa', 'ig']);
    expect(cardToKeep(wa, mk('old', 'r', { created_at: '2026-12-01T10:00:00Z' })).map((l) => l.id)).toEqual(['old', 'wa']);
    expect(mergesIntoOne(wa, ig, stages)).toBe(true);
    expect(mergesIntoOne(wa, { ...ig, stage_id: 'b1' }, stages)).toBe(false);
  });
});
