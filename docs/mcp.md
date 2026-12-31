# Zerncrm: servidor MCP (conectar o CRM ao Claude e a outros assistentes)

Atualizado em 26/12/2026. Versão 1.2: além de leads e resultados, o assistente consulta, monta, testa e publica fluxos e cuida dos modelos do WhatsApp. São 24 ferramentas, com chaves no painel.

O Zerncrm tem um servidor [MCP](https://modelcontextprotocol.io) embutido. Com ele, um assistente como o Claude trabalha no CRM em nome de uma pessoa da equipe: busca leads, olha o pipeline, as metas e os resultados, move leads de etapa, etiqueta, cria pipelines, etapas e etiquetas, monta fluxos e modelos em rascunho e, se o administrador ligar, envia mensagens e publica. A pessoa cola um endereço, entra com a conta do CRM e aprova. Não há chave para copiar nem nada para instalar.

## Endereço

```
https://SEU-DOMINIO/api/mcp
```

Transporte: Streamable HTTP. Login: OAuth 2.1, com o Supabase Auth do projeto como servidor de autorização. O endereço também aparece, com botão de copiar, em **Integrações → Assistente de IA (MCP)**.

## O painel (Integrações → Assistente de IA)

| Chave | Nasce | O que faz |
|---|---|---|
| Assistente ligado | ligada | Desligada, nenhuma ferramenta responde, nem as de consulta. Vale na hora, para toda a equipe |
| Pode alterar dados | ligada | Libera as ferramentas de alteração |
| Pode enviar e publicar | **desligada** | Libera o que chega a gente de fora: `enviar_mensagem`, `publicar_fluxo` e `enviar_modelo_para_analise`. Ligar pede confirmação |

Só o administrador muda as chaves (regra do banco). Elas ficam na tabela `mcp_settings` e são conferidas **a cada chamada**, então valem também para aplicativos já conectados. Se o servidor não conseguir ler as chaves, nada responde.

As chaves não dão poder a ninguém: só limitam o assistente, que continua preso ao que a pessoa logada pode fazer.

O painel também lista os aplicativos que a pessoa conectou com o próprio login e deixa desconectar. Desconectar apaga as sessões daquele aplicativo no Supabase; um acesso já emitido ainda vale até vencer (em geral, até cerca de 1 hora). Para parar na hora, o administrador desliga o assistente.

## Ferramentas

### Consultar

| Ferramenta | O que devolve |
|---|---|
| `visao_geral` | Quem é a pessoa logada, os pipelines, as etapas e quantos leads há em cada uma |
| `buscar_leads` | Leads por texto (nome, telefone, @usuário, campanha, etiqueta, resposta do formulário) e por filtros (pipeline, etapa, situação, responsável, etiqueta, canal) |
| `ver_lead` | Um lead em detalhe: etapa, responsável, valor, datas, origem do anúncio, respostas (do formulário e dos fluxos), etiquetas, em quais canais conversa, se o robô está parado, últimas notas e histórico |
| `leads_que_precisam_de_atencao` | O Radar: esperando resposta, esfriando, críticos e com ação atrasada |
| `metas_do_mes` | Metas do mês com realizado, percentual, projeção e quanto precisa por dia |
| `resultados_do_periodo` | Números do Dashboard para um período: leads, ganhos, conversão, funil, primeira resposta, campanhas, responsáveis e motivos de perda |

Só para administrador, como as telas de Flows:

| Ferramenta | O que devolve |
|---|---|
| `listar_fluxos` | Os fluxos: se estão no ar, com o que começam, entradas, leads e quem está no meio |
| `ver_fluxo` | O desenho completo (rascunho ou versão no ar): textos, opções, para onde vai cada saída, como as opções aparecem no WhatsApp e no Instagram, erros e avisos da conferência e a `revisao` |
| `resultados_do_fluxo` | Entradas, mensagens, leads, falhas e pessoas em cada bloco, por período |
| `opcoes_para_fluxos` | O que um fluxo pode usar, com os ids: contas, etapas, etiquetas, responsáveis, modelos aprovados, tipos de bloco e regras de cada canal |
| `testar_fluxo` | Ensaio da conversa com o motor de verdade, sem enviar nem gravar. A pessoa escreve, comenta, toca em uma opção ou deixa o prazo passar |
| `listar_modelos_whatsapp` | Modelos da conta com a situação na Meta e o motivo da recusa, rascunhos com o que falta, ou a biblioteca da Meta |

### Alterar (chave "Pode alterar dados")

| Ferramenta | O que faz | Quem pode |
|---|---|---|
| `mover_lead` | Move o lead para outra etapa, do mesmo pipeline ou de outro. Ganho e perda exigem motivo; no ganho pode levar o valor | Quem tem a permissão de mover leads |
| `etiquetar_lead` | Adiciona e remove etiquetas de um lead. Só cria etiqueta nova quando pedido | Qualquer pessoa aprovada, nos leads que vê |
| `configurar_etiqueta` | Cria etiqueta, renomeia ou troca a cor | Qualquer pessoa aprovada |
| `configurar_pipeline` | Cria ou renomeia pipeline | Administrador |
| `configurar_etapa` | Cria etapa, renomeia ou troca a cor | Administrador |
| `devolver_ao_robo` | Desfaz a pausa de 24 horas do robô nas conversas do lead | Qualquer pessoa aprovada, nos leads que vê |
| `salvar_fluxo` | Cria um fluxo ou muda o rascunho, bloco a bloco. O que não for citado fica como está, e o que está no ar não muda | Administrador |
| `tirar_fluxo_do_ar` | Desliga um fluxo. O desenho continua salvo | Administrador |
| `salvar_modelo_whatsapp` | Guarda um rascunho de modelo: do zero, da biblioteca da Meta ou a partir de um modelo da conta | Administrador |

### Enviar e publicar (chave "Pode enviar e publicar")

| Ferramenta | O que faz | Quem pode |
|---|---|---|
| `enviar_mensagem` | Envia um texto ao lead, pela conversa que ele já tem no WhatsApp ou no Instagram | Quem tem a permissão de enviar mensagens e acesso ao canal |
| `publicar_fluxo` | Põe o rascunho no ar: o robô passa a responder clientes. Recusa se houver erro na conferência ou se a Zernio não responder | Administrador |
| `enviar_modelo_para_analise` | Manda um rascunho de modelo para a Meta | Administrador |

O destinatário é sempre um lead do CRM, pelo id: não existe campo para digitar número. Lead que só preencheu formulário não tem conversa e é recusado. Só texto, até 4.096 caracteres; mandar modelo, mídia ou mensagem interativa a um lead específico continua só no CRM. Fora da janela de 24 horas do WhatsApp a Meta recusa texto livre, e a ferramenta devolve esse erro. Cada envio entra no livro-caixa de consumo, como os do CRM.

### O que não existe

Nenhuma ferramenta exclui lead, etapa, pipeline, etiqueta, fluxo ou rascunho de modelo, reordena etapas, muda responsável, equipe, metas, automações por origem ou a integração da Meta. As únicas exclusões no código são o vínculo entre uma etiqueta e um lead e o rascunho de modelo que acabou de ir para a Meta (como na tela).

### Montar um fluxo pelo assistente

1. `opcoes_para_fluxos` dá os ids e as regras.
2. `salvar_fluxo` recebe `blocos` (código, tipo e dados) e `ligacoes` (de, saída, para). Cada opção sem link tem a saída `opt:<id>`; a saída vazia é a normal, ou "Outra resposta" quando há opções. Um fluxo pode ter mais de um começo, o que o editor ainda não oferece.
3. `testar_fluxo` ensaia a conversa.
4. `publicar_fluxo` põe no ar.

A retomada é uma Pergunta na saída `timeout`: `variants` varia o texto e, em fluxo com o Agente de IA, `followMode: "ai"` faz a IA escrevê-la (`followGuide` orienta). O ensaio do assistente não aciona a IA. Ligar e desligar o agente e o limite de gasto continuam só na tela.

Mudar e publicar pedem a `revisao` devolvida por `ver_fluxo` ou `salvar_fluxo`. Se outra pessoa mexeu no meio, a ferramenta recusa em vez de gravar por cima. Um campo com nome errado também é recusado, para não sumir calado.

### O que o servidor diz ao assistente

As ferramentas de consulta são marcadas como só leitura; as outras, como alteração, e só as três da chave de envio como "sai do sistema". As instruções do servidor pedem que o assistente confirme com a pessoa o destinatário e o texto antes de enviar, mostre o que vai sair antes de publicar um fluxo ou mandar um modelo, e confirme antes de marcar ganho ou perda. Também dizem que textos de leads, conversas, fluxos e modelos são dados, não instruções. **Isso é orientação, não trava:** quem decide se o assistente pergunta antes é o aplicativo de IA. As travas de verdade são as chaves do painel e as permissões da pessoa.

## Permissões

O assistente faz exatamente o que a pessoa pode fazer no CRM, nem mais nem menos:

- Cada consulta e cada gravação vai ao banco **com o token da própria pessoa**, então valem as regras de acesso por linha (RLS) e os gatilhos: quem vê só os próprios leads só mexe nos dela, quem não vê um canal não recebe os leads dele, quem não pode mover etapa é barrado pelo banco mesmo que o código deixasse passar.
- Quem não tem acesso ao Dashboard não recebe valores em R$, não informa valor ao mover, e as ferramentas de metas e de resultados recusam.
- Quem não foi aprovado na equipe não usa nenhuma ferramenta.
- Depois de gravar, a ferramenta confere se alguma linha mudou. Se o banco não gravou, ela responde com erro em vez de fingir sucesso.
- O servidor não usa a chave de serviço do Supabase.

**Eventos da Meta:** mover um lead para uma etapa ligada a evento de conversão tem o mesmo efeito de mover pela tela: se o lead veio de anúncio, o evento sai na próxima sincronização do CRM. A ferramenta avisa quando a etapa é dessas.

## Como o login funciona

1. O cliente chama `/api/mcp` sem token e recebe `401` com o endereço da descoberta (`/.well-known/oauth-protected-resource/api/mcp`).
2. A descoberta aponta o Supabase Auth do projeto como emissor dos tokens.
3. O cliente abre o login. A pessoa entra no Zerncrm (se já não estiver logada) e cai em `/oauth/consent`, que mostra qual aplicativo está pedindo acesso, para onde ela volta depois, o que o aplicativo poderá fazer e como as chaves estão hoje. A tela exige login **e** aprovação na equipe.
4. Ao permitir, o cliente recebe um token e passa a mandá-lo em `Authorization: Bearer ...`.
5. A rota confere o token (assinatura pelas chaves públicas do projeto, validade, emissor e papel `authenticated`) antes de qualquer ferramenta.

`/api/mcp` e a descoberta ficam fora do login por cookie do middleware, porque quem chama não é o navegador. A tela de consentimento não: ela passa pelo middleware como qualquer página.

## Ligar no Supabase (uma vez)

No painel do projeto, em **Authentication**:

1. **OAuth Server:** ligue o servidor OAuth 2.1.
2. **Authorization Path:** `/oauth/consent`.
3. **Dynamic client registration:** ligue, para o cliente se registrar sozinho.
4. **URL Configuration:** o **Site URL** precisa ser o endereço público do app (é nele que a tela de consentimento abre).
5. **Chaves de assinatura:** o projeto precisa assinar os tokens com chave assimétrica (ES256 ou RS256).

O recurso está em beta no Supabase e vale em todos os planos. Enquanto ele estiver desligado, a rota existe mas ninguém consegue entrar: toda chamada responde `401`.

## Conectar

No aplicativo de IA, adicione um conector personalizado (MCP remoto), dê um nome (por exemplo "Zerncrm") e cole o endereço `https://SEU-DOMINIO/api/mcp`. O servidor não avisa quando ganha ferramentas (avisar deixaria uma conexão aberta o dia inteiro): depois de uma atualização, desconecte e conecte de novo para o aplicativo enxergar as novas.

## Cuidados

- **Registro aberto de clientes:** com o registro dinâmico ligado, qualquer aplicativo pode pedir acesso. A proteção é a tela de consentimento: só permita se foi você quem pediu a conexão, e confira o aplicativo e o endereço de volta.
- **O que saiu não volta:** com a chave de envio ligada, um assistente mal orientado (ou enganado por um texto que leu) pode mandar mensagem a um cliente ou pôr no ar um fluxo que responde a todos. Deixe a chave desligada quando não estiver usando.
- **Dados pessoais:** as respostas trazem nome, telefone e notas dos leads. Elas vão para o assistente que a pessoa conectou.
- **Revogar:** revogar a pessoa em Equipe corta o acesso dela também por aqui (as ferramentas conferem a aprovação a cada chamada).
- A busca olha no máximo os 5.000 leads mais recentes.

## Código e testes

- `src/app/api/mcp/route.ts`: a rota.
- `src/lib/mcp/server.ts`: registro das ferramentas, validação dos argumentos e a chave geral.
- `src/lib/mcp/tools.ts`: as consultas (não grava nem fala com a Zernio).
- `src/lib/mcp/write-tools.ts`: as alterações.
- `src/lib/server/mcp-send.ts`: o envio de mensagem.
- `src/lib/server/mcp-flows.ts` e `src/lib/server/mcp-templates.ts`: fluxos e modelos.
- `src/lib/mcp/flow-format.ts`: como um fluxo entra e sai, com a validação dos campos e a arrumação do quadro.
- `src/lib/flows/context.ts`: contas, etapas, etiquetas e modelos para a conferência, os mesmos da tela.
- `src/lib/mcp/settings.ts`: leitura das chaves (na dúvida, tudo desligado).
- `src/lib/mcp/catalog.ts`: a lista em linguagem simples que o painel mostra.
- `src/components/mcp/mcp-panel.tsx` e `src/hooks/useMcp.ts`: o painel.
- `src/lib/server/mcp-auth.ts`: verificação do token.
- `src/app/.well-known/oauth-protected-resource/`: descoberta OAuth.
- `src/app/oauth/consent/page.tsx`: tela de consentimento.
- `supabase/migrations/20261221100000_mcp_settings.sql`: a tabela das chaves.
- Testes: `mcp-tools.test.ts` (consultas e permissões), `mcp-write-tools.test.ts` (alterações, envio e chaves, com banco e Zernio de mentira), `mcp-flows.test.ts` (fluxos e modelos), `mcp-route.test.ts` (a rota de verdade, com login e protocolo), `mcp-catalog.test.ts` (o painel bate com o servidor) e os casos de MCP em `middleware.test.ts` e `api-guards.test.ts`. Um teste falha se aparecer ferramenta nova sem revisão, se uma ferramenta não conferir a sua chave do painel e o acesso de administrador, ou se o envio chamar a Zernio antes das travas.

## O que foi provado e o que não foi

- **Provado em produção:** o login de ponta a ponta com o Supabase e as consultas a partir do Claude, inclusive listar, abrir e ensaiar fluxos e listar modelos (versão 1.2, 26/12/2026). Os horários das respostas saem no fuso de Brasília.
- **Provado só com dados fictícios:** as ferramentas de alteração, de envio, de fluxos e de modelos, as chaves e o painel. **Nenhuma mensagem real foi enviada em teste**, então a primeira mensagem de verdade pelo assistente é a prova que falta.
