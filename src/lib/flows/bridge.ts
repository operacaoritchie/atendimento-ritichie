import { chosenOption, type OutMessage } from './run';

/**
 * “Continuar no WhatsApp”: o que o motor, o servidor e o teste precisam saber sobre a passagem do Instagram
 * para o WhatsApp. O código vai no texto pronto do botão e diz quem é a pessoa quando ela chega.
 */

/** Sem 0, 1, I, L e O, que se confundem. As mesmas da tabela flow_bridges. */
const LETTERS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const SIZE = 8;
const CODE = /(?:^|[^A-Z0-9])([2-9A-HJKMNP-Z]{4})[-–—]([2-9A-HJKMNP-Z]{4})(?![A-Z0-9])/gi;

/** Código que ninguém adivinha: 31 letras em 8 posições, sorteadas pelo navegador ou pelo servidor. */
export function newCode(): string {
  let code = '';
  while (code.length < SIZE) {
    // 248 é o maior múltiplo de 31 que cabe em um byte: acima dele, algumas letras sairiam mais que outras.
    for (const b of crypto.getRandomValues(new Uint8Array(SIZE))) if (b < 248 && code.length < SIZE) code += LETTERS[b % 31];
  }
  return code;
}

/** O código que a pessoa mandou, ou null. Vale o último: o texto dela pode vir antes. */
export function readCode(text: string): string | null {
  const m = [...text.matchAll(CODE)].at(-1);
  return m ? `${m[1]}${m[2]}`.toUpperCase() : null;
}

export const WA_TEXT = 'Oi! Vim pelo Instagram e quero continuar meu atendimento.';
/** O texto que já sai escrito no WhatsApp da pessoa. */
export const readyText = (text: string | undefined, code: string): string => `${text?.trim() || WA_TEXT}\n\nCódigo: ${code.slice(0, 4)}-${code.slice(4)}`;

/** O que a pessoa escreveu ao chegar, sem o código: é assim que o Agente de IA lê. */
export const withoutCode = (text: string): string => text.replace(/\s*C[óo]digo:?\s*[2-9A-HJKMNP-Z]{4}[-–—][2-9A-HJKMNP-Z]{4}(?![A-Z0-9])/gi, '').trim();
/** Vai na conversa que o agente lê, para ele não começar do zero com quem já falou no Instagram. */
export const CAME = '[a pessoa veio do Instagram]';
/** Marca, na conversa do WhatsApp, que as respostas do Instagram valem como anotações do agente. */
export const ARRIVED = 'chegou';
/** Comentário que o agente responde no privado. */
export const COMMENTED = '[comentou em uma publicação]';

/** Número do WhatsApp como o link pede: só números, com o país. Null: não é um número que dê para chamar. */
export function waNumber(raw: string | undefined): string | null {
  const digits = (raw ?? '').replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 13) return null;
  return digits.length <= 11 ? `55${digits}` : digits;
}
export const waLink = (number: string, text: string): string => `https://wa.me/${number}?text=${encodeURIComponent(text)}`;

/** Reconheceu só pelo telefone, que pode ter sido digitado errado: antes de continuar, confirma sem dizer nada da pessoa. */
const YES = { id: 'sim', title: 'Sim, fui eu' };
const NO = { id: 'nao', title: 'Não fui eu' };
export const ASK: OutMessage = {
  text: 'Oi! Alguém falou com a gente pelo Instagram e deixou este número de WhatsApp. Foi você?',
  // Fora do formato dos botões de fluxo de propósito: tocado depois, não pode pular a confirmação.
  buttons: [YES, NO].map((o) => ({ title: o.title, payload: `ponte:${o.id}` })),
};
export const saidYes = (text: string): boolean => chosenOption({ options: [YES, NO] }, text) === YES.id;
/** Guardado na conversa do WhatsApp enquanto a confirmação não vem. */
export const ASKING = 'ponte';
