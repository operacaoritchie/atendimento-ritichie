# Instalar o Zerncrm do zero, em qualquer conta

Guia para subir **GitHub + Supabase + Vercel + Zernio** em contas novas. Serve para uma pessoa ou para uma IA com acesso ao terminal. Leva o sistema vazio, pronto para usar.

> Conferido em 30/12/2026: as 47 migrations rodaram em ordem num Postgres 16 vazio, com as partes próprias do Supabase simuladas, e resultaram em 33 tabelas. Os comandos de `supabase/setup/` também passaram, com `pg_cron` e `pg_net` simulados. O caminho completo em contas novas de verdade ainda não foi percorrido.

## Regras para quem instala (pessoa ou IA)

- **Confirme antes de criar algo que custe dinheiro** (plano pago, domínio, número de WhatsApp).
- **Peça à pessoa** para criar as contas, fazer login e digitar senhas. A IA não cria conta nem digita senha.
- **Nunca** grave segredo no repositório, em issue, em commit ou na conversa. Segredo mora na Vercel e no cofre do Supabase.
- Siga a ordem e só passe adiante quando a conferência do passo der certo.
- Instalação nova usa projeto **novo** e vazio. Nunca rode estes comandos em um banco que já está em uso.
- Os dados da instalação antiga (leads, conversas, usuários) **não vêm junto**: este guia sobe o sistema vazio. Para levar dados, veja "Mudar uma instalação existente de conta".

## O que você vai precisar

| Conta | Para quê | Observação |
|---|---|---|
| GitHub | Guardar o código | |
| Supabase | Banco, login e tempo real | O plano grátis funciona para começar, mas não tem cópia de segurança e o servidor é o menor |
| Vercel | Hospedar o app | O plano Hobby não permite uso comercial. Para uma empresa, use o Pro |
| Zernio | WhatsApp, Instagram e Meta | Precisa de uma chave de API com Mensagens, Contatos e Contas (e **Ads**, para conversões) |

No computador: Node 22, Git, `openssl` e, se for usar terminal, as CLIs `supabase` e `vercel` (`npx supabase`, `npx vercel`).

## Passo 1. Código

Faça um fork ou crie um repositório na conta nova e envie o código. Confira que ele está íntegro:

```bash
npm ci
npm run typecheck && npm run lint && npm test
```

**Conferência:** nenhum erro.

## Passo 2. Supabase

1. Crie um projeto novo, de preferência em **São Paulo (`sa-east-1`)**. **A região não pode ser trocada depois.**
2. Rode as migrations, todas, em ordem:

```bash
npx supabase login
npx supabase link --project-ref REF_DO_PROJETO
npx supabase db push
```

Sem terminal: abra o SQL Editor e rode cada arquivo de `supabase/migrations/`, um por vez, na ordem do nome. Com o conector do Supabase, uma IA pode usar `apply_migration` com cada arquivo.

**Conferência:** `select count(*) from pg_tables where schemaname = 'public';` devolve 35.

## Passo 3. Segredos

Gere os valores no seu computador e guarde num gerenciador de senhas:

```bash
openssl rand -hex 32                    # PUSH_WEBHOOK_TOKEN
openssl rand -hex 32                    # ZERNIO_WEBHOOK_SECRET
npx web-push generate-vapid-keys        # VAPID_PUBLIC_KEY e VAPID_PRIVATE_KEY
```

O `PUSH_WEBHOOK_TOKEN` não serve só para notificação: sem ele, o lead não é criado quando a mensagem chega e os fluxos não rodam.

## Passo 4. Vercel

1. Importe o repositório. O framework (Next.js) é detectado sozinho.
2. Cadastre as variáveis em **Production**:

| Variável | De onde vem | Obrigatória |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase, configurações de API | Sim |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase, chave **publishable**. Nunca a `secret` | Sim |
| `ZERNIO_API_KEY` | Painel da Zernio | Sim |
| `PUSH_WEBHOOK_TOKEN` | Passo 3 | Sim, para leads na hora, fluxos e push |
| `ZERNIO_WEBHOOK_SECRET` | Passo 3 | Sim, para leads na hora, fluxos e push |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Passo 3. O subject é `mailto:seu@email` | Só para push |

3. Publique.
- **Região:** o servidor precisa ficar **ao lado do banco**. Cada tela faz várias idas ao banco, e a distância é cobrada em cada uma. Recomendado no Brasil: Supabase em `sa-east-1` e Vercel em `gru1`.
  A região da Vercel está em `vercel.json` (`gru1`). Se o banco ficar em outro lugar, troque.
