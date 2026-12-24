import type { OutMessage } from './run';
import type { FlowPlatform } from './types';

/** Regras de conversa que valem igual no envio de verdade e no botão Testar. */

export const STOP_WORDS = new Set(['sair', 'parar', 'pare', 'stop', 'descadastrar', 'unsubscribe']);
export const BACK_WORDS = new Set(['voltar', 'start']);
export const STOP_REPLY = 'Pronto, você não vai mais receber mensagens automáticas. Para voltar a receber, escreva VOLTAR.';

/** Como a mensagem sai em cada canal. No WhatsApp não existe botão de link, e cabem até 3 respostas: o resto vira texto. */
export function forChannel(platform: FlowPlatform, m: OutMessage): OutMessage {
  if (platform !== 'whatsapp') return m;
  const links = (m.buttons ?? []).filter((b) => b.url).map((b) => `${b.title}: ${b.url}`);
  const list = (m.quickReplies?.length ?? 0) > 3 ? m.quickReplies!.map((q, i) => `${i + 1}. ${q.title}`).join('\n') : '';
  return {
    ...m,
    text: [m.text, ...links, list].filter(Boolean).join('\n\n'),
    buttons: m.buttons?.filter((b) => !b.url),
    quickReplies: list ? undefined : m.quickReplies,
  };
}
