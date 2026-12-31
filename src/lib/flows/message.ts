import type { OutMessage } from './run';
import type { FlowPlatform } from './types';

/** Regras de conversa que valem igual no envio de verdade e no botão Testar. */

export const STOP_WORDS = new Set(['sair', 'parar', 'pare', 'stop', 'descadastrar', 'unsubscribe']);
export const BACK_WORDS = new Set(['voltar', 'start']);
export const STOP_REPLY = 'Pronto, você não vai mais receber mensagens automáticas. Para voltar a receber, escreva VOLTAR.';

/** A pessoa respondeu uma pergunta com áudio ou foto. */
export const MEDIA_REPLY = 'Não consigo ouvir áudio nem ver foto por aqui. Pode escrever?';
/** A mesma situação com o Agente de IA, que lê foto, PDF e áudio: vídeo, contato ou localização. */
export const AGENT_MEDIA_REPLY = 'Não consigo abrir isso por aqui. Pode escrever?';
/** O áudio não deu para entender, ou a transcrição está fora do ar. */
export const AUDIO_REPLY = 'Não consegui ouvir o áudio agora. Pode escrever?';
/** Várias fotos mandadas juntas chegam como mensagens separadas: dentro deste tempo valem por uma. */
export const MEDIA_BURST_MS = 20_000;

/** Acima disso, as opções não cabem em botões no WhatsApp. */
export const WA_BUTTONS = 3;
/** Linhas que cabem na lista de tocar do WhatsApp. */
export const WA_LIST = 10;
/** O botão que abre a lista. */
export const LIST_BUTTON = 'Ver opções';

/**
 * Como a mensagem sai em cada canal. No WhatsApp: até 3 respostas são botões; de 4 a 10, uma lista de tocar;
 * um link sozinho é um botão. O que não cabe nisso (link junto de respostas, mais de 10 opções) vira texto.
 */
export function forChannel(platform: FlowPlatform, m: OutMessage): OutMessage {
  if (platform !== 'whatsapp') return m;
  const urls = (m.buttons ?? []).filter((b) => b.url);
  const count = m.quickReplies?.length ?? 0;
  const plainText = !!m.text?.trim() && !m.mediaUrl;
  if (plainText && urls.length === 1 && m.buttons!.length === 1 && !count) return { ...m, as: 'link' };
  if (plainText && count > WA_BUTTONS && count <= WA_LIST) return { ...m, as: 'list' };
  const links = urls.map((b) => `${b.title}: ${b.url}`);
  const numbered = count > WA_BUTTONS ? m.quickReplies!.map((q, i) => `${i + 1}. ${q.title}`).join('\n') : '';
  return {
    ...m,
    text: [m.text, ...links, numbered].filter(Boolean).join('\n\n'),
    buttons: m.buttons?.filter((b) => !b.url),
    quickReplies: numbered ? undefined : m.quickReplies,
  };
}
