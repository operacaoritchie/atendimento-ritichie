import { describe, expect, it } from 'vitest';
import { importSummary, mergeFlows, recentSummary, type FlowRoute } from '@/lib/flow-routes-view';

const route = (patch: Partial<FlowRoute> = {}): FlowRoute => ({
  flow_id: 'f1', flow_name: 'CURSO', enabled: true, stage_id: 's1', owner_id: null, tag_ids: [],
  waiting: 0, last_at: null, day: {}, ...patch,
});

describe('mergeFlows', () => {
  it('junta o fluxo com o destino; quem tem bloco ou destino vem antes, em ordem alfabética', () => {
    const list = mergeFlows(
      [
        { id: 'f3', name: 'Boas-vindas', status: 'published', hasBlock: false },
        { id: 'f2', name: 'Live', status: 'draft', hasBlock: true },
        { id: 'f1', name: 'CURSO novo nome', status: 'published', hasBlock: true },
      ],
      [route()],
    );
    expect(list.map((f) => [f.id, f.name, f.main])).toEqual([
      ['f1', 'CURSO novo nome', true],
      ['f2', 'Live', true],
      ['f3', 'Boas-vindas', false],
    ]);
    expect(list[0].route?.stage_id).toBe('s1');
    expect(list[1].route).toBeNull();
  });

  it('fluxo que sumiu do Zernflow continua na lista, com o destino que tinha', () => {
    expect(mergeFlows([], [route()])).toEqual([
      expect.objectContaining({ id: 'f1', name: 'CURSO', status: null, hasBlock: false, main: true }),
    ]);
  });

  it('destino sem nome não deixa a linha em branco', () => {
    expect(mergeFlows([], [route({ flow_name: '' })])[0].name).toBe('Fluxo sem nome');
  });
});

describe('textos do painel', () => {
  it('resume as últimas 24 h só com o que aconteceu', () => {
    expect(recentSummary({ created: 2, updated: 1, invalid: 1 })).toBe('2 criados, 1 já estava no CRM, 1 com telefone inválido');
    expect(recentSummary({})).toBeNull();
  });
  it('resume a prévia da importação', () => {
    expect(importSummary({ created: 1, updated: 2, invalid: 3, blocked: 1, duplicate: 4 })).toEqual([
      '1 card novo',
      '2 já estão no CRM e só ganham a origem',
      '3 com telefone inválido ficam de fora',
      '1 excluído antes fica de fora',
      '4 já importados antes',
    ]);
  });
});
