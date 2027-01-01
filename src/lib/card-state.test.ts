import { describe, expect, it } from 'vitest';
import { cardAlert } from './card-state';
import type { Lead } from './crm-types';

const NOW = new Date('2026-12-20T15:00:00Z');
const H = 3_600_000;

function lead(patch: Partial<Lead> = {}): Lead {
  return {
    id: 'l1',
    last_direction: null,
    last_message_at: null,
    next_action: null,
    next_action_at: null,
    call_at: null,
    ...patch,
  } as Lead;
}

describe('cardAlert', () => {
  it('não alerta em etapa fechada', () => {
    const l = lead({ last_direction: 'incoming', last_message_at: new Date(NOW.getTime() - 30 * H).toISOString() });
    expect(cardAlert(l, false, NOW)).toEqual({ level: null, text: '', alert: false });
  });

  it('lead esperando há 3 h é atenção (âmbar)', () => {
    const l = lead({ last_direction: 'incoming', last_message_at: new Date(NOW.getTime() - 3 * H).toISOString() });
    const a = cardAlert(l, true, NOW);
    expect(a.level).toBe('amber');
    expect(a.alert).toBe(true);
    expect(a.text).toMatch(/3 h/);
  });

  it('espera de mais de 24 h é crítica (vermelha) e ganha da ação de hoje', () => {
    const l = lead({
      last_direction: 'incoming',
      last_message_at: new Date(NOW.getTime() - 30 * H).toISOString(),
      next_action: 'Ligar',
      next_action_at: new Date(NOW.getTime() + H).toISOString(),
    });
    expect(cardAlert(l, true, NOW).level).toBe('red');
  });

  it('ação atrasada vira vermelho e diz "atrasada"', () => {
    const l = lead({ next_action: 'Enviar proposta', next_action_at: new Date(NOW.getTime() - 48 * H).toISOString() });
    const a = cardAlert(l, true, NOW);
    expect(a).toMatchObject({ level: 'red', alert: true });
    expect(a.text).toBe('Enviar proposta · atrasada');
  });

  it('sem alerta, mostra o próximo compromisso em cinza e sem faixa', () => {
    const l = lead({ next_action: 'Cobrar retorno', next_action_at: new Date(NOW.getTime() + 72 * H).toISOString() });
    const a = cardAlert(l, true, NOW);
    expect(a.level).toBeNull();
    expect(a.alert).toBe(false);
    expect(a.text).toContain('Cobrar retorno');
  });

  it('lead sem nada pendente fica sem linha', () => {
    expect(cardAlert(lead(), true, NOW)).toEqual({ level: null, text: '', alert: false });
  });
  describe('janela grátis da Meta', () => {
    const ad = { adId: 'a1', campaignName: 'Treinamento' } as Lead['source'];

    it('mostra "fecha em" quando a janela aberta está por fechar', () => {
      const l = lead({
        source: ad,
        first_inbound_at: new Date(NOW.getTime() - 7 * 24 * H + 5 * H - 2 * H).toISOString(),
        first_reply_at: new Date(NOW.getTime() - 7 * 24 * H + 5 * H).toISOString(),
      });
      const a = cardAlert(l, true, NOW);
      expect(a).toMatchObject({ level: 'amber', alert: true });
      expect(a.text).toBe('Janela grátis fecha em 5 h');
    });

    it('pede resposta quando faltam poucas horas para abrir a janela', () => {
      const l = lead({ source: ad, first_inbound_at: new Date(NOW.getTime() - 21 * H).toISOString() });
      expect(cardAlert(l, true, NOW).text).toBe('Janela grátis: responda em 3 h');
    });

    it('não alerta com a janela folgada nem sem anúncio', () => {
      const folgada = lead({
        source: ad,
        first_inbound_at: new Date(NOW.getTime() - 2 * H).toISOString(),
        first_reply_at: new Date(NOW.getTime() - H).toISOString(),
      });
      expect(cardAlert(folgada, true, NOW).text).toBe('');
      const cedo = lead({ source: ad, first_inbound_at: new Date(NOW.getTime() - 2 * H).toISOString() });
      expect(cardAlert(cedo, true, NOW).text).toBe('');
      const semAnuncio = lead({ first_inbound_at: new Date(NOW.getTime() - 21 * H).toISOString() });
      expect(cardAlert(semAnuncio, true, NOW).text).toBe('');
    });

    it('ação atrasada continua ganhando da janela', () => {
      const l = lead({
        source: ad,
        first_inbound_at: new Date(NOW.getTime() - 21 * H).toISOString(),
        next_action: 'Ligar',
        next_action_at: new Date(NOW.getTime() - 48 * H).toISOString(),
      });
      expect(cardAlert(l, true, NOW).text).toBe('Ligar · atrasada');
    });
  });

  describe('tipo da data', () => {
    const reuniao = { id: 't2', name: 'Reunião', date_only: false, position: 2 };
    const evento = { id: 't3', name: 'Evento', date_only: true, position: 3 };

    it('sem tipo, a data continua sendo "Call"', () => {
      const l = lead({ call_at: new Date(NOW.getTime() + 2 * H).toISOString() });
      expect(cardAlert(l, true, NOW).text).toMatch(/^Call hoje/);
    });

    it('usa o nome do tipo no compromisso e no atraso', () => {
      const futura = lead({ call_at: new Date(NOW.getTime() + 2 * H).toISOString() });
      expect(cardAlert(futura, true, NOW, reuniao).text).toMatch(/^Reunião hoje/);
      const atrasada = lead({ call_at: new Date(NOW.getTime() - 2 * H).toISOString() });
      const a = cardAlert(atrasada, true, NOW, reuniao);
      expect(a.level).toBe('red');
      expect(a.text).toMatch(/^Reunião hoje/);
    });

    it('data sem hora não mostra hora e só atrasa quando o dia passou', () => {
      const hoje = lead({ call_at: new Date(NOW.getTime() - 3 * H).toISOString() });
      const a = cardAlert(hoje, true, NOW, evento);
      expect(a).toEqual({ level: null, text: 'Evento hoje', alert: false });
      const ontem = lead({ call_at: new Date(NOW.getTime() - 30 * H).toISOString() });
      const b = cardAlert(ontem, true, NOW, evento);
      expect(b.level).toBe('red');
      expect(b.text).toBe('Evento ontem');
    });
  });
});

