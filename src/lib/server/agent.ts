import Anthropic from '@anthropic-ai/sdk';
import { systemPrompt, turnPrompt } from '@/lib/agent/prompt';
import { READING_SCHEMA, readReply, REPLY_SCHEMA } from '@/lib/agent/rules';
import type { AgentCan, AgentLine, AgentNotes, AgentReply } from '@/lib/agent/types';
import type { AgentFile } from '@/lib/server/agent-files';

/** Conversa com a IA. A chave fica só aqui, no servidor. */

const MODEL = 'claude-opus-5-6';
/** O banco solta a pessoa em 90 segundos: a IA e as pausas da conversa precisam caber nisso. */
const TIMEOUT_MS = 35_000;
const TIMEOUT_MIN_MS = 10_000;
/** US$ por milhão de tokens deste modelo. Se outro modelo responder no lugar, o custo é aproximado. */
const PRICE = { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 };

/** Um PDF comprido custaria várias respostas de uma vez. Contar antes é de graça. */
const MAX_INPUT_TOKENS = 40_000;
const COUNT_TIMEOUT_MS = 5_000;

export const hasAgentKey = (): boolean => !!process.env.ANTHROPIC_API_KEY;

export interface AgentAnswer {
  reply: AgentReply | null;
  /** Por que não há resposta. A conversa vai para a equipe. */
  error?: string;
  usd: number;
}

function costOf(u: Anthropic.Beta.Messages.BetaUsage): number {
  const total = u.input_tokens * PRICE.input + u.output_tokens * PRICE.output + (u.cache_creation_input_tokens ?? 0) * PRICE.cacheWrite + (u.cache_read_input_tokens ?? 0) * PRICE.cacheRead;
  return total / 1_000_000;
}

function why(err: unknown): string {
  if (err instanceof Anthropic.APIConnectionTimeoutError) return 'A IA demorou demais para responder.';
  if (err instanceof Anthropic.AuthenticationError) return 'A chave da IA não foi aceita.';
  if (err instanceof Anthropic.RateLimitError) return 'A IA está recebendo pedidos demais agora.';
  if (err instanceof Anthropic.APIError && /credit balance|billing|spend limit/i.test(err.message)) return 'Os créditos da IA acabaram.';
  return 'A IA não respondeu agora.';
}

const blockOf = (f: AgentFile): Anthropic.Beta.Messages.BetaContentBlockParam =>
  f.kind === 'pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: f.data } }
    : { type: 'image', source: { type: 'base64', media_type: f.type, data: f.data } };

/** `ms`: quanto tempo resta para ela pensar. `reads`: pedir também a leitura para o card. */
export async function askAgent(q: { base: string; can: AgentCan; known: AgentNotes; lines: AgentLine[]; files?: AgentFile[]; ms?: number; followUp?: { guide: string }; reads?: boolean }): Promise<AgentAnswer> {
  let usd = 0;
  try {
    const client = new Anthropic({ timeout: Math.max(TIMEOUT_MIN_MS, Math.min(TIMEOUT_MS, q.ms ?? TIMEOUT_MS)), maxRetries: 0 });
    const files = q.files ?? [];
    const messages: Anthropic.Beta.Messages.BetaMessageParam[] = [{ role: 'user', content: [...files.map(blockOf), { type: 'text', text: turnPrompt(q.lines, q.known, new Date(), files.length, q.followUp) }] }];
    if (files.some((f) => f.kind === 'pdf')) {
      const { input_tokens } = await client.beta.messages.countTokens({ model: MODEL, messages }, { timeout: COUNT_TIMEOUT_MS });
      if (input_tokens > MAX_INPUT_TOKENS) return { reply: null, usd, error: 'O PDF é comprido demais para o agente ler.' };
    }
    const res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 4000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema: q.reads ? READING_SCHEMA : REPLY_SCHEMA } },
      system: [{ type: 'text', text: systemPrompt(q.base, q.can, q.reads), cache_control: { type: 'ephemeral' } }],
      messages,
    });
    usd = costOf(res.usage);
    if (res.stop_reason !== 'end_turn') return { reply: null, usd, error: res.stop_reason === 'refusal' ? 'A IA preferiu não responder a esta mensagem.' : 'A resposta da IA veio incompleta.' };
    const text = res.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
    try {
      return { reply: readReply(text, q.base, q.can), usd };
    } catch (err) {
      return { reply: null, usd, error: (err as Error).message };
    }
  } catch (err) {
    // Só o tipo do erro: a mensagem da pessoa não vai para o registro do servidor.
    console.error('agente de IA:', err instanceof Anthropic.APIError ? `${err.name} ${err.status ?? ''}` : 'falha inesperada');
    return { reply: null, usd, error: why(err) };
  }
}
