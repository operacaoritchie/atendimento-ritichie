import { plain } from '@/lib/flows/fields';
import { FEELINGS, INTENTS, OBJECTIONS, readingOf } from './reading';
import { bubbles } from './typing';
import { NO_NOTES, type AgentCan, type AgentExit, type AgentNotes, type AgentReply } from './types';

/** O que não depende da IA: urgência e pedido de pessoa antes dela, e a conferência do que ela escreveu depois. */

const URGENT = ['falta de ar', 'respirar', 'enxerg', 'embaca', 'perdi a visao', 'nao consigo falar', 'fraqueza', 'com pus', 'saindo pus', 'febre', 'desmai', 'convuls'];
/** Sinal claro de urgência. O que é duvidoso (roxo, inchado) o agente pergunta antes. */
export const isUrgent = (text: string): boolean => {
  const said = plain(text);
  return URGENT.some((w) => said.includes(w));
};

const PERSON = /\b(falar|conversar|atendimento|atendid[oa]|chama|chamar|quero) (com |por |a |um |uma )*(atendente|pessoa|humano|alguem|equipe)\b|\batendente humano\b/;
export const wantsPerson = (text: string): boolean => PERSON.test(plain(text));

/** "R$ 2.500,00", "2500 reais" e "2,5 mil" viram número, para comparar com a base. */
function moneyIn(text: string): number[] {
  const out: number[] = [];
  const said = plain(text);
  for (const m of said.matchAll(/(r\$\s*)?(\d[\d.]*(?:,\d+)?)(\s*mil\b)?(\s*reais\b)?/g)) {
    if (!m[1] && !m[3] && !m[4]) continue;
    out.push(Number(m[2].replace(/\.(?=\d{3}\b)/g, '').replace(',', '.').replace(/\.$/, '')) * (m[3] ? 1000 : 1));
  }
  return out;
}
const percentIn = (text: string) => [...text.matchAll(/(\d+(?:[.,]\d+)?)\s*(?:%|por cento)/gi)].map((m) => m[1].replace(',', '.'));
const linksIn = (text: string) => [...text.matchAll(/(?:https?:\/\/|www\.)\S+|\b[\w-]+\.(?:com|net|org|me|br|app)\b\S*/gi)].map((m) => m[0].toLowerCase().replace(/[.,;:!?)]+$/, ''));
const datesIn = (text: string) => [...text.matchAll(/\b(\d{1,2})\/(\d{1,2})\b/g)].map((m) => `${Number(m[1])}/${Number(m[2])}`);
const hoursIn = (text: string) => [...text.matchAll(/\b(\d{1,2})\s*(?:h|:|hs|horas?)\s*(\d{2})?\b/gi)].map((m) => `${Number(m[1])}:${m[2] ?? '00'}`);
/** "16 e 17/01" também é o dia 16/01. */
const datesOfBase = (base: string) => [
  ...datesIn(base),
  ...[...base.matchAll(/((?:\d{1,2}\s*(?:,|e)\s*)+)\d{1,2}\/(\d{1,2})\b/g)].flatMap((m) => [...m[1].matchAll(/\d{1,2}/g)].map((d) => `${Number(d[0])}/${Number(m[2])}`)),
];

const PROMISE = /(?<!nao )\b(esta|foi|ficou|fica) (reservad|confirmad|garantid|pag[oa]\b)/;
const LATER = /\b(so|apenas|somente|depois|quando|assim que|ate|se)\b/;
const promises = (text: string): boolean =>
  plain(text)
    .split(/[.!?\n]+/)
    .some((s) => PROMISE.test(s) && !LATER.test(s));

/** Por que esta resposta não pode sair. Null: pode. */
export function unsafe(text: string, base: string): string | null {
  const money = new Set(moneyIn(base));
  if (moneyIn(text).some((v) => !money.has(v))) return 'A resposta tinha um valor que não está na base.';
  const percent = new Set(percentIn(base));
  if (percentIn(text).some((v) => !percent.has(v))) return 'A resposta tinha uma porcentagem que não está na base.';
  const low = base.toLowerCase();
  if (linksIn(text).some((l) => !low.includes(l))) return 'A resposta tinha um link que não está na base.';
  const dates = new Set(datesOfBase(base));
  if (datesIn(text).some((d) => !dates.has(d))) return 'A resposta tinha uma data que não está na base.';
  if (promises(text)) return 'A resposta dava a reserva como confirmada, e só a equipe confirma.';
  if (text.length > MAX_TEXT) return 'A resposta ficou longa demais.';
  return null;
}

const MAX_TEXT = 900;
const MAX_BUTTONS = 3;
const BUTTON_MAX = 20;

