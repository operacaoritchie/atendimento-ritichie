import { canSeeChannel, canSend } from '@/lib/crm-access';
import { loadMcpSettings } from '@/lib/mcp/settings';
import { loadLead } from '@/lib/mcp/write-tools';
import { conversationsOf, McpToolError, type McpContext } from '@/lib/mcp/tools';
import { hasConversation } from '@/lib/person';
import { humanReplied } from '@/lib/server/flows';
import { recordSent } from '@/lib/server/ledger';
import { hasApiKey, zernioFetch } from '@/lib/server/zernio';
import { friendlyUsageError } from '@/lib/usage';

/**
 * Enviar mensagem pelo MCP. É a única ferramenta que sai do CRM e chega a uma pessoa de verdade,
 * por isso tem chave própria no painel (nasce desligada) e as mesmas travas da tela:
 * permissão de enviar, canal liberado e só para lead que a pessoa enxerga (o banco decide).
 * Só texto, e só para lead que já tem conversa: o destinatário nunca é um número digitado.
 */

const MAX_TEXT = 4096; // limite de texto do WhatsApp

export interface EnviarMensagemArgs {
  id: string;
  texto: string;
}

function upstreamMessage(json: Record<string, unknown> | null): string | null {
  const error = json?.error;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') {
    return (error as { message: string }).message;
  }
  return typeof json?.message === 'string' ? json.message : null;
}

export async function enviarMensagem(ctx: McpContext, args: EnviarMensagemArgs) {
  const settings = await loadMcpSettings(ctx.db);
  if (!settings.allow_send) {
    throw new McpToolError(
      'O envio de mensagens pelo assistente está desligado. Um administrador liga em Integrações → Assistente (MCP).',
    );
  }
  if (!canSend(ctx.me)) throw new McpToolError('Você não tem permissão para enviar mensagens.');

  const text = (args.texto ?? '').trim();
  if (!text) throw new McpToolError('Escreva o texto da mensagem.');
  if (text.length > MAX_TEXT) throw new McpToolError(`A mensagem pode ter até ${MAX_TEXT} caracteres.`);

  const lead = await loadLead(ctx.db, args.id);
  if (!canSeeChannel(ctx.me, lead.platform)) throw new McpToolError('Você não tem acesso a este canal.');
  // O segundo negócio da pessoa não tem conversa própria: vale a dela, no mesmo canal.
  const conv = hasConversation(lead.conversation_id)
    ? { account_id: lead.account_id, conversation_id: lead.conversation_id }
    : (await conversationsOf(ctx.db, lead)).find((c) => c.platform === lead.platform);
  if (!conv?.account_id) {
    throw new McpToolError(
      'Este lead só preencheu o formulário e ainda não tem conversa. A primeira mensagem para ele precisa ser um template, enviado pelo CRM.',
    );
  }
  if (!hasApiKey()) throw new McpToolError('O envio não está configurado no servidor (falta a chave da Zernio).');

  const upstream = await zernioFetch(`/v1/inbox/conversations/${encodeURIComponent(conv.conversation_id)}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ accountId: conv.account_id, message: text }),
  });
  const raw = await upstream.text();
  let json: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(raw);
    json = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    json = null;
  }

  if (!upstream.ok) {
    const code = typeof json?.code === 'string' ? json.code : undefined;
    const friendly = friendlyUsageError(upstream.status, code);
    if (friendly) throw new McpToolError(friendly);
    if (upstream.status === 504) throw new McpToolError('A Zernio demorou para responder. Não dá para saber se a mensagem saiu: confira a conversa no CRM antes de tentar de novo.');
    const detail = upstreamMessage(json);
    throw new McpToolError(
      `A mensagem não foi enviada${detail ? `: ${detail.slice(0, 200)}` : '.'} No WhatsApp, fora da janela de 24 horas desde a última mensagem do lead, só template aprovado é aceito (envie pelo CRM).`,
    );
  }

  await humanReplied(ctx.db, conv.account_id, conv.conversation_id);
  const data = json?.data as { messageId?: unknown } | undefined;
  if (typeof data?.messageId === 'string' && data.messageId) {
    await recordSent(ctx.db, {
      messageId: data.messageId,
      accountId: conv.account_id,
      conversationId: conv.conversation_id,
      kind: 'text',
    });
  }
  return {
    enviada: true,
    para: lead.name ?? 'Sem nome',
    canal: lead.platform === 'instagram' ? 'Instagram' : 'WhatsApp',
    caracteres: text.length,
  };
}