describe('robô chamou a equipe', () => {
  const called = (min: number, patch: Partial<Lead> = {}) =>
    lead({ team_called_at: new Date(NOW.getTime() - min * 60_000).toISOString(), last_direction: 'outgoing', last_message_at: NOW.toISOString(), ...patch });

  it('avisa na hora, mesmo com a última mensagem sendo a do robô, e fica vermelho depois de 1 h', () => {
    expect(cardAlert(called(5), true, NOW)).toEqual({ level: 'amber', text: 'Chamou a equipe há 5 min', alert: true });
    expect(cardAlert(called(75), true, NOW)).toMatchObject({ level: 'red', text: 'Chamou a equipe há 1 h' });
  });
  it('vem antes da ação atrasada e some em etapa fechada', () => {
    const late = { next_action: 'Ligar', next_action_at: new Date(NOW.getTime() - 48 * H).toISOString() };
    expect(cardAlert(called(5, late), true, NOW).text).toMatch(/Chamou a equipe/);
    expect(cardAlert(called(5), false, NOW).alert).toBe(false);
  });
});

describe('etapa que só conta com data marcada', () => {
  it('sem data, avisa; com data, mostra a data', () => {
    expect(cardAlert(lead(), true, NOW, undefined, true)).toEqual({ level: 'amber', text: 'Sem data marcada', alert: true });
    const dated = lead({ call_at: new Date(NOW.getTime() + 48 * H).toISOString() });
    expect(cardAlert(dated, true, NOW, undefined, true).text).toMatch(/^Call/);
  });
  it('não passa na frente de ação atrasada, nem aparece em lead encerrado', () => {
    const late = lead({ next_action: 'Ligar', next_action_at: new Date(NOW.getTime() - 48 * H).toISOString() });
    expect(cardAlert(late, true, NOW, undefined, true).text).toBe('Ligar · atrasada');
    expect(cardAlert(lead(), false, NOW, undefined, true).text).toBe('');
  });
});
