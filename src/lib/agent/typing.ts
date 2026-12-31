/** Conversa em mensagens curtas, no ritmo de quem digita. Vale para o motor e para a tela de teste. */

const BUBBLE_MAX = 200;
const MAX_BUBBLES = 4;
/** Fim de frase. "Dr. Ritchie" e "Av. do Contorno" não terminam frase. */
const SENTENCE = /(?<=[.!?])(?<!\b(?:dr|dra|sr|sra|av|r|n)\.)\s+/i;

/** Divide o que ficou comprido, sem cortar frase no meio. */
export function bubbles(texts: string[]): string[] {
  const out: string[] = [];
  for (const block of texts.flatMap((t) => t.split(/\n\s*\n/))) {
    let now = '';
    const text = block.trim();
    for (const s of text.length > BUBBLE_MAX ? text.split(SENTENCE) : [text]) {
      if (now && now.length + s.length + 1 > BUBBLE_MAX) {
        out.push(now);
        now = s;
      } else now = now ? `${now} ${s}` : s;
    }
    if (now) out.push(now);
  }
  // Mensagens demais também cansam: o que sobra vai junto na última.
  return out.length > MAX_BUBBLES ? [...out.slice(0, MAX_BUBBLES - 1), out.slice(MAX_BUBBLES - 1).join('\n')] : out;
}

/** Quanto tempo o "digitando" aparece antes desta mensagem. */
export const typingMs = (text: string): number => Math.min(5000, Math.max(1200, 600 + text.length * 28));
