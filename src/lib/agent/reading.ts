/**
 * Leitura da IA: o que o agente percebeu na conversa, para a equipe ver no card do Pipeline. É palpite, não fato:
 * nada no sistema decide por ela. Só códigos destas listas, nunca texto livre, para dado de saúde não parar no card.
 * O banco confere os mesmos códigos na coluna `leads.ai_reading`.
 */

export const INTENTS = { agendar: 'Quer agendar', comparando: 'Comparando', duvidas: 'Tirando dúvidas', proxima: 'Próxima edição', sem_interesse: 'Sem interesse' } as const;
export const OBJECTIONS = {
  preco: 'Preço', dor: 'Dor ou segurança', artificial: 'Resultado artificial', confianca: 'Confiança em quem atende', data: 'Data, horário ou distância', alguem: 'Precisa falar com alguém', nada: 'Nada',
} as const;
export const FEELINGS = { animacao: 'Animação', confusao: 'Confusão', inseguranca: 'Insegurança', incomodo: 'Incômodo', irritacao: 'Irritação', neutro: 'Neutro' } as const;

export interface AgentReading {
  intent: keyof typeof INTENTS;
  objection: keyof typeof OBJECTIONS;
  feeling: keyof typeof FEELINGS;
}
/** Como fica guardada no lead. */
export type LeadReading = AgentReading & { at: string };

const has = <T extends object>(list: T, v: unknown): v is keyof T => typeof v === 'string' && Object.hasOwn(list, v);

/** Leitura que não está nas listas não vale: some, sem derrubar a resposta para a pessoa. */
export function readingOf(intent: unknown, objection: unknown, feeling: unknown): AgentReading | undefined {
  return has(INTENTS, intent) && has(OBJECTIONS, objection) && has(FEELINGS, feeling) ? { intent, objection, feeling } : undefined;
}

export interface ReadingMark {
  text: string;
  tone: 'good' | 'care' | 'bad' | 'plain';
}
export const MARKS_ON_CARD = 2;

/** O que cabe no card, do que mais pede atenção para o que menos pede. “Nada” e “Neutro” não aparecem. */
export function marksOf(raw: AgentReading | null | undefined): ReadingMark[] {
  const r = raw && readingOf(raw.intent, raw.objection, raw.feeling);
  if (!r) return [];
  const intent: ReadingMark = { text: INTENTS[r.intent], tone: r.intent === 'agendar' ? 'good' : 'plain' };
  const feeling: ReadingMark | null = r.feeling === 'neutro' ? null : { text: FEELINGS[r.feeling], tone: r.feeling === 'irritacao' ? 'bad' : r.feeling === 'animacao' ? 'good' : 'care' };
  const objection: ReadingMark | null = r.objection === 'nada' ? null : { text: OBJECTIONS[r.objection], tone: 'care' };
  const order = r.feeling === 'irritacao' ? [feeling, objection, intent] : r.intent === 'agendar' ? [objection, intent, feeling] : [objection, feeling, intent];
  return order.filter((m): m is ReadingMark => !!m).slice(0, MARKS_ON_CARD);
}

/** Uma linha para o botão Testar. */
export const readingLine = (r: AgentReading): string => `Leitura da IA: ${INTENTS[r.intent]} · Pesando: ${OBJECTIONS[r.objection]} · Sentimento: ${FEELINGS[r.feeling]}`;
