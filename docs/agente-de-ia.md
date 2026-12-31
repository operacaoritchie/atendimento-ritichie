# Agente de IA: arquitetura, telas e regras

Atualizado em 31/12/2026. Descreve o que está em `main`. O uso no dia a dia está em [`funcionalidades.md`](funcionalidades.md#flows-flows-só-administrador); o resto do sistema, em [`arquitetura.md`](arquitetura.md).

O Agente de IA é **um bloco dos Flows**, não um sistema à parte. Ele conduz a conversa no lugar de vários blocos (tira dúvidas, explica valores, combina dia e horário, oferece a reserva) e devolve a conversa para o fluxo por uma das saídas. Card, etiqueta, aviso para a equipe e lembrete continuam sendo dos blocos que já existiam.

## O caminho de uma mensagem

```
WhatsApp -> Zernio -> /api/webhooks/zernio (assinatura conferida)
   |
   v
flow_begin prende a pessoa (até 90 s) e diz em que bloco ela está
   |
   v
1. ESCUTA        junta as mensagens seguidas; "PARAR" sai na hora
2. LEITURA       baixa foto e PDF; áudio vira texto
3. ANTES DA IA   urgência, pedido de pessoa e máximo de respostas
4. IA            responde só com a base aprovada, em formato fixo
5. DEPOIS DA IA  valor, data, porcentagem ou link fora da base não sai
6. ENVIO         mensagens curtas, com "digitando" entre elas
   |
   v
flow_commit grava o resultado e solta a pessoa
```

Se qualquer passo falhar, a conversa segue pela saída **Precisa da equipe**. O agente nunca inventa uma resposta para cobrir uma falha.

## Quem ele atende

- Só no **WhatsApp**, e só quem escreve a **palavra-chave exata** do fluxo. A conferência não deixa publicar um fluxo com agente que comece de outro jeito, nem outro fluxo que leve até ele.
- Só com o agente **ligado** e o mês **dentro do limite** (`agent_may_reply`). Fora disso, os fluxos com agente somem da lista (`openFlows`) e os outros atendem como sempre. Se o banco não responder, vale como desligado.
- O agente e os outros fluxos **não respondem a mesma conversa**: cada pessoa está em um fluxo por vez.
- Escrever a palavra de novo recomeça a conversa, mesmo com a equipe já chamada.

A palavra em uso e a base com preços e datas ficam no fluxo, dentro do CRM. Não vão para o código nem para este documento.

## O que ele responde e o que não responde

| Situação | O que acontece | Quem garante |
|---|---|---|
| Pergunta cuja resposta está na base | Responde | IA |
| Assunto fora da base | Vai para a equipe | IA |
| "Está caro", "vou pensar", medo | Acolhe, sem pressionar | IA |
| Pergunta se é robô | Diz que é atendimento automático com IA | IA |
| Escolheu dia e horário e pediu a reserva | Saída **Quer reservar**. Sem dia ou horário anotado, vai para a equipe | IA e sistema |
| Não pode nas datas | Saída **Só na próxima edição** | IA |
| Sinal claro de urgência (falta de ar, febre, pus, visão...) | Saída **Urgência**, sem passar pela IA | Sistema |
| Sinal duvidoso (roxo, inchaço, dor) | Pergunta se foi depois de um procedimento; se foi, **Urgência** | IA |
| Pede para falar com uma pessoa | Saída **Precisa da equipe**, sem passar pela IA | Sistema |
| Gravidez, amamentação, remédio, doença, alergia, reclamação | Vai para a equipe | IA |
| Diagnóstico, quantidade ou garantia de resultado | Vai para a equipe | IA |
| Exame, receita, laudo, documento, comprovante, foto íntima ou de menor | Vai para a equipe | IA |
| Valor, porcentagem, data ou link que não está na base | A resposta não sai; vai para a equipe | Sistema |
| Reserva dada como confirmada ou paga | A resposta não sai; vai para a equipe | Sistema |
| Emoji diferente da águia 🦅 | A mensagem sai sem ele | Sistema |
| "PARAR", escrito ou falado | Sai de todos os fluxos | Sistema |

**Sistema** é regra em código, que vale mesmo se a IA errar. **IA** é orientação no texto fixo: costuma ser seguida, mas não é trava. O caso mais sensível é "não diagnosticar e não prometer resultado", que depende da orientação. Por isso vale acompanhar as conversas.

O agente **não tem como** apagar card, marcar ganho ou perdido, nem confirmar pagamento ou reserva: não existe ação para isso. O que ele faz fora da conversa é anotar área, dia e horário no card e mudar a etapa quando a pessoa escolhe o dia, cada um só se estiver marcado no bloco.

## Código

| Arquivo | O que faz |
|---|---|
| `src/lib/agent/types.ts` | Saídas, anotações, permissões e limites. Sem tela, sem servidor |
| `src/lib/agent/prompt.ts` | O texto fixo que orienta a IA e o que muda a cada resposta |
| `src/lib/agent/rules.ts` | O que não depende da IA: urgência, pedido de pessoa, conferência da resposta, emoji, formato |
| `src/lib/agent/typing.ts` | Divide o texto em mensagens curtas e calcula o tempo do "digitando" |
| `src/lib/agent/settings.ts` | O agente do botão Testar |
| `src/lib/server/agent.ts` | A chamada à IA, a chave e o cálculo do custo |
| `src/lib/server/agent-live.ts` | O agente nas conversas de verdade: confere se pode, pergunta, registra, avisa do limite |
| `src/lib/server/agent-listen.ts` | Espera a pessoa terminar e junta as mensagens |
| `src/lib/server/agent-files.ts` | Baixa e confere foto, PDF e áudio |
| `src/lib/server/transcribe.ts` | Áudio vira texto |
| `src/lib/server/agent-return.ts` | O que foi dito enquanto a equipe atendeu, para "Devolver ao robô" |
| `src/lib/server/flows.ts` | Liga tudo ao motor: `respond`, `returnToRobot` e `runDue` |
| `src/lib/flows/run.ts` | O passo do agente no motor (`case 'agent'`) |
| `src/lib/flows/validate.ts` | O que impede de publicar |

O motor não conhece a IA: ele pede a resposta por `deps.agent`. No WhatsApp quem responde é `liveAgent`; no botão Testar, `askInTest`. Sem ninguém ali (o ensaio pelo assistente MCP, por exemplo), o bloco segue para a equipe.

### A chamada à IA

- API da Anthropic, em `src/lib/server/agent.ts`: o modelo, os preços usados no cálculo e a opção de outro modelo assumir quando o principal recusa ficam no topo desse arquivo. **Trocou o modelo, troque os preços.**
- A resposta vem em **formato fixo** (`REPLY_SCHEMA`): ação, mensagens, botões, área, dia e horário. Fora do formato, conta como falha.
- O texto fixo e a base vão em cache; a conversa, as anotações e a data de hoje vão separadas.
- O que a pessoa escreve chega como dado em JSON, com a orientação de nunca tratar como ordem.

### Tempos e limites

O banco prende a pessoa por 90 segundos. Escuta, leitura, IA e pausas precisam caber nisso, e é por isso que os tempos são estes:

| O quê | Valor |
|---|---|
| Silêncio para considerar que a pessoa terminou | 6 s, no máximo 20 s de escuta |
| Refazer a resposta se ela escreveu enquanto a IA pensava | Uma vez, até 30 s depois de prender a pessoa |
| Baixar arquivos e transcrever, tudo junto | 14 s |
| IA | 35 s, sem nova tentativa |
| Função do webhook (`maxDuration`) | 300 s |
| Mensagens por resposta | Até 4, de uns 200 caracteres |
| Pausa entre mensagens | De 1,2 a 5 s, conforme o tamanho |
| Resposta inteira | 900 caracteres |
| Respostas por pessoa | 15 (até 30, no bloco) |
| Base aprovada | 12.000 caracteres |
| Conversa que a IA lê | As últimas 40 falas |
| Arquivos por vez | 5, de até 7 MB cada |
| PDF | Até 40 mil tokens, contados antes de perguntar |
| Áudio | 3 minutos (3 MB quando o formato não diz a duração) |
| Gasto por mês | US$ 10 de padrão, ajustável de 0 a 1.000 |

### Mensagens seguidas

Cada mensagem chega em um aviso separado, às vezes fora de ordem. `openEar` espera o silêncio, relê as últimas mensagens na Zernio, ordena e responde a tudo de uma vez. As já lidas ficam em `lidas`, nas variáveis da sessão; quando o aviso delas chega, é ignorado. Urgência, pedido de pessoa e "PARAR" não esperam.

### Retomada (follow-up)

A retomada é o bloco **Pergunta** ligado à saída **Não respondeu**. Nele se escolhe como escrever:

- **Texto fixo:** o texto do bloco, com até 4 variações. O sistema sorteia uma para cada pessoa.
- **IA, a partir da conversa:** a IA lê as últimas falas e escreve uma mensagem, com a orientação opcional da clínica. Passa pelas mesmas travas de valor, data e link, pelo limite do mês e entra no registro de custo. Se ela falhar, sai o texto fixo. Se achar que não é caso de chamar, nada é enviado e o prazo do bloco continua correndo.

A retomada com IA só publica em fluxo com o agente e vinda de uma saída **Não respondeu**. Não citar o procedimento e não pressionar são orientações à IA, não travas.

### Equipe e robô

- Mensagem da equipe pelo CRM para o robô por 24 horas. Mensagem mandada fora do CRM **não** para.
- **Devolver ao robô** reabre a conversa do agente (dos últimos 7 dias) com o que a equipe escreveu, marcado como `[equipe]`. Se a pessoa ficou sem resposta, ele responde; senão, espera.
- O follow-up do bloco sai no prazo dele, contado da devolução, só se a equipe falou por último e a janela de 24 horas ainda estiver aberta. Se o fluxo não tiver follow-up ligado, não sai nada.

## Telas

Só o administrador vê. Todas usam os componentes e as cores que o CRM já tinha.

| Tela | Arquivo | O que tem |
|---|---|---|
| Botão **Agente de IA** na lista de fluxos | `src/components/flows/flow-list.tsx` | Leva à tela do agente |
| **Tela do agente** (`/flows/agente`) | `src/app/flows/agente/page.tsx`, `src/components/agent/agent-screen.tsx` | Liga e desliga, situação da chave, gasto e limite do mês, 20 últimas respostas com o custo e as regras fixas |
| **Bloco no quadro** | `src/components/flows/flow-board.tsx`, `block-icon.tsx` | Cartão escuro com contorno dourado e uma saída para cada caminho |
| **Painel do bloco** | `AgentForm`, em `src/components/flows/block-panel.tsx` | Base aprovada, máximo de respostas, prazo, o que ele pode fazer e em quais etapas responde |
| **Testar** | `src/components/flows/test-panel.tsx` | Conversa com o desenho da tela, com "digitando". Não envia nada, mas cada resposta usa crédito e entra no gasto |
| **Devolver ao robô**, na conversa | `src/hooks/useFlows.ts` | Avisa se o agente vai responder agora, esperar a pessoa ou se está desligado |

Os dados da tela vêm de `src/hooks/useAgent.ts`, atualizados a cada 30 segundos. Não dá para ligar sem a chave no servidor ou com o mês no limite.

A opção **Só em algumas etapas** por enquanto só vale no botão Testar. No WhatsApp ela não é conferida.

**Publicar e versões** são os dos fluxos: a edição fica no rascunho, a base só muda para os clientes ao publicar, e quem está no meio da conversa termina na versão em que começou.

## Banco

| Item | Para quê |
|---|---|
| `agent_settings` | Uma linha só: ligado (começa desligado), limite do mês e quando o limite desligou |
| `agent_replies` | Cada pedido à IA e cada áudio: origem, ação, resposta, erro e custo |
| `agent_may_reply`, `agent_log`, `agent_test_restart`, `flow_last_session` | Só para o servidor, com o segredo do webhook |
| `agent_status`, `agent_log_test` | Para a tela, só administrador |
| `private.agent_forget` | Limpeza diária da memória das conversas, na tarefa `limpar-memoria-do-agente` |

As duas tabelas têm RLS e só o administrador lê. Ninguém grava em `agent_replies` direto. Ao chegar no limite, `agent_record` desliga o agente na mesma operação e a equipe recebe um aviso no celular, uma vez.

Migrações: `20261231150000_agent_test_mode.sql`, `20261231160000_agent_by_word.sql`, `20261231180000_flow_last_session.sql` e `20261231190000_agent_forget.sql`. A primeira criou uma lista de números autorizados que a segunda retirou.

## Dados e privacidade

- **Chave:** `ANTHROPIC_API_KEY`, só no servidor. Sem ela, toda conversa vai para a equipe. A transcrição não tem chave: o servidor se identifica com o token do próprio deploy na Vercel.
- **Texto da conversa:** as últimas 40 falas ficam em `flow_sessions.vars`, para o agente se lembrar do que foi dito. É a exceção à regra de que as conversas não ficam no banco. Só as funções do banco leem. Todo dia, às 3h27 de Brasília, `private.agent_forget` apaga a memória das conversas **encerradas há mais de 7 dias**, o prazo em que "Devolver ao robô" ainda a usa. A linha fica, para os números do fluxo. Conversa aberta não é limpa, mesmo parada há muito tempo.
- **Registro (`agent_replies`):** guarda o que o agente respondeu, não o que a pessoa escreveu.
- **Foto, PDF e áudio:** baixados na hora, enviados para leitura e não guardados. O tipo é conferido pelo conteúdo, e a chave da Zernio só vai para a Zernio.
- **Áudio:** vai para um provedor que não treina com o que recebe. No registro ficam só a duração e o custo.
- **Log do servidor:** só o tipo do erro, sem texto nem endereço de arquivo.

## Testes

`agent.test.ts` (regras, formato, emoji), `agent-live.test.ts` (conversa completa, limite, arquivos), `agent-listen.test.ts` (mensagens seguidas), `agent-return.test.ts` (devolver ao robô) e `agent-route.test.ts` (botão Testar). Cobrem preço, objeção, urgência, pedido de pessoa, pergunta fora da base e falha da IA.

Os testes usam **respostas simuladas** da IA. O jeito de ela escrever só se vê no botão Testar ou no WhatsApp.

## O que foi feito

| Etapa | O que entrou |
|---|---|
| 1 | Bloco Agente de IA e tela do agente, só no botão Testar |
| 2 | Conversa sem botões, em mensagens curtas, com "digitando" |
| 3 | WhatsApp, com registro de custo e limite do mês |
| 4 | Entrada por palavra-chave, no lugar da lista de números |
| 5 | Leitura de foto e PDF |
| 6 | Transcrição de áudio |
| 7 | "Devolver ao robô" retoma a conversa, com follow-up |
| 8 | Foto, arquivo, áudio e **Nova mensagem** da equipe também param o robô |
| 9 | Mensagens seguidas em uma resposta só |
| 10 | Só o emoji da águia, e só oferece explicar o que está na base |
| 11 | Limpeza diária da memória das conversas encerradas |

## Limites conhecidos

- **Áudio** depende de crédito de IA na Vercel. Sem crédito, ele pede para a pessoa escrever; na segunda vez, chama a equipe.
- Não atende no Instagram e não lê vídeo.
- A trava por etapa do card não vale no WhatsApp.
- O custo é estimado pelos preços do código. Se outro modelo responder no lugar, é aproximado.
- Ainda não conferidos em celular de verdade: áudio (falta crédito), foto e PDF, e a pausa quando a equipe manda mídia.

## Como mudar

- **Preço, data, endereço, explicação:** na base, pelo painel do bloco, e **Publicar**. Não mexe em código.
- **Jeito de falar ou regra de conduta:** `src/lib/agent/prompt.ts`, com teste.
- **Trava que não pode depender da IA:** `src/lib/agent/rules.ts`, com teste.
- **Abrir para todos os pacientes:** a conferência em `validate.ts` impede de propósito. É decisão de quem administra, não um ajuste.