const ACTIONS: Record<string, AgentExit | null> = { responder: null, reservar: 'reservar', proxima_edicao: 'proxima', urgencia: 'urgencia', equipe: 'equipe' };

/** Formato que a IA é obrigada a seguir. */
export const REPLY_SCHEMA = {
  type: 'object',
  properties: {
    acao: { type: 'string', enum: Object.keys(ACTIONS), description: 'responder: continua a conversa. Os outros valores encerram a sua parte.' },
    mensagens: { type: 'array', items: { type: 'string' }, description: 'De 1 a 3 mensagens curtas para a pessoa, na ordem. Só saem quando acao é responder.' },
    botoes: { type: 'array', items: { type: 'string' }, description: 'Até 3 botões de até 20 letras. Vazio quando não ajuda.' },
    area: { type: 'string', description: 'O que a pessoa quer melhorar, se ela disse. Senão, vazio.' },
    dia: { type: 'string', description: 'O dia que a pessoa escolheu, com a data, igual à base. Senão, vazio.' },
    horario: { type: 'string', description: 'O horário que a pessoa escolheu, igual à base. Senão, vazio.' },
  },
  required: ['acao', 'mensagens', 'botoes', 'area', 'dia', 'horario'],
  additionalProperties: false,
} as const;

const EMOJI = /\p{RI}{2}|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic})*|\uFE0F?\u20E3/gu;
/** O emoji da marca é a águia. Se a IA usar outro, a mensagem sai sem ele. */
export function onlyEagle(text: string): string {
  const kept = text.replace(EMOJI, (e) => (e.startsWith('🦅') ? '🦅' : /[©®™]/.test(e) ? e : ''));
  if (kept === text) return text;
  return kept.replace(/ +([.,!?;:])/g, '$1').replace(/ {2,}/g, ' ').replace(/^ +| +$/gm, '').trim() || '🦅';
}

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');

/** O mesmo formato, com a leitura para o card. Vem depois das mensagens: a resposta para a pessoa é escrita primeiro. */
export const READING_SCHEMA = {
  ...REPLY_SCHEMA,
  properties: {
    ...REPLY_SCHEMA.properties,
    intencao: { type: 'string', enum: Object.keys(INTENTS), description: 'O que a pessoa quer agora.' },
    pesando: { type: 'string', enum: Object.keys(OBJECTIONS), description: 'O que mais a impede de seguir. nada quando ela não mostrou nenhum impedimento.' },
    sentimento: { type: 'string', enum: Object.keys(FEELINGS), description: 'Como ela parece estar. neutro quando não há sinal claro.' },
  },
  required: [...REPLY_SCHEMA.required, 'intencao', 'pesando', 'sentimento'],
} as const;

/** Lê e confere a resposta da IA. Lança com o motivo quando ela não pode ser usada. */
export function readReply(raw: string, base: string, can: AgentCan): AgentReply {
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new Error('A IA respondeu fora do formato.');
  }
  if (!v || typeof v !== 'object' || typeof v.acao !== 'string' || !Object.hasOwn(ACTIONS, v.acao)) throw new Error('A IA respondeu fora do formato.');
  const exit = ACTIONS[v.acao];
  const day = clean(v.dia, 40);
  const time = clean(v.horario, 20);
  // Dia e horário só valem se existirem na base.
  const dates = new Set(datesOfBase(base));
  const hours = new Set(hoursIn(base));
  const notes: AgentNotes = {
    ...NO_NOTES,
    area: clean(v.area, 80),
    day: datesIn(day).length && datesIn(day).every((d) => dates.has(d)) ? day : '',
    time: hoursIn(time).length && hoursIn(time).every((h) => hours.has(h)) ? time : '',
  };
  const reading = readingOf(v.intencao, v.pesando, v.sentimento);
  if (exit) return { exit, texts: [], buttons: [], notes, ...(reading && { reading }) };
  const texts = bubbles(Array.isArray(v.mensagens) ? v.mensagens.filter((m): m is string => typeof m === 'string').map(onlyEagle) : []);
  if (!texts.length) throw new Error('A IA não escreveu a resposta.');
  const titles = can.buttons && Array.isArray(v.botoes) ? [...new Set(v.botoes.map((b) => clean(typeof b === 'string' ? onlyEagle(b) : b, 60)).filter((b) => b && b.length <= BUTTON_MAX))].slice(0, MAX_BUTTONS) : [];
  const reason = unsafe([...texts, ...titles].join('\n'), base);
  if (reason) throw new Error(reason);
  return { exit: null, texts, buttons: titles, notes, ...(reading && { reading }) };
}
