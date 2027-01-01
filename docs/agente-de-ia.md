# Agente de IA: arquitetura, telas e regras

Atualizado em 31/12/2026. Descreve o que está em `main`. O uso no dia a dia está em [`funcionalidades.md`](funcionalidades.md#flows-flows-só-administrador); o resto do sistema, em [`arquitetura.md`](arquitetura.md).

O Agente de IA é **um bloco dos Flows**, não um sistema à parte. Ele conduz a conversa no lugar de vários blocos (tira dúvidas, explica valores, combina dia e horário) e devolve a conversa para o fluxo por uma das saídas. Card, etiqueta, aviso para a equipe e lembrete continuam sendo dos blocos que já existiam.

## O caminho de uma mensagem

```
WhatsApp ou Instagram -> Zernio -> /api/webhooks/zernio (assinatura conferida)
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

São três portas. Quem decide por qual delas o agente fala é o **lugar do bloco** no desenho (`src/lib/flows/agent-at.ts`):

| Porta | Quem é atendido | No desenho | Chave na tela do agente |
|---|---|---|---|
| WhatsApp pela palavra | Quem escreve a **palavra-chave exata** | Fluxo que começa no WhatsApp | Vale com o agente ligado |
| **Botão do Instagram** | Quem toca no botão no Instagram e chega no WhatsApp | Agente depois de "Continuar no WhatsApp", na saída **Chegou** | Própria, começa **desligada** |
| **Instagram** | Quem começa o fluxo no Direct ou por comentário | Agente antes de "Continuar no WhatsApp" | Própria, começa **desligada** |

- Para alguém ser atendido são precisas **três coisas**: o agente ligado, a chave daquela porta e um fluxo desse tipo publicado. Faltando qualquer uma, o fluxo com o agente some da lista (`openFlows`) e os outros atendem como sempre. Se o banco não responder, vale como desligado.
- Um fluxo com agente dos dois lados precisa das duas chaves para começar.
- O mês precisa estar **dentro do limite** (`agent_may_reply`), que soma tudo.
- Direto no WhatsApp, a conferência só publica com palavra-chave exata. No Instagram aceita qualquer começo, e o aviso diz quem será atendido e qual chave precisa estar ligada.
- Desligar a chave no meio: a próxima mensagem de quem já conversa com o agente vai para a equipe. Quem já tocou no botão e chega depois também.
- O agente e os outros fluxos **não respondem a mesma conversa**: cada pessoa está em um fluxo por vez.
- Escrever a palavra de novo recomeça a conversa, mesmo com a equipe já chamada. Isso só vale em fluxo que começa **apenas** por palavra exata. Nos fluxos do Instagram, a palavra no meio da conversa não passa por cima da equipe.

### Do Instagram para o WhatsApp

A passagem é do bloco **Continuar no WhatsApp**, que já existia. O agente só foi ligado a ela:

```
INSTAGRAM  palavra no Direct, comentário ou clique no anúncio
   |
   v
"Continuar no WhatsApp"   sorteia um código, grava em flow_bridges e manda o botão
   |                      (texto pronto + código no link wa.me)
   |-- não chegou no prazo do bloco --> saída "Não chegou" (lembrete, equipe ou fim)
   v
WHATSAPP   a pessoa manda a mensagem pronta
   |
   v
flow_bridge_claim   confere o código, encerra a espera no Instagram e junta as duas conversas no mesmo card
   |
   v
arrive()            continua o MESMO fluxo pela saída "Chegou", com as respostas do Instagram
   |
   v
Agente de IA        porta "arrival": precisa da chave "Botão do Instagram"
```

| Como a pessoa chega | O que acontece |
|---|---|
| Com o código | Continua o fluxo. O código vale mais que o fluxo em que ela estiver no WhatsApp |
| Com o código, pela segunda vez | Nada: a conversa dela já continuou |
| Com código vencido (24 horas), usado por outra pessoa ou de um fluxo que saiu do ar | O robô **não responde**; a mensagem fica na lista de conversas para a equipe |
| Sem o código, e o texto é a palavra de outro fluxo do WhatsApp | Entra nesse outro fluxo |
| Sem o código, mas com o telefone que deixou no Instagram | O robô pergunta se foi ela e, com o sim, continua |
| Com a equipe já atendendo no Instagram | O robô não fala; a equipe é avisada de que ela chegou |

- Na chegada, o agente sabe que a pessoa veio do Instagram e recebe como anotado a área, o dia e o horário que ela já escolheu lá. Ele não vê o código da mensagem pronta. A conversa do Instagram em si não é levada.
- Quem **só comentou** pode receber uma única mensagem até responder (regra da Meta): a resposta do agente vai inteira nela.
- Quem está conversando com o agente e comenta em outro post não perde a conversa.
- No Instagram não aparece "digitando…". A pausa entre as mensagens é a mesma.
- **Criar fluxo**, com uma conta do Instagram, tem um modelo pronto para cada caso: **IA no WhatsApp** e **IA no Instagram**. Nascem em rascunho; faltam a base aprovada e o número.

### Dois fluxos com a mesma palavra

Só um responde. A ordem está em `findEntry` (`src/lib/flows/match.ts`): clique em anúncio, depois palavra, depois primeira mensagem, depois qualquer mensagem. No mesmo tipo de começo, ganha o fluxo **publicado há mais tempo** (`published_at`, que muda a cada publicação). Comentário em post marcado e anúncio escolhido ganham dos que valem para todos. A conferência avisa da disputa, mas não impede.

Para **trocar** um fluxo que está no ar por outro com a mesma palavra, sem ninguém ficar sem resposta:

1. Ligue a chave da porta na tela do agente. Sem ela, o fluxo novo não começa.
2. Publique o novo. O antigo continua respondendo, porque foi publicado antes.
3. Tire o antigo do ar. A partir daí, responde o novo.

Tirar um fluxo do ar encerra quem está no meio dele e os códigos dos botões que ele mandou nas últimas 24 horas. Escolha uma hora sem ninguém no meio. O desenho continua salvo, e dá para publicar de novo; se o rascunho tiver mudanças, elas entram junto.

A palavra em uso e a base com preços e datas ficam no fluxo, dentro do CRM. Não vão para o código nem para este documento.

## O que ele responde e o que não responde

| Situação | O que acontece | Quem garante |
|---|---|---|
| Pergunta cuja resposta está na base | Responde | IA |
| Assunto fora da base | Vai para a equipe | IA |
| "Está caro", "vou pensar", medo | Acolhe, sem pressionar | IA |
| Pergunta se é robô | Diz que é atendimento automático com IA | IA |
| Escolheu dia e horário (se a base mandar confirmar antes, só depois disso) | Saída **Quer reservar**. Sem dia ou horário anotado, vai para a equipe | IA e sistema |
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

## Leitura da IA no card

Com a chave **Leitura no card** ligada, a IA marca três coisas na mesma resposta que manda para a pessoa, sem outra chamada:

| Leitura | Opções |
|---|---|
| Intenção | Quer agendar, Comparando, Tirando dúvidas, Próxima edição, Sem interesse |
| O que está pesando | Preço, Dor ou segurança, Resultado artificial, Confiança em quem atende, Data, horário ou distância, Precisa falar com alguém, Nada |
| Sentimento | Animação, Confusão, Insegurança, Incômodo, Irritação, Neutro |

- **Onde aparece:** só no Pipeline. No card, até duas marcas, primeiro o que pede atenção (`marksOf`). No lead aberto, as três, com a hora. Não aparece em Conversas nem em Contatos. Vê quem já vê o lead.
- **Só opções fechadas, nunca texto livre**, para dado de saúde não parar no card. A coluna `leads.ai_reading` recusa qualquer outra coisa. Opção fora da lista é ignorada, e a resposta para a pessoa sai do mesmo jeito.
- **Incômodo** é quando a pessoa diz que algo no próprio rosto a incomoda, que não gosta ou que piorou. Só citar a área ("nariz") é Neutro. Se ela também mostrar irritação, receio ou confusão, vale esse outro. Não avisa no celular.
- **Neutro e Nada não aparecem no card fechado**, só no lead aberto. Sem sinal claro, a IA não adivinha: quem escreve pouco fica em Neutro.
- **Não entram de propósito:** gravidez, doença, remédio e tristeza.
- **Criar ou tirar uma opção** mexe em três lugares: `reading.ts` (lista), `prompt.ts` (quando usar) e a trava da coluna, em uma migration nova. Publique o banco antes do código, senão a leitura nova é recusada. O teste confere se as listas são iguais.
- **É palpite:** nada muda de etapa, de dono ou de situação por causa dela. A pessoa não fica sabendo.
- **Irritação** avisa a equipe no celular quando aparece, uma vez. Se passar e voltar, avisa de novo. Se a conversa já está indo para a equipe, sai só o aviso de sempre. O robô continua até alguém assumir.
- Vale a última leitura. O card só muda quando a pessoa conversa de novo com a IA: opção nova não refaz leitura antiga. Quando a equipe assume, ela fica no card, com a hora. Urgência e pedido de pessoa detectados antes da IA não geram leitura, nem a retomada.
- **Desligada**, o texto e o formato pedidos à IA são os mesmos de antes. O que já foi marcado fica no card.
- No botão **Testar** a leitura aparece sempre, em uma linha antes da resposta, e nada é gravado.

## Código

| Arquivo | O que faz |
|---|---|
| `src/lib/agent/types.ts` | Saídas, anotações, permissões e limites. Sem tela, sem servidor |
| `src/lib/agent/prompt.ts` | O texto fixo que orienta a IA e o que muda a cada resposta |
| `src/lib/agent/rules.ts` | O que não depende da IA: urgência, pedido de pessoa, conferência da resposta, emoji, formato |
| `src/lib/agent/reading.ts` | As opções da leitura para o card e quais marcas aparecem |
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
| `src/lib/flows/agent-at.ts` | Em que canal o agente conversa e de quais chaves o fluxo precisa |
| `src/lib/flows/bridge.ts` | O código, o texto pronto do botão e as marcas de quem veio do Instagram ou de um comentário |
| `src/lib/flows/match.ts` | Qual fluxo começa com cada mensagem, comentário ou anúncio |
| `src/lib/flows/validate.ts` | O que impede de publicar |

Em `agent-at.ts`, a **posição do bloco** vira porta, e tudo o mais pergunta a ele:

| Função | Responde | Quem usa |
|---|---|---|
| `placesOf` | Se cada bloco fica antes (`direct`) ou depois (`arrival`) da passagem | As outras e a conferência |
| `doorsOf` | Todas as portas de que o fluxo precisa para **começar** | `openFlows`, antes de escolher o fluxo |
| `doorNow` | A porta por onde o agente fala **agora** | Cada resposta, leitura de arquivo e "Devolver ao robô" |
| `agentHere` | Qual agente atende a pessoa neste canal | Motor, servidor e botão Testar |
| `onlyExactWord` | Se o fluxo só começa por palavra exata | Recomeço pela palavra e conferência |

Quem decide se a porta está aberta é o banco (`agent_may_reply`), não a tela nem o servidor.

O motor não conhece a IA: ele pede a resposta por `deps.agent`. Nas conversas quem responde é `liveAgent`; no botão Testar, `askInTest`. Sem ninguém ali (o ensaio pelo assistente MCP, por exemplo), o bloco segue para a equipe.

### A chamada à IA

- API da Anthropic, em `src/lib/server/agent.ts`: o modelo, os preços usados no cálculo e a opção de outro modelo assumir quando o principal recusa ficam no topo desse arquivo. **Trocou o modelo, troque os preços.**
- A resposta vem em **formato fixo** (`REPLY_SCHEMA`): ação, mensagens, botões, área, dia e horário. Fora do formato, conta como falha. Com a leitura ligada, `READING_SCHEMA` acrescenta intenção, o que está pesando e sentimento.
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

Só o administrador vê, menos a leitura no card. Todas usam os componentes e as cores que o CRM já tinha.

| Tela | Arquivo | O que tem |
|---|---|---|
| Botão **Agente de IA** na lista de fluxos | `src/components/flows/flow-list.tsx` | Leva à tela do agente |
| **Tela do agente** (`/flows/agente`) | `src/app/flows/agente/page.tsx`, `src/components/agent/agent-screen.tsx` | Liga e desliga, onde ele atende, leitura no card, situação da chave, gasto e limite do mês, 20 últimas respostas com o custo e as regras fixas |
| **Bloco no quadro** | `src/components/flows/flow-board.tsx`, `block-icon.tsx` | Cartão escuro com contorno dourado e uma saída para cada caminho |
| **Painel do bloco** | `AgentForm`, em `src/components/flows/block-panel.tsx` | Base aprovada, máximo de respostas, prazo, o que ele pode fazer e em quais etapas responde |
| **Testar** | `src/components/flows/test-panel.tsx` | Conversa com o desenho da tela, com "digitando". Não envia nada, mas cada resposta usa crédito e entra no gasto |
| **Leitura da IA**, no Pipeline | `src/components/pipeline/lead-reading.tsx` | Até duas marcas no card e as três leituras no lead aberto. Quem está na equipe também vê |
| **Devolver ao robô**, na conversa | `src/hooks/useFlows.ts` | Avisa se o agente vai responder agora, esperar a pessoa ou se está desligado |

Os dados da tela vêm de `src/hooks/useAgent.ts`, atualizados a cada 30 segundos. Não dá para ligar sem a chave no servidor ou com o mês no limite.

A opção **Só em algumas etapas** por enquanto só vale no botão Testar. Nas conversas de verdade ela não é conferida.

**Publicar e versões** são os dos fluxos: a edição fica no rascunho, a base só muda para os clientes ao publicar, e quem está no meio da conversa termina na versão em que começou.

## Banco

| Item | Para quê |
|---|---|
| `agent_settings` | Uma linha só: ligado, `arrivals` (botão do Instagram) e `instagram`, `readings` (leitura no card), os quatro começam desligados, limite do mês e quando o limite desligou |
| `agent_replies` | Cada pedido à IA e cada áudio: origem, ação, resposta, erro e custo |
| `agent_may_reply`, `agent_log`, `agent_test_restart`, `flow_last_session` | Só para o servidor, com o segredo do webhook |
| `leads.ai_reading` | A última leitura: `intent`, `objection`, `feeling` e `at`, conferidos pela coluna |
| `agent_reads`, `agent_read` | A leitura está ligada? E guardar no negócio atual da pessoa. Só para o servidor, com o segredo do webhook |
| `agent_status`, `agent_log_test` | Para a tela, só administrador |
| `flow_bridges` | Um código por botão enviado: de quem é, de qual fluxo, por quem foi usado. Vale uma vez e por 24 horas |
| `flow_bridge_open`, `flow_bridge_link`, `flow_bridge_find`, `flow_bridge_claim`, `flow_bridge_refuse` | A passagem do Instagram para o WhatsApp. Só para o servidor, com o segredo do webhook |
| `private.agent_forget` | Limpeza diária da memória das conversas, na tarefa `limpar-memoria-do-agente` |

As duas tabelas do agente têm RLS e só o administrador lê. `flow_bridges` ninguém lê pela tela. Ninguém grava em `agent_replies` direto. Ao chegar no limite, `agent_record` desliga o agente na mesma operação e a equipe recebe um aviso no celular, uma vez.

Migrações: `20261231150000_agent_test_mode.sql`, `20261231160000_agent_by_word.sql`, `20261231180000_flow_last_session.sql`, `20261231190000_agent_forget.sql`, `20261231200000_agent_channels.sql` e `20261231210000_agent_readings.sql`. A primeira criou uma lista de números autorizados que a segunda retirou.

## Dados e privacidade

- **Chave:** `ANTHROPIC_API_KEY`, só no servidor. Sem ela, toda conversa vai para a equipe. A transcrição não tem chave: o servidor se identifica com o token do próprio deploy na Vercel.
- **Texto da conversa:** as últimas 40 falas ficam em `flow_sessions.vars`, para o agente se lembrar do que foi dito. É a exceção à regra de que as conversas não ficam no banco. Só as funções do banco leem. Todo dia, às 3h27 de Brasília, `private.agent_forget` apaga a memória das conversas **encerradas há mais de 7 dias**, o prazo em que "Devolver ao robô" ainda a usa. A linha fica, para os números do fluxo. Conversa aberta não é limpa, mesmo parada há muito tempo.
- **Registro (`agent_replies`):** guarda o que o agente respondeu, não o que a pessoa escreveu.
- **Leitura no card:** só códigos de listas fechadas, sem nada do que a pessoa escreveu. O aviso de irritação leva o nome, não a mensagem.
- **Foto, PDF e áudio:** baixados na hora, enviados para leitura e não guardados. O tipo é conferido pelo conteúdo, e a chave da Zernio só vai para a Zernio.
- **Áudio:** vai para um provedor que não treina com o que recebe. No registro ficam só a duração e o custo.
- **Log do servidor:** só o tipo do erro, sem texto nem endereço de arquivo.

## Testes

`agent.test.ts` (regras, formato, emoji), `agent-live.test.ts` (conversa completa, limite, arquivos), `agent-listen.test.ts` (mensagens seguidas), `agent-return.test.ts` (devolver ao robô), `agent-channels.test.ts` (Instagram e chegada pelo botão), `agent-reading.test.ts` (leitura no card) e `agent-route.test.ts` (botão Testar). Cobrem preço, objeção, urgência, pedido de pessoa, pergunta fora da base e falha da IA.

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
| 12 | Instagram e chegada pelo botão, cada um com a sua chave, desligada de início |
| 13 | Leitura da IA no card: intenção, o que está pesando e sentimento, com chave desligada de início |
| 14 | Sentimento **Incômodo** na leitura do card |

## Limites conhecidos

- **Áudio** depende de crédito de IA na Vercel. Sem crédito, ele pede para a pessoa escrever; na segunda vez, chama a equipe.
- Não lê vídeo.
- **Leitura no card:** em uso nas conversas de verdade desde 31/12/2026. Nas 7 primeiras, 6 vieram com sentimento Neutro, e foi daí que saiu o **Incômodo**. Ele foi testado com 20 frases inventadas, fora do agente do CRM; ainda falta conferir as primeiras leituras em conversa real.
- **Chegada pelo botão:** a primeira conversa de verdade, em 31/12/2026, passou do Instagram para o WhatsApp pelo código e teve resposta da IA. O caminho até a reserva ainda não foi visto de ponta a ponta.
- **IA dentro do Instagram:** testada só com respostas simuladas. Inclui foto e áudio mandados no Direct.
- Quem recebe o botão e não vai ao WhatsApp só vira card se o fluxo tiver um bloco **Lead no Zerncrm** antes da passagem ou na saída **Não chegou**.
- A trava por etapa do card só vale no botão Testar.
- O custo é estimado pelos preços do código. Se outro modelo responder no lugar, é aproximado.
- Ainda não conferidos em celular de verdade: áudio (falta crédito), foto e PDF, e a pausa quando a equipe manda mídia.

## Como mudar

- **Preço, data, endereço, explicação:** na base, pelo painel do bloco, e **Publicar**. Não mexe em código.
- **Jeito de falar ou regra de conduta:** `src/lib/agent/prompt.ts`, com teste.
- **Trava que não pode depender da IA:** `src/lib/agent/rules.ts`, com teste.
- **Atender pelo Instagram:** crie o fluxo pelo modelo, teste, publique e ligue a chave da porta na tela do agente. Enquanto a chave estiver desligada, ninguém é atendido pela IA.
- **Abrir o WhatsApp para todos os pacientes:** a conferência em `validate.ts` impede de propósito. É decisão de quem administra, não um ajuste.
