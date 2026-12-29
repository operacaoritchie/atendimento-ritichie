# Zerncrm: arquitetura, banco, segurança e instalação

Atualizado em 26/12/2026. Descreve o que está em `main`. Para o que o sistema faz do ponto de vista de quem usa, veja [`funcionalidades.md`](funcionalidades.md).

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

- **As conversas não ficam no banco.** A lista e as mensagens são lidas ao vivo da Zernio pelas rotas `/api/*`, que anexam a chave no servidor. A chave nunca vai ao navegador.
- **O CRM fica no Supabase:** equipe, etapas, leads, notas, histórico, etiquetas, metas, automações, fila de eventos da Meta e o livro-caixa de mensagens (só metadados, sem o texto).
- **O navegador fala direto com o Supabase** para os dados do CRM. Quem protege esses dados são as regras de acesso por linha (RLS) do banco, não o servidor do app.
- **A única tarefa agendada é o relógio dos fluxos**, chamado a cada minuto pelo banco. As sincronizações rodam enquanto alguém está com o CRM aberto. Os pontos que recebem chamadas de fora do navegador são quatro: o webhook da Zernio, o áudio das ligações, o relógio dos fluxos e o servidor MCP (`/api/mcp`).

## Organização do código

| Pasta | O que tem |
|---|---|
| `src/app` | Páginas (`/`, `/pipeline`, `/contatos`, `/resultados`, `/settings`, `/settings/funil`, `/flows`, `/team`, `/login`, `/pending`) e rotas de `/api` |
| `src/components` | Componentes por área: `conversation-list`, `thread`, `composer`, `pipeline`, `contacts`, `results`, `funnel`, `flows`, `mcp`, `team`, `meta`, `usage`, `ui` |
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
| `mcp` | Servidor MCP (leads, resultados, fluxos e modelos, conforme as chaves do painel). Sem cookie de sessão: confere o token OAuth do Supabase Auth. Veja [`mcp.md`](mcp.md) |

As chamadas à Zernio têm tempo limite de 30 s até a resposta começar (120 s em envio de arquivo). Passado o prazo, a rota devolve 504 em JSON (`upstream_timeout`). As três sincronizações têm `maxDuration` de 120 s.

A Zernio aceita um número fixo de chamadas por minuto, dividido entre tudo que usa a conta. Para não gastar à toa:

- **Contas, perfis e modelos** ficam guardados em `src/lib/server/shared-cache.ts`, no cache da Vercel, que todos os servidores dividem (5 minutos para contas e perfis, 2 para modelos). A tela de Integrações lê de novo ao atualizar, e publicar um fluxo sempre confere os modelos na hora.
- **Sincronização de leads:** lê todas as páginas ao abrir o CRM, a cada 10 minutos e no botão de atualizar. Nas outras rodadas (`scope=recent`) para na primeira conversa parada há mais de uma hora. Quem decide é `src/lib/lead-sync-runner.ts`.

## Banco de dados

Tudo está em `supabase/migrations/`, em 41 arquivos, para rodar em ordem.

| Tabela | Para quê |
|---|---|
| `team_members`, `team_invites` | Equipe, aprovação, papel, permissões e canais |
| `pipeline_stages` | Etapas do funil, tipo (andamento, ganho, perda) e evento da Meta por caminho |
| `leads` | Um por conversa (ou por formulário): etapa, responsável, valor, motivo, data marcada, próxima ação, origem, campos de mensagem |
| `lead_notes`, `lead_events` | Notas e histórico de mudanças |
| `tags`, `lead_tags` | Etiquetas |
| `lead_date_types` | Tipos da data marcada |
| `lead_automations` | Regras por origem |
| `lead_conversations` | Segunda conversa de um lead: a mesma pessoa no Direct e no WhatsApp, em um card só. Vê quem vê o lead e o canal dela; ninguém grava direto |
| `flows`, `flow_versions` | O desenho que está sendo editado e cada versão publicada. O que roda é a versão publicada |
| `flow_people`, `flow_sessions` | Quem passou por um fluxo (respostas, etiquetas, pausa do robô) e em que bloco está. Só pelas funções do banco |
| `flow_events`, `flow_inbound` | O que aconteceu em cada bloco e os avisos já tratados (7 dias), para não repetir |
| `flow_template_sends` | Contagem dos modelos que os fluxos mandaram, para os limites (30 dias, sem nome nem texto). Só pelas funções do banco |
| `whatsapp_template_drafts` | Rascunhos de modelo do WhatsApp, até irem para a Meta. Só administrador |
| `crm_goals` | Metas do mês |
| `lead_blocklist` | Telefones de leads excluídos, que não voltam a virar lead (chave: DDD + últimos 8 dígitos). Leem os aprovados; só o administrador grava e apaga |
| `message_ledger`, `usage_settings`, `usage_adjustments` | Consumo de mensagens (só metadados) |
| `meta_settings`, `meta_events` | Configuração e fila dos eventos de conversão |
| `push_subscriptions` | Aparelhos com notificação ligada |
| `mcp_settings` | Chaves do assistente (MCP), em uma linha só: ligado, pode alterar dados, pode enviar e publicar. Leem os aprovados; só o administrador altera |
| `brand_settings` | Título e frase da tela de login, em uma linha só. É a única tabela de leitura pública (a tela de login é vista antes de entrar; são só dois textos curtos). Só o administrador atualiza |