- **Proteção:** em *Deployment Protection*, use *Standard Protection*. A opção *All Deployments* bloqueia o domínio de produção e o webhook da Zernio passa a receber 401.
- **Trocou variável?** Faça um deploy novo a partir do Git. O *redeploy* de um deploy antigo pode manter o valor antigo.

**Conferência:** `curl -s -o /dev/null -w "%{http_code}" https://ENDERECO_DO_APP/login` devolve 200.

## Passo 5. Endereço do app no Supabase

Em **Authentication → URL Configuration**, ponha o endereço do app em **Site URL**.

## Passo 6. Primeira conta

1. No Supabase, em **Authentication → Users**, crie o usuário da pessoa dona, já confirmado. **A primeira conta vira administradora.**
2. Entre no app com ela. As outras pessoas são criadas dentro do app, em **Equipe**.
3. Em **Authentication**, desligue o cadastro aberto de novos usuários.

## Passo 7. Pós-instalação do banco

Abra `supabase/setup/pos-instalacao.sql`, troque os dois valores entre `<< >>` e rode no SQL Editor. Ele grava o hash do token, apaga os ids da instalação original, cria o segredo do relógio e agenda as tarefas.

O hash sai de `printf %s "$PUSH_WEBHOOK_TOKEN" | sha256sum`. Use `printf`: com `echo`, uma quebra de linha entra na conta e o hash sai errado.

**Conferência:** rode `supabase/setup/conferir.sql`. Todas as linhas com `ok = true`.

## Passo 8. Zernio

1. Conecte o WhatsApp e, se quiser, o Instagram.
2. Crie um webhook:
   - endereço: `https://ENDERECO_DO_APP/api/webhooks/zernio`
   - eventos: `message.received` e `comment.received`
   - segredo: o mesmo `ZERNIO_WEBHOOK_SECRET` da Vercel
3. No app, em **Integrações**, selecione as contas.

**Conferência:**

```bash
curl -s -o /dev/null -w "%{http_code}" -X POST https://ENDERECO_DO_APP/api/webhooks/zernio -d '{}'
```

| Resposta | Significa |
|---|---|
| 401 em JSON, "Assinatura inválida" | Certo: o app recebeu e recusou uma chamada sem assinatura |
| 503 | Falta `ZERNIO_WEBHOOK_SECRET` ou `PUSH_WEBHOOK_TOKEN` |
| 401 em HTML | A proteção da Vercel está bloqueando (passo 4) |

Depois, mande uma mensagem de um celular seu para o número: o card precisa aparecer no Pipeline em segundos.

## Passo 9. Opcionais

- **Conversões da Meta:** preencha `profile_id`, `account_id`, `destination_id` e `whatsapp_dataset_id` da tabela `meta_settings` com os ids da sua conta e só então ligue em Integrações.
- **Assistente de IA (MCP):** siga "Ligar no Supabase" em [`mcp.md`](mcp.md).
- **Agente de IA:** crie a variável `ANTHROPIC_API_KEY` na Vercel, publique de novo e ligue em **Flows > Agente de IA**. Ouvir áudio também precisa de crédito de IA na Vercel. Veja [`agente-de-ia.md`](agente-de-ia.md).
- **Notificações no celular:** instale o app na tela inicial e ligue em Integrações.

## Quando algo falha

| Sintoma | Causa provável |
|---|---|
| Tela "Supabase não configurado" | Faltam as variáveis `NEXT_PUBLIC_*` ou o deploy é anterior a elas |
| Entrou e caiu em `/pending` | A conta não foi a primeira. Aprove em Equipe com a administradora |
| Mensagem chega, card não aparece | Webhook ou hash do token. Repita as conferências dos passos 7 e 8 |
| Fluxo para no bloco de espera | Relógio: veja `select status, return_message from cron.job_run_details order by start_time desc limit 5;` |
| Tudo funciona, mas é lento | Servidor longe do banco (passo 4) |
| Erro 429 | Limite por minuto da Zernio, dividido entre tudo que usa a mesma conta |

## Mudar uma instalação existente de conta

- **Supabase para outra organização, na mesma região:** use *Transfer project* nas configurações do projeto. Dados, usuários e chaves continuam iguais. A pessoa precisa ser dona da organização de origem e membro da de destino.
- **Supabase para outra região:** a região não muda depois de criada. É preciso criar outro projeto e copiar os dados, seguindo o guia "Migrating within Supabase" da documentação oficial. Segredos do cofre e tarefas agendadas devem ser refeitos com `supabase/setup/pos-instalacao.sql`.
- **Vercel:** crie o projeto na conta nova por este guia e só mova o domínio depois de tudo conferido.
- **Zernio:** com o sistema antigo e o novo ligados na mesma conta, os dois recebem as mensagens e os robôs dos dois podem responder. Desligue o webhook antigo antes de ligar o novo.
