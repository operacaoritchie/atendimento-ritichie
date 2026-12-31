import { getVercelOidcToken } from '@vercel/oidc';

/**
 * Áudio vira texto pelo AI Gateway da Vercel. Não há chave: o servidor se identifica com o token do próprio deploy.
 * Só provedor que não treina com o que recebe. Nem o áudio nem o texto vão para o log.
 */

const URL_ = 'https://ai-gateway.vercel.sh/v4/ai/transcription-model';
const MODEL = 'mistral/voxtral-mini-transcribe-3';
const USD_PER_SECOND = 0.00005834;

/** Sem crédito, sem acesso ou com pedidos demais: a pessoa pode escrever, e a conversa segue. */
export class NoTranscription extends Error {}
const CLOSED: Record<number, string> = {
  401: 'A Vercel não reconheceu o servidor na transcrição.',
  402: 'A transcrição de áudio está sem crédito na Vercel.',
  403: 'A Vercel não liberou a transcrição de áudio.',
  429: 'A transcrição de áudio recebeu pedidos demais.',
};

export async function transcribe(audio: { type: string; data: string; seconds: number }, signal: AbortSignal): Promise<{ text: string; usd: number }> {
  let res: Response;
  try {
    res = await fetch(URL_, {
      method: 'POST',
      signal,
      headers: {
        Authorization: `Bearer ${await getVercelOidcToken()}`,
        'Content-Type': 'application/json',
        'ai-gateway-protocol-version': '0.0.1',
        'ai-transcription-model-specification-version': '4',
        'ai-model-id': MODEL,
      },
      body: JSON.stringify({ audio: audio.data, mediaType: audio.type, providerOptions: { gateway: { disallowPromptTraining: true } } }),
    });
  } catch (err) {
    console.error('agente de IA: transcrição', err instanceof Error ? err.name : 'falha');
    throw new Error('A transcrição do áudio não respondeu.');
  }
  if (CLOSED[res.status]) throw new NoTranscription(CLOSED[res.status]);
  const body = res.ok ? ((await res.json().catch(() => null)) as { text?: unknown; durationInSeconds?: unknown } | null) : null;
  if (typeof body?.text !== 'string') {
    console.error('agente de IA: transcrição', res.status);
    throw new Error('A transcrição do áudio falhou.');
  }
  return { text: body.text.trim(), usd: (Number(body.durationInSeconds) || audio.seconds) * USD_PER_SECOND };
}
