# Zerncrm: arquitetura, banco, segurança e instalação

Atualizado em 31/12/2026. Descreve o que está em `main`. Para o que o sistema faz do ponto de vista de quem usa, veja [`funcionalidades.md`](funcionalidades.md).

## Visão geral

```
Navegador (Next.js, React, TanStack Query)
   |                         |
   | /api/* (rotas do app)   | Supabase direto (login, leads, etapas,
   v                         v  etiquetas, metas...) com RLS
Servidor Next.js          Supabase (Auth, Postgres, Realtime)
   |
   v
API da Zernio  ->  WhatsApp oficial, Instagram, Meta (conversões e formulários)
```

- **As conversas não ficam no banco**, com uma exceção: as últimas falas de quem conversa com o [Agente de IA](agente-de-ia.md#dados-e-privacidade). A lista e as mensagens são lidas ao vivo da Zernio pelas rotas `/api/*`, que anexam a chave no servidor. A chave nunca vai ao navegador.
- **O CRM fica no Supabase:** equipe, etapas, leads, notas, histórico, etiquetas, metas, automações, fila de eventos da Meta e o livro-caixa de mensagens (só metadados, sem o texto).
- **O navegador fala direto com o Supabase** para os dados do CRM. Quem protege esses dados são as regras de acesso por linha (RLS) do banco, não o servidor do app.
- **A única tarefa agendada que chama o servidor é o relógio dos fluxos**, a cada minuto, pelo banco. Outras duas rodam só dentro do banco, uma vez por dia: a limpeza do histórico de tarefas e a da memória do Agente de IA. As sincronizações rodam enquanto alguém está com o CRM aberto. Os pontos que recebem chamadas de fora do navegador são quatro: o webhook da Zernio, o áudio das ligações, o relógio dos fluxos e o servidor MCP (`/api/mcp`).

## Organização do código

| Pasta | O que tem |
|---|---|
| `src/app` | Páginas (`/`, `/pipeline`, `/contatos`, `/resultados`, `/settings`, `/settings/funil`, `/flows`, `/flows/agente`, `/team`, `/login`, `/pending`) e rotas de `/api` |
| `src/components` | Componentes por área: `conversation-list`, `thread`, `composer`, `pipeline`, `contacts`, `results`, `funnel`, `flows`, `agent`, `mcp`, `team`, `meta`, `usage`, `ui` |
| `src/hooks` | Acesso a dados com TanStack Query (`useCrm`, `useMeta`, `useUsage`, `useConversations`...) |
| `src/lib` | Regras puras, sem tela e sem rede (permissões, Radar, janela grátis, metas, automações, eventos da Meta, formatação). É onde estão quase todos os testes |
| `src/lib/server` | Código só de servidor: cliente da Zernio, guardas de permissão, push |
| `src/middleware.ts` | Login e aprovação em toda requisição |
| `supabase/migrations` | O banco inteiro, em ordem |

## Rotas de `/api`

| Rota | O que faz |
|---|---|
| `conversations`, `conversations/[id]`, `.../messages`, `.../read`, `.../typing`, `.../reactions` | Lista, abre, envia, edita, apaga, reage e marca como lida, pela Zernio |
| `whatsapp/templates`, `flows`, `calls`, `call-permissions`, `block-users` | Recursos do WhatsApp. Mandar um modelo para a Meta (`POST whatsapp/templates`) é só do administrador, e o texto é conferido de novo no servidor |
| `accounts`, `settings`, `media` | Contas conectadas, contas acompanhadas (cookie) e mídia |
| `leads/sync` | Cria um lead por conversa nova de WhatsApp, atualiza os existentes, lê as mensagens para as métricas, cria os cards de formulário e marca os cliques de anúncio |
| `meta/sync`, `meta/forms` | Fila e envio dos eventos de conversão; lista de formulários |
| `usage/sync` | Preenche o livro-caixa de mensagens do mês |
| `push/config`, `subscribe`, `unsubscribe`, `test` | Notificações neste aparelho |
| `webhooks/zernio` | Recebe mensagens e comentários da Zernio: grava o lead do WhatsApp, dispara o push e, depois de responder, passa pelos fluxos. Sem sessão: confere a assinatura |
| `webhooks/flows-tick` | Relógio dos fluxos, chamado a cada minuto. Sem sessão: confere com o banco o segredo guardado no Vault |
| `flows/agent` | Uma resposta do Agente de IA para o botão Testar. Só administrador; não envia nada, só registra o custo |
| `mcp` | Servidor MCP (leads, resultados, fluxos e modelos, conforme as chaves do painel). Sem cookie de sessão: confere o token OAuth do Supabase Auth. Veja [`mcp.md`](mcp.md) |

As chamadas à Zernio têm tempo limite de 30 s até a resposta começar (120 s em envio de arquivo). Passado o prazo, a rota devolve 504 em JSON (`upstream_timeout`). As três sincronizações têm `maxDuration` de 120 s.

A Zernio aceita um número fixo de chamadas por minuto, dividido entre tudo que usa a conta. Para não gastar à toa:

- **Contas, perfis e modelos** ficam guardados em `src/lib/server/shared-cache.ts`, no cache da Vercel, que todos os servidores dividem (5 minutos para contas e perfis, 2 para modelos). A tela de Integrações lê de novo ao atualizar, e publicar um fluxo sempre confere os modelos na hora.
- **Sincronização de leads:** lê todas as páginas ao abrir o CRM, a cada 10 minutos e no botão de atualizar. Nas outras rodadas (`scope=recent`) para na primeira conversa parada há mais de uma hora. Quem decide é `src/lib/lead-sync-runner.ts`.

## Banco de dados

Tudo está em `supabase/migrations/`, em 53 arquivos, para rodar em ordem.

| Tabela | Para quê |
|---|---|
| `team_members`, `team_invites` | Equipe, aprovação, papel, permissões e canais |
| `pipeline_stages` | Etapas do funil, tipo (andamento, ganho, perda) e evento da Meta por caminho |
| `leads` | Um **negócio**: a pessoa em um funil. `person_id` diz de quem é (linhas com o mesmo valor são da mesma pessoa). Guarda etapa, responsável, valor, motivo, data marcada, próxima ação, origem, campos de mensagem e `ai_reading`, a leitura do Agente de IA |
| `lead_notes`, `lead_events` | Notas e histórico de mudanças, com a volta ao robô e quem devolveu (`robot_back`) |
| `tags`, `lead_tags` | Etiquetas |
| `lead_date_types` | Tipos da data marcada |
| `lead_automations` | Regras por origem |
| `lead_conversations` | Segunda conversa de um lead: a mesma pessoa no Direct e no WhatsApp, em um card só. Vê quem vê o lead e o canal dela; ninguém grava direto |
| `lead_merges` | O card que sumiu quando dois viraram um, para conferir. Só administrador lê; some junto com o card que ficou |
| `flows`, `flow_versions` | O desenho que está sendo editado e cada versão publicada. O que roda é a versão publicada |
| `flow_people`, `flow_sessions` | Quem passou por um fluxo (respostas, etiquetas, pausa do robô) e em que bloco está. Só pelas funções do banco |
| `flow_events`, `flow_inbound` | O que aconteceu em cada bloco e os avisos já tratados (7 dias), para não repetir |
| `flow_bridges` | A passagem do Instagram para o WhatsApp: um código por botão enviado, que vale uma vez e por 24 horas. Só pelas funções do banco. Veja [`agente-de-ia.md`](agente-de-ia.md#do-instagram-para-o-whatsapp) |
| `agent_settings`, `agent_replies` | Agente de IA: ligado, por onde atende, leitura no card e limite do mês, em uma linha só; e cada resposta, com o custo. Só administrador lê |
| `flow_template_sends` | Contagem dos modelos que os fluxos mandaram, para os limites (30 dias, sem nome nem texto). Só pelas funções do banco |
| `whatsapp_template_drafts` | Rascunhos de modelo do WhatsApp, até irem para a Meta. Só administrador |
| `crm_goals` | Metas do mês |
| `lead_blocklist` | Telefones de leads excluídos, que não voltam a virar lead (chave: DDD + últimos 8 dígitos). Leem os aprovados; só o administrador grava e apaga |
| `message_ledger`, `usage_settings`, `usage_adjustments` | Consumo de mensagens (só metadados). `template` guarda o nome do modelo enviado |
| `meta_settings`, `meta_events` | Configuração e fila dos eventos de conversão |
| `push_subscriptions` | Aparelhos com notificação ligada |
| `mcp_settings` | Chaves do assistente (MCP), em uma linha só: ligado, pode alterar dados, pode enviar e publicar. Leem os aprovados; só o administrador altera |
| `brand_settings` | Título e frase da tela de login, em uma linha só. É a única tabela de leitura pública (a tela de login é vista antes de entrar; são só dois textos curtos). Só o administrador atualiza |

Funções principais: `crm_metrics` (todos os números do Dashboard em um JSON), `crm_goal_progress` (realizado das metas), `usage_month` (consumo), `meta_overview` (saúde da Meta), `team_create_member` e `team_set_password` (só administrador), `automation_apply_existing`, `create_stage` e `reorder_stages`, e as três `push_webhook_*` usadas pelo webhook.

**Histórico e atendimento no card** (telas em [`funcionalidades.md`](funcionalidades.md)):

- `lead_history` junta o que já está registrado (mensagens, fluxos, IA, etapas e datas), sem texto de mensagem. Só para quem está logado e vê o lead. `src/lib/lead-history.ts` monta as frases (`buildHistory`) e o resumo "Atendimento agora" (`attendanceOf`), sem IA.
- `ledger_mark_templates` completa o nome do modelo em mensagem já registrada, quando o consumo é atualizado. Modelo enviado por fora do CRM não conta como resposta da equipe, no card e nos resultados do fluxo.
- `flow_old_button` diz como começava um fluxo que saiu do ar, para `replacementOf` (`src/lib/flows/match.ts`) achar o que o substituiu. Só para o servidor, com o segredo do webhook.

O esquema `private` guarda as funções de apoio das regras de acesso (`is_admin`, `is_approved`, `sees_all_leads`, `sees_channel`, `member_allows`, `lead_origin`, `phone_key`) e o hash do segredo do webhook.

**Gatilhos em `leads` que rodam quando o lead nasce**, nesta ordem (antes de gravar, por ordem alfabética do nome): `leads_00_blocklist` (descarta, sem erro, a linha cujo telefone está em `lead_blocklist`; o `00` no nome garante que rode primeiro), `leads_automation_owner` (define o responsável pela regra de origem) e, depois de gravar, `leads_automation_tags` (aplica as etiquetas). A mesma lógica de chave de telefone existe no banco (`private.phone_key`) e no código (`phoneKey()` em `src/lib/meta-capi.ts`) e precisa ficar igual nos dois.

**Excluir lead** é feito pelo navegador direto no Supabase: a regra `leads_delete` só aceita administrador, e as notas, o histórico, as etiquetas e os eventos da Meta do lead saem em cascata. Antes de apagar, o app grava o telefone na `lead_blocklist` (`useDeleteLeads`, em `src/hooks/useCrm.ts`).

### Uma pessoa, vários negócios

- **Pessoa** é o conjunto de linhas de `leads` com o mesmo `person_id`. Não há tabela separada: nome, telefone e @ ficam no negócio, e um gatilho os repete no segundo.
- **A conversa fica em um negócio só** (`account_id` + `conversation_id` é único). O segundo guarda `deal:<id>`, como o card de formulário guarda `form:<id>`. Antes de chamar a Zernio com um `conversation_id`, use `hasConversation()` (`src/lib/person.ts`).
- **As conversas da pessoa** vêm de `lead_links()`, com as regras de responsável e de canal. Quem cuida de um negócio vê as conversas da pessoa inteira, nos canais liberados para ele.
- **Junta sozinho** só com prova forte: o número da conversa do WhatsApp ou o código do botão do Direct. Telefone digitado só gera aviso, e a equipe confirma (`person_merge`).
- **Robô:** `private.current_deal` escolhe o negócio atual (o aberto mais novo). O bloco de lead que manda para outro funil abre outro negócio, a não ser que o card ainda esteja em "Novo lead".
- **Apagar um negócio** passa a conversa para o outro da mesma pessoa.
- Ninguém grava `person_id` pela própria sessão: o gatilho `leads_person` ignora o valor.

## Permissões: três camadas

1. **Middleware** (`src/middleware.ts`): toda página e toda rota de `/api` exige login e aprovação. Ficam abertos só `/login`, `/auth` e `/api/webhooks` (e os arquivos de imagem e de vídeo, `.svg .png .jpg .jpeg .gif .webp .ico .mp4 .webm`, que o `matcher` deixa de fora para a tela de login carregar a águia); a rota `/api/mcp` e a descoberta OAuth também não usam cookie, porque conferem um token próprio. Sem login, a API responde 401 e a página vai para o login; sem aprovação, 403 e `/pending`. Para não consultar o banco a cada requisição, o middleware guarda por 15 segundos, na memória do servidor, que a pessoa já foi conferida como aprovada. Só "aprovado" é guardado: quem não está aprovado é conferido toda vez.
2. **Guardas das rotas** (`src/lib/server/access.ts`): `guardConversation` e `guardSend` conferem a permissão de enviar, o canal (descoberto pela conta da chamada; sem prova de canal, nega) e, para quem vê só os próprios leads, se a conversa é de um lead dele.
3. **Banco (RLS):** todas as tabelas têm regras por linha. É a camada que vale para o que o navegador lê e grava direto no Supabase: visibilidade de leads por responsável e por canal, mover etapa, Dashboard, e tudo o que é só de administrador.

Revogar o acesso de alguém pode levar até 15 segundos para valer no middleware. As guardas e o banco conferem o estado real na hora.

## Segurança

- **Chave da Zernio** só no servidor. As únicas variáveis públicas são o endereço e a chave pública do Supabase e a flag do discador.
- **Webhook:** confere o formato e a assinatura `X-Zernio-Signature` (HMAC-SHA256 do corpo, comparação em tempo constante). Como não tem sessão, lê os aparelhos por funções do banco que exigem um segredo; no banco fica só o hash SHA-256 dele. Não usa a chave de serviço do Supabase.
- **Fila dos fluxos:** quando a Zernio recusa por excesso (429, ou o limite por hora da Meta), o motor para naquele bloco com `FlowBusy` e a conversa espera em `flow_sessions` (`waiting = 'time'`, com `fila_em` e `fila_desde` em `vars`). O relógio de cada minuto (`drainDue`) atende em turmas de 25 por até 45 segundos e continua da mesma parte, sem repetir a que já saiu. Desiste depois de 12 horas.
- **Fluxos:** o motor (`src/lib/flows`) não conhece banco nem rede e é o mesmo do botão Testar. No servidor, `flow_begin` prende uma pessoa por vez e `flow_commit` grava o resultado de uma vez; as duas exigem o `PUSH_WEBHOOK_TOKEN`. Antes de mandar um modelo, `flow_may_message` confere quem pediu para sair, a lista de bloqueio e os limites; sem conseguir conferir, não envia.
- **Telefone digitado não é confirmado.** Só o número da própria conversa do WhatsApp junta a pessoa a um card que já existe ou tira alguém da lista de bloqueio.
- **Agente de IA** (completo em [`agente-de-ia.md`](agente-de-ia.md)): o motor pede a resposta por `deps.agent`. No servidor, quem responde é `src/lib/server/agent-live.ts`: antes de cada rodada, `agent_may_reply` confere no banco se o agente está ligado, se a porta daquele atendimento está aberta (`src/lib/flows/agent-at.ts`: WhatsApp, Instagram ou chegada pelo botão) e se o mês está dentro do limite. Sem isso, os fluxos com agente somem da lista e os outros atendem como sempre. Cada pedido à IA vai para `agent_replies` (`agent_log`); se o registro falhar, a resposta não sai. No limite, o banco desliga o agente e a equipe recebe um push. O que a pessoa escreveu não é copiado para o registro. Foto e PDF são baixados na hora por `src/lib/server/agent-files.ts` (o tipo vem do conteúdo; a chave da Zernio só vai para a Zernio), seguem para a IA e não são guardados. Áudio passa por `src/lib/server/transcribe.ts`, que usa a identidade do próprio deploy na Vercel (sem chave) e só provedor que não treina com o que recebe. As regras que não dependem da IA ficam em `src/lib/agent/rules.ts`; a chamada e a chave, em `src/lib/server/agent.ts`.
- **Editar e publicar fluxos** é só do administrador (regra do banco). Salvar e publicar conferem a revisão, então ninguém grava por cima da mudança de outra pessoa.
- **Opções no WhatsApp:** o toque é reconhecido pelo código da opção (`interactiveId`), não pelo texto.
- **Cabeçalhos** em todas as respostas (`next.config.ts`): `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, `Content-Security-Policy` com `frame-ancestors 'none'; base-uri 'self'; object-src 'none'` e `Permissions-Policy` (câmera, pagamento e USB desligados; microfone e localização só para o próprio app).
- **Otimizador de imagens desligado** (`images: { unoptimized: true }`): o app só usa `<img>`, então `/_next/image` não existe.
- **Eventos da Meta sem dados pessoais** e livro-caixa de mensagens sem o texto das conversas.
- **Senhas** nunca ficam em texto: o banco grava só o hash.

Limites conhecidos:

- Não há uma política completa de conteúdo (CSP) para scripts e imagens.
- As rotas só de leitura da Zernio (`accounts`, `media`, `templates`, `flows` e as de ligação) exigem login e aprovação, mas não conferem canal nem "só os próprios leads".
- O valor do negócio é escondido na tela de quem não vê o Dashboard, mas a coluna continua legível para quem enxerga o lead.
- `npm audit` de produção aponta o `postcss` embutido no Next 15 (só afeta build com CSS de terceiros). A correção oficial é o Next 16.
- Duas configurações ficam no painel do Supabase e não no código: desligar o cadastro aberto de novos usuários e ligar a proteção contra senhas vazadas. Recomenda-se fazer as duas.

## Testes e CI

- `npm test` roda o vitest (1.373 testes em 90 arquivos na data deste documento). Quase todos são de regras puras em `src/lib`.
- **Testes de permissão:**
  - `server-access.test.ts`: as guardas (login, aprovação, enviar, canal, só os próprios leads).
  - `middleware.test.ts`: o que fica aberto, o que responde 401 e 403, e a aprovação guardada por 15 s.
  - `api-guards.test.ts`: nas 14 rotas de escrita, a guarda roda antes e a Zernio não é chamada quando ela barra. Um vigia varre `src/app/api` e falha se aparecer rota de escrita sem guarda (as exceções ficam numa lista com o motivo).
  - `webhook-route.test.ts`: assinatura ausente, errada ou corpo alterado respondem 401.
- **CI** (`.github/workflows/ci.yml`): tipos, lint, testes e build a cada push em `main` e em pull requests. Ele avisa no GitHub, mas não bloqueia o deploy da Vercel, que começa no mesmo push. Para bloquear, use proteção de branch com pull requests.
- **O que não tem teste automático:** as regras do banco (RLS, gatilhos) e as telas.

## Instalar do zero

O passo a passo, com conferência em cada etapa, está em [`instalar-do-zero.md`](instalar-do-zero.md). Os comandos do banco ficam em `supabase/setup/`.

## Região e desempenho

- **Servidor e banco ficam em São Paulo** (`gru1` em `vercel.json` e `sa-east-1` no Supabase). A distância é paga em cada ida ao banco: se um mudar de lugar, o outro muda junto.
- **O relógio dos fluxos** roda a cada minuto dentro do banco, mas só chama o servidor quando há alguém com a espera vencida.
- **O plano do Supabase define o tamanho do servidor do banco.** No menor, consultas simples podem travar por segundos em horário de uso intenso. Como `anon` tem limite de 3 segundos, uma travada dessas cancela o `flow_begin`. O servidor tenta de novo até três vezes (`callBegin`, em `src/lib/server/flows.ts`): cancelado pelo banco, nada foi gravado, então não há resposta em dobro.

## Limites gerais

- A API v1 da Zernio, usada aqui, tem fim de suporte anunciado para 07/03/2027. A migração para a v2 não foi feita.
- Envio de eventos à Meta, leitura de consumo e card só de formulário dependem de alguém com o CRM aberto. Os eventos da Meta valem por 7 dias, então abrir o CRM uma vez por dia basta.
- `useLeads` carrega todos os leads de uma vez; serve bem até alguns milhares.
- O WhatsApp oficial não entrega a foto dos contatos, por isso aparecem as iniciais.
