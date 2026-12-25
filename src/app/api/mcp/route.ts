import { createMcpHandler, withMcpAuth } from 'mcp-handler';
import { MCP_INSTRUCTIONS, MCP_SERVER_INFO, registerZerncrmTools } from '@/lib/mcp/server';
import { verifyMcpToken } from '@/lib/server/mcp-auth';

/**
 * Servidor MCP do Zerncrm (Streamable HTTP), só de leitura.
 *
 * Esta rota fica fora do login por cookie do middleware porque quem chama é um cliente MCP, não o
 * navegador. A proteção é o `withMcpAuth` abaixo: sem um token válido do Supabase Auth a resposta
 * é 401 com o endereço da descoberta OAuth, e cada ferramenta consulta o banco como a pessoa do token.
 */
export const maxDuration = 60;

const handler = createMcpHandler((server) => registerZerncrmTools(server), {
  serverInfo: MCP_SERVER_INFO,
  instructions: MCP_INSTRUCTIONS,
  // As ferramentas só mudam com um deploy. Sem este aviso o cliente deixa uma escuta aberta até o corte de 60 s
  // e abre outra em seguida, o dia inteiro.
  capabilities: { tools: { listChanged: false } },
});

const authed = withMcpAuth(handler, verifyMcpToken, {
  required: true,
  resourceMetadataPath: '/.well-known/oauth-protected-resource/api/mcp',
});

export { authed as GET, authed as POST, authed as DELETE };
