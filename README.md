# Zerncrm

CRM leve para vendas por conversa, construído sobre a [API da Zernio](https://zernio.com) e a API oficial do WhatsApp. Junta, num lugar só, as conversas de WhatsApp e do Direct do Instagram, um pipeline em kanban, a lista de contatos, um dashboard com metas e o retorno de conversões para a Meta.

Fork do [Unified Inbox](https://github.com/zernio-dev/unified-inbox) (MIT). O original é uma caixa de entrada sem banco e sem login; este projeto acrescentou login, equipe com permissões, banco (Supabase) e tudo o que está na lista abaixo.

> Interface em português (pt-BR). Documentação completa em [`docs/`](docs/).

## O que o sistema faz

- **Conversas** (`/`): WhatsApp e Instagram (Direct) no estilo do WhatsApp, com templates, mensagens interativas, áudio, anexos, reações, busca e painel do lead ao lado.
- **Pipeline** (`/pipeline`): kanban com etapas configuráveis, valor do negócio, motivo de ganho e perda, próxima ação, data marcada (call, reunião, evento), etiquetas, filtros e o **Radar** (lead esperando resposta ou esfriando).
- **Flows** (`/flows`): respostas automáticas montadas com blocos, no Instagram e no WhatsApp, com botões e listas de tocar, respostas no card do lead, teste, publicação e números por bloco. A aba **Modelos** cria e acompanha os modelos do WhatsApp, inclusive os da biblioteca da Meta.
- **Agente de IA** (`/flows/agente`): bloco dos fluxos que conversa no WhatsApp e, se liberado, no Instagram, usando só a base aprovada, com limite de gasto e passagem para a equipe. Veja [`docs/agente-de-ia.md`](docs/agente-de-ia.md).
- **Contatos** (`/contatos`): todos os leads em tabela, com busca, filtros, ordenação e ações em lote (etiqueta e responsável; o administrador também exclui).
- **Dashboard** (`/resultados`): leads, conversão por etapa, tempo de primeira resposta, engajamento, perdas, campanhas, responsáveis, consumo de mensagens e **metas do mês** com nome, etapa e responsável livres.
- **Funil e automações** (`/settings/funil`): etapas, etiquetas, tipos de data e **automações por origem** (todo lead que chega por um canal ganha etiqueta e responsável).
- **Equipe** (`/team`): o administrador cria o acesso de cada pessoa e define permissões (enviar, mover etapa, ver dashboard, ver só os próprios leads) e canais (WhatsApp, Instagram).
- **Integrações** (`/settings`): contas acompanhadas, **conversões para a Meta** (por formulário e por clique de anúncio no WhatsApp), formulários da Meta que viram card e **notificações push** (app instalável no celular).

- **Servidor MCP** (`/api/mcp`): conecta o CRM ao Claude e a outros assistentes, com login pela conta do CRM. O assistente consulta, move leads, etiqueta, organiza o funil, monta e testa fluxos, prepara modelos e, se o administrador ligar, envia mensagens e publica. Tudo se liga e desliga em Integrações. Veja [`docs/mcp.md`](docs/mcp.md).

Detalhes de cada parte: [`docs/funcionalidades.md`](docs/funcionalidades.md).

## Tecnologia

Next.js 15 (App Router), React 19, Tailwind CSS 4, shadcn/ui, TanStack Query, Supabase (login, Postgres com regras de acesso por linha e tempo real), Vercel e vitest.

Como as peças se encaixam, banco, permissões, segurança e limites: [`docs/arquitetura.md`](docs/arquitetura.md).

## Como rodar

**Vai subir em outra conta (GitHub, Supabase, Vercel)?** Siga [`docs/instalar-do-zero.md`](docs/instalar-do-zero.md), com conferência a cada passo. Agentes de IA começam por [`AGENTS.md`](AGENTS.md).

Para rodar no computador:

1. **Zernio:** crie uma conta em [zernio.com](https://zernio.com), conecte o WhatsApp (e o Instagram, se quiser) e gere uma chave de API. Para as conversões da Meta, a chave precisa do grupo **Ads**.
2. **Supabase:** crie um projeto e rode, em ordem, todos os arquivos de [`supabase/migrations/`](supabase/migrations/) (SQL Editor ou `supabase db push`). Depois, preencha e rode [`supabase/setup/pos-instalacao.sql`](supabase/setup/pos-instalacao.sql), que também apaga os ids da instalação original gravados por duas migrations.
3. **Variáveis:** copie `.env.example` para `.env.local` e preencha.

```bash
cp .env.example .env.local
npm install
npm run dev        # http://localhost:4100
```

4. **Primeiro acesso:** a primeira conta criada vira administradora. As demais são criadas por ela em **Equipe**.

### Variáveis de ambiente

| Variável | Para quê | Obrigatória |
|---|---|---|
| `ZERNIO_API_KEY` | Chave da Zernio. Fica só no servidor | Sim |
| `ANTHROPIC_API_KEY` | Chave da Anthropic, para o bloco Agente de IA dos fluxos. Fica só no servidor | Não |
| `NEXT_PUBLIC_SUPABASE_URL` | Endereço do projeto Supabase | Sim |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Chave pública do Supabase (pode ir ao navegador) | Sim |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Notificações push | Só para push |
| `ZERNIO_WEBHOOK_SECRET` | Confere a assinatura do webhook da Zernio | Para push, leads no servidor e fluxos |
| `PUSH_WEBHOOK_TOKEN` | Segredo que o servidor apresenta ao banco (notificações, criação de leads quando a mensagem chega e fluxos) | Para push, leads no servidor e fluxos |
| `ZERNIO_API_URL` | Outro endereço da API (padrão `https://zernio.com/api`) | Não |

Nunca coloque valores reais dessas variáveis no repositório.

## Comandos

```bash
npm run dev         # desenvolvimento, porta 4100
npm run build       # build de produção
npm run typecheck   # tipos (tsc)
npm run lint        # eslint
npm test            # testes (vitest)
```

O CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) roda tipos, lint, testes e build a cada push em `main` e em pull requests.

## Segurança, em resumo

- Todas as páginas e rotas de `/api` exigem login e aprovação. As exceções conferem um segredo próprio: o webhook da Zernio (assinatura HMAC-SHA256 do corpo), o áudio das ligações e o relógio dos fluxos (token próprio) e o servidor MCP (token OAuth).
- As permissões valem na tela, nas rotas e no banco (RLS). A chave da Zernio nunca vai ao navegador.
- Os testes de permissão falham no CI se uma rota de escrita nova aparecer sem proteção.

Mais em [`docs/arquitetura.md`](docs/arquitetura.md).

## Licença

[MIT](LICENSE). Baseado no [Unified Inbox](https://github.com/zernio-dev/unified-inbox), da Zernio.