Funções principais: `crm_metrics` (todos os números do Dashboard em um JSON), `crm_goal_progress` (realizado das metas), `usage_month` (consumo), `meta_overview` (saúde da Meta), `team_create_member` e `team_set_password` (só administrador), `automation_apply_existing`, `create_stage` e `reorder_stages`, e as três `push_webhook_*` usadas pelo webhook.

O esquema `private` guarda as funções de apoio das regras de acesso (`is_admin`, `is_approved`, `sees_all_leads`, `sees_channel`, `member_allows`, `lead_origin`, `phone_key`) e o hash do segredo do webhook.

**Gatilhos em `leads` que rodam quando o lead nasce**, nesta ordem (antes de gravar, por ordem alfabética do nome): `leads_00_blocklist` (descarta, sem erro, a linha cujo telefone está em `lead_blocklist`; o `00` no nome garante que rode primeiro), `leads_automation_owner` (define o responsável pela regra de origem) e, depois de gravar, `leads_automation_tags` (aplica as etiquetas). A mesma lógica de chave de telefone existe no banco (`private.phone_key`) e no código (`phoneKey()` em `src/lib/meta-capi.ts`) e precisa ficar igual nos dois.

**Excluir lead** é feito pelo navegador direto no Supabase: a regra `leads_delete` só aceita administrador, e as notas, o histórico, as etiquetas e os eventos da Meta do lead saem em cascata. Antes de apagar, o app grava o telefone na `lead_blocklist` (`useDeleteLeads`, em `src/hooks/useCrm.ts`).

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

- `npm test` roda o vitest (978 testes em 67 arquivos na data deste documento). Quase todos são de regras puras em `src/lib`.
- **Testes de permissão:**
  - `server-access.test.ts`: as guardas (login, aprovação, enviar, canal, só os próprios leads).
  - `middleware.test.ts`: o que fica aberto, o que responde 401 e 403, e a aprovação guardada por 15 s.
  - `api-guards.test.ts`: nas 14 rotas de escrita, a guarda roda antes e a Zernio não é chamada quando ela barra. Um vigia varre `src/app/api` e falha se aparecer rota de escrita sem guarda (as exceções ficam numa lista com o motivo).
  - `webhook-route.test.ts`: assinatura ausente, errada ou corpo alterado respondem 401.
- **CI** (`.github/workflows/ci.yml`): tipos, lint, testes e build a cada push em `main` e em pull requests. Ele avisa no GitHub, mas não bloqueia o deploy da Vercel, que começa no mesmo push. Para bloquear, use proteção de branch com pull requests.
- **O que não tem teste automático:** as regras do banco (RLS, gatilhos) e as telas.

## Instalar do zero

1. **Zernio:** conecte o WhatsApp (e o Instagram) e gere uma chave com Mensagens, Contatos e Contas; inclua **Ads** se for usar as conversões da Meta.
2. **Supabase:** rode os arquivos de `supabase/migrations/` em ordem. Depois ajuste o que vem com valores de exemplo:
   - Em `meta_settings`, troque `profile_id`, `account_id`, `destination_id` e `whatsapp_dataset_id` pelos ids da sua conta na Zernio e dos seus conjuntos de dados da Meta. As migrations `meta_conversions` e `whatsapp_ctwa` gravam os ids do projeto original como padrão.
   - Uma alteração de segurança foi aplicada direto no projeto original e não tem arquivo: tirar de `authenticated` a permissão de executar as três funções `push_webhook_*` (`revoke execute on function ... from authenticated`). Aplique também.
3. **Variáveis de ambiente:** veja a tabela do [`README.md`](../README.md).
4. **Primeira conta:** crie o usuário pelo painel do Supabase (Authentication) ou pelo cadastro da API e entre no app. A primeira conta vira administradora; as seguintes são criadas por ela em **Equipe**. Depois, desligue o cadastro aberto no Supabase.
5. **Push (opcional):**
   - Gere o par VAPID com `npx web-push generate-vapid-keys` e preencha as três variáveis `VAPID_*`.
   - Escolha um valor para `PUSH_WEBHOOK_TOKEN` e grave o hash SHA-256 dele (em hexadecimal) na única linha de `private.push_webhook_secret`.
   - Registre na Zernio um webhook para o evento de mensagem recebida, apontando para `https://SEU-DOMINIO/api/webhooks/zernio`, e coloque o segredo dele em `ZERNIO_WEBHOOK_SECRET`.
6. **Fluxos (opcional):** usa o passo 5. No webhook da Zernio, marque também o evento de comentário recebido. Para os blocos com espera, guarde um segredo aleatório no Vault do Supabase com o nome `flows_tick_secret` e agende (`pg_cron` + `pg_net`) um `POST` por minuto para `/api/webhooks/flows-tick`, com o cabeçalho `Authorization: Bearer <segredo>` lido do Vault.
7. **Deploy:** qualquer hospedagem de Next.js serve. Na Vercel, cada push em `main` vira deploy. Depois de trocar uma variável, faça um deploy novo a partir do Git.

## Limites gerais

- A API v1 da Zernio, usada aqui, tem fim de suporte anunciado para 07/03/2027. A migração para a v2 não foi feita.
- Envio de eventos à Meta, leitura de consumo e card só de formulário dependem de alguém com o CRM aberto. Os eventos da Meta valem por 7 dias, então abrir o CRM uma vez por dia basta.
- `useLeads` carrega todos os leads de uma vez; serve bem até alguns milhares.
- O WhatsApp oficial não entrega a foto dos contatos, por isso aparecem as iniciais.
