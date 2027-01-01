# Zerncrm: o que o sistema faz

Atualizado em 26/12/2026. Descreve cada parte do sistema como está em `main`. Para a parte técnica (banco, rotas, segurança, instalação), veja [`arquitetura.md`](arquitetura.md).

A interface é toda em português (pt-BR). "Pipeline" e "Template" foram mantidos.

## Acesso e equipe (`/team`, só administrador)

- Login por e-mail e senha. A tela de login não tem "Criar conta": só entra quem o administrador criou.
- **Tela de login:** no computador (1024 px ou mais) é dividida: à esquerda o vídeo da águia (claro ou escuro, conforme o tema), à direita o formulário. No celular e em telas menores só aparece o formulário, com a águia sem fundo em cima do nome. Quem pede "reduzir movimento" no sistema vê a imagem parada no lugar do vídeo.
- **Texto da tela de login:** o administrador troca o título (padrão "Zerncrm", até 40 caracteres) e a frase abaixo dele (até 120, pode ficar em branco) em Integrações, no cartão "Tela de entrada", que tem prévia e o botão "Restaurar o texto padrão". O nome na barra do topo e o do app instalado não mudam.
- A primeira conta do sistema vira administradora.
- **Criar acesso:** o administrador informa nome, e-mail, senha (mínimo 8 caracteres), função no time, tipo de acesso (membro ou administrador), permissões e canais. A conta nasce confirmada e aprovada; não há e-mail de confirmação. A senha nunca fica gravada em texto. O administrador pode trocar a senha de qualquer pessoa.
- **Permissões por pessoa** (o administrador ignora todas):
  - **Enviar mensagens:** sem ela, o campo de resposta vira um aviso e as rotas de envio, edição, reação, ligação e bloqueio respondem 403.
  - **Mover etapa e fechar negócio:** sem ela, o cartão não arrasta e o banco recusa a troca de etapa.
  - **Ver o Dashboard e valores em R$:** sem ela, somem o Dashboard e os valores dos cartões e das colunas.
  - **Ver só os próprios leads:** o banco só devolve os leads em que a pessoa é a responsável, e as conversas seguem a mesma regra.
  - **Canais:** WhatsApp e Instagram (Direct), cada um liberado ou não. Vale no banco, na lista de conversas, nas rotas de mensagem e nas notificações.
- Também dá para editar nome e função, tornar ou tirar administrador e revogar o acesso.

Limites conhecidos: o valor em R$ é escondido na tela, não no banco; lead sem responsável não aparece para quem vê só os próprios; não há tela para apagar uma pessoa por completo (use Revogar).

## Conversas (`/`)

- Canais: **WhatsApp** e **Instagram (Direct)**, com busca, filtro por canal e por etiqueta e ordenação (mais recentes, mais antigas ou sem resposta primeiro).
- Visual no estilo do WhatsApp: fundo, balões com "rabinho", hora e checks dentro do balão, etiquetas de data, menu ao segurar a mensagem no celular.
- **Mídia:** player de áudio com velocidade, foto com hora por cima, cartão de documento com ícone por tipo, vídeo com o player do navegador.
- **Envio (WhatsApp):** texto, foto, vídeo, arquivo, áudio gravado no navegador, localização, contato, mensagens interativas (botões, lista, link, flow, pedido de localização, botão de ligação), templates aprovados, respostas com citação e reações.
- **Janela de 24 horas:** fora dela, o campo de mensagem troca sozinho para os templates aprovados.
- **Instagram:** responde por texto e anexo. A conversa não vira lead sozinha: o botão **Enviar para o pipeline** cria o lead sob demanda (sem telefone, identificado pelo @usuário).
- **Painel do lead ao lado da conversa** (ou por botão, em telas menores): etapa, responsável, respostas do formulário, valor, data marcada, próxima ação, etiquetas, notas e jornada.
- Bloquear e desbloquear contato, e discador de ligações do WhatsApp Business (opcional, por variável de ambiente).
- O discador, as gavetas de anexo e o diálogo de nova mensagem são carregados sob demanda.

## Pipeline (`/pipeline`)

- Kanban com etapas configuráveis. O comportamento de ganho e perda vem do **tipo** da etapa, não do nome.
- **Cartão do lead:** uma faixa lateral com a cor do estado (crítico, atenção ou nenhum) e uma única linha de alerta, escolhida por prioridade: espera crítica, ação atrasada, data marcada atrasada, janela grátis da Meta por fechar ou por abrir, espera em atenção, ação de hoje. Mostra também nome, contato, valor, responsável, etiqueta principal e tempo na etapa.
- **Densidade compacta:** um lead por linha.
- **Painel do lead:** barra de etapas no topo (tocar move o lead), valor, motivo, data marcada, próxima ação, etiquetas, notas, histórico e os eventos enviados à Meta.
- **Atendimento agora** (só no card aberto pelo Pipeline): com quem a pessoa está e desde quando (IA, robô, equipe, esperando a equipe ou ninguém), por quê, e o último contato nosso. É montado com os registros, sem IA e sem custo. Fica em destaque quando a pessoa espera alguém.
- **Histórico completo** (fechado, em "Ver tudo", só no Pipeline; em Conversas continua a Jornada do lead): quando a IA ou o robô atendeu, quando chamou a equipe e o motivo, quando a equipe respondeu e em quanto tempo, a volta ao robô e quem devolveu, follow-ups, disparos com o nome do modelo, botões tocados, etapas e datas. Mensagens seguidas do mesmo lado viram uma linha, e o texto delas não aparece. Quem não vê o card ou o canal não vê o histórico. O motivo escrito pela IA e a devolução ao robô existem só a partir desta versão; nas chamadas antigas, o motivo vem do que aconteceu no mesmo passo. Mostra até 400 passos do robô e 600 mensagens, os mais recentes.
- **Disparo não é resposta da equipe:** modelo enviado por fora do CRM fica registrado com o nome e não apaga a marca de quem espera a equipe. Modelo enviado pela conversa do CRM continua valendo como atendimento. O reconhecimento é pelo modelo: texto comum mandado em massa por fora do CRM ainda conta como resposta da equipe.
- Mover para uma etapa de ganho ou perda pede o motivo. No ganho pede também o valor, obrigatório (0 para cortesia), e uma venda não pode ficar sem ele depois: é o que entra no faturamento. Vale na tela e no assistente. Cada coluna soma o valor dos negócios.
- **Filtros:** busca, responsável, etiqueta, campanha, aguardando resposta, ação atrasada e janela grátis.
- **Radar:** selo "Espera há…" (a última mensagem é do lead; aparece com 1 h e fica crítico com 24 h) e "Esfriando…" (a última é nossa; aparece com 2 dias e fica crítico com 7), com uma faixa de contadores que funciona como filtro.

## Negócios da pessoa

Quem está em mais de um funil é **uma pessoa com vários negócios**. Cada negócio tem a sua etapa, o seu valor e o seu responsável. As conversas são as mesmas.

- **No painel do lead**, a seção "Negócios desta pessoa" lista os outros e troca de um para o outro.
- **Novo negócio em outro funil:** aparece nos funis em que a pessoa ainda não tem um negócio aberto. Exige a permissão de mover etapa.
- **Excluir este negócio** (só administrador): tira a pessoa daquele funil e mantém os outros negócios e as conversas. Excluir em Contatos apaga a pessoa inteira.
- **WhatsApp (só em lead do Instagram):** a equipe salva o número que pegou no Direct. Aceita com ou sem 55, com ou sem o 9 e com zero antes do DDD; sem DDD, recusa. Quando a pessoa escrever desse número, a conversa entra no mesmo card. Depois disso o campo some, porque o número passa a vir da conversa.
- **Lead do Instagram que chega no WhatsApp: um card ou dois?**

  | Situação | Resultado |
  |---|---|
  | O número está salvo no card e a pessoa escreve dele | Um card |
  | Tocou no botão **Continuar no WhatsApp** e mandou a mensagem pronta em até 24 horas | Um card, mesmo sem número salvo |
  | Escreveu de outro número, sem o botão | Dois cards |
  | Passou o número na conversa, mas ninguém salvou no card | Dois cards |
  | Já tinha card no WhatsApp antes | Dois cards; com o número salvo, aparece **Possível duplicado** |

- **Possível duplicado:** aparece quando outro contato tem o mesmo telefone, inclusive o digitado em um fluxo. **Juntar** pede confirmação. No mesmo funil, os dois cards viram um (fica o do WhatsApp, com notas, etiquetas e conversas dos dois). Em funis diferentes, os dois negócios continuam, ligados à mesma pessoa. Não há botão para separar.
- **No robô:** um bloco que manda para outro funil abre outro negócio, em vez de tirar a pessoa do funil em que ela está.
- **Dashboard e metas** contam negócios: uma pessoa em dois funis conta uma vez em cada.
- **Meta:** só o negócio que tem a conversa ou o formulário manda evento de conversão.

## Contatos (`/contatos`)

Uma linha por pessoa. Com mais de um negócio aparece "+1 negócio". Excluir o contato apaga todos os negócios dele.

- Todos os leads em uma tabela (cartões no celular), incluindo os ganhos e os perdidos.
- Busca por nome, @usuário, telefone, campanha, etiqueta e respostas do formulário.
- Filtros: etapa, responsável, campanha, canal e etiquetas, com escolha entre "qualquer uma" e "todas juntas".
- Ordenação por coluna, 50 por página.
- **Ações em lote:** adicionar ou remover etiqueta e trocar o responsável dos contatos marcados.
- **Excluir (só administrador):** o botão aparece na barra de ações em lote, com confirmação. Apaga o lead com as notas, o histórico, as etiquetas e os registros de envio à Meta, e **não dá para desfazer**. O telefone vai para a lista de bloqueio (veja abaixo); contato do Instagram, que não tem telefone, não entra nela. O que já foi enviado à Meta continua lá.
- Clicar na linha abre a mesma ficha do lead do Pipeline. As permissões são as mesmas do resto do sistema.

## Funil e automações (`/settings/funil`, só administrador)

- **Etapas:** renomear, trocar a cor e o tipo, reordenar, criar e excluir. A etapa que recebe os leads novos não pode ser excluída; etapa com leads ou histórico também não; sempre existe pelo menos uma de ganho e uma de perda. As regras ficam no banco.
- **Etiquetas:** renomear, trocar a cor e excluir, com a contagem de leads de cada uma. Qualquer pessoa aprovada cria e aplica etiquetas no painel do lead.
- **Tipos de data:** o que a data marcada no lead significa (por padrão Call, Reunião, Evento, Outro), com a opção "só o dia". Tipo em uso não pode ser excluído.
- **Automações por origem:** "todo lead que chegar por esta origem ganha estas etiquetas e/ou este responsável". Origens: WhatsApp de anúncio, WhatsApp sem anúncio, formulário da Meta (todos ou um específico) e Instagram. Rodam no banco quando o lead nasce, então valem para todos os caminhos de criação. O responsável só é definido se o lead nascer sem um. Há um botão para aplicar a regra aos leads que já existem.

## Dashboard (`/resultados`)

Períodos: hoje, ontem, 7, 30 e 90 dias, este mês e tudo, no fuso de Brasília.

- **Metas do mês:** cada meta tem nome livre, etapa que conta (quem entrou naquela etapa no mês, pelo histórico), medida (quantidade de leads ou valor em R$) e responsável (a empresa ou uma pessoa). O cartão mostra progresso, projeção no ritmo atual e, nas metas de faturamento, quanto o que está em negociação cobre do que falta. Só o administrador define.
- **Números:** leads novos, faturamento (com o nome da etapa de venda do funil), em negociação, ticket médio e conversão. Com meta em uma etapa em andamento (agendamento), entra um cartão com quantos entraram nela, e Em negociação avisa quantos estão nela sem valor.
- **Conversão conforme as metas do mês atual:** só meta de etapa, quem chegou à etapa; só meta de venda, quem comprou; as duas, as duas taxas e quantos dos que chegaram à etapa compraram; nenhuma, venda. É sempre sobre os leads criados no período. Meta de etapa de outro funil não entra.
- **Etapa que só conta com data marcada** (Funil e automações → Etapas, só administrador; começa desligado): feita para agendamento. Mover o card para ela pergunta o dia e a hora; dá para mover sem data, e o card avisa "Sem data marcada". A meta, a conversão, o cartão e o funil contam só quem tem data no card e mostram à parte quantos ficaram de fora. Marcar a data depois põe a pessoa na conta do período em que ela entrou na etapa.
- **Funil:** quantos leads passaram de verdade por cada etapa (quem pulou não conta; na de ganho, só quem está nela agora), e o tempo médio e mediano em cada uma.
- **Atendimento:** tempo da primeira resposta por faixas e engajamento (quem voltou a escrever depois da resposta).
- **Perdas e vitórias** por motivo e por etapa de saída; **campanhas e responsáveis**; lista de quem está aguardando resposta e de próximas ações.
- **Consumo de mensagens:** enviadas no mês contra o limite do plano da Zernio, previsão, alertas em 75% e 90% e ajuste manual pelo administrador.

Limites: não há tempo de resposta por atendente (a Zernio não informa quem respondeu) nem taxa de leitura.

## Janela grátis da Meta

Para leads de anúncio: responder em até 24 h à primeira mensagem abre uma janela de até 7 dias em que a Meta não cobra pelas mensagens. O cartão e o painel do lead mostram o relógio ("Grátis 3 d 4 h", "Fecha em 20 h", "Responda em 5 h") e o Pipeline tem um filtro para isso.

## Meta: conversão de leads (Integrações, `/settings`)

Avisa a Meta, pela Zernio, quando um lead de anúncio avança no funil, para a campanha aprender quais leads viram cliente. Nasce desligada; só o administrador liga.

- **Dois caminhos independentes**, cada um com fila e modo de teste próprios:
  - **Formulário (Lead ID):** o CRM liga o lead ao formulário que ele preencheu, pelo telefone, e envia os eventos com o Lead ID (Conversions API para CRM).
  - **WhatsApp (clique no anúncio):** para quem chegou por anúncio de clique para o WhatsApp, a Zernio guarda o identificador do clique e os eventos voltam pela Conversions API para mensagens.
- **Cada etapa escolhe o evento de cada caminho:** não envia, lead qualificado, compra (com o valor em BRL) e, só no WhatsApp, lead enviado e início de checkout.
- Os eventos entram numa fila, um por lead e por evento, e não se repetem. Passados 7 dias da entrada na etapa, não são enviados (a Meta recusa).
- **Sem dados pessoais:** não vai nome, e-mail nem telefone.
- **Modo de teste:** com um código de teste, os eventos vão só para a aba de teste da Meta.
- **Painel de saúde:** cobertura de Lead ID, enviados por tipo e caminho, fila, erros com o motivo e botões para sincronizar e tentar de novo.
- O envio roda com o CRM aberto (ao abrir, a cada 5 minutos e depois de mexer nos leads). Não há tarefa agendada no servidor.

## Formulário da Meta vira card

Quem só preencheu o formulário do anúncio, sem conversar, vira um card em "Novo lead", com as respostas e o Lead ID, sem enviar nenhuma mensagem. Se a pessoa escrever depois, a conversa se encaixa no mesmo card (pelo telefone). O administrador escolhe se todos os formulários viram card ou só os marcados.

## Flows (`/flows`, só administrador)

- **Fluxos:** respostas automáticas montadas com blocos, no Instagram e no WhatsApp. **Criar fluxo** pergunta o nome, o modelo de partida (captura de telefone, enviar link, em branco e, no Instagram, IA no WhatsApp ou IA no Instagram), quando começa e o que acontece no funil.
- **Editor:** os blocos são arrastados para o quadro (no celular, tocados em **+ Bloco**) e ligados puxando a bolinha dourada até qualquer parte do outro bloco. O desenho se salva sozinho; se o fluxo mudar em outra janela, o editor avisa em vez de gravar por cima.
- **Cartões:** cada bloco tem a cor e o ícone do assunto e mostra o conteúdo: o texto da mensagem (até 6 linhas), a mídia, os botões, as regras da condição. Cada botão tem a própria saída. Fluxo com mais de 6 blocos ganha um mapa no canto (só no computador).
- **Fluxo grande** abre no começo, em tamanho de leitura. Desenho feito com o cartão antigo, menor, abre já com espaço entre os blocos; isso só é gravado se a pessoa mudar algo.
- **Blocos:** Mensagem, Pergunta, Guardar resposta, Condição, Esperar, Etiqueta, Chamar atendente, Lead no Zerncrm, Responder comentário, Continuar no WhatsApp, Teste A/B, Ir para outro fluxo e Parar de receber.
- **Agente de IA:** bloco que conduz a conversa no lugar de vários outros: tira dúvidas, explica valores, combina dia e horário e oferece a reserva. Só usa a **Base aprovada**, escrita no próprio bloco. Saídas: Quer reservar, Só na próxima edição, Urgência, Precisa da equipe e Não respondeu. Arquitetura, telas e o que ele responde ou não: [`agente-de-ia.md`](agente-de-ia.md).
  - **Emoji:** quando usa, é só a águia 🦅. Se a IA escrever outro, a mensagem sai sem ele.
  - **Mensagens seguidas:** o agente espera 6 segundos sem mensagem nova (no máximo 20) e responde a tudo de uma vez, na ordem em que a pessoa escreveu. Se ela escreve enquanto a IA pensa, a resposta é refeita com tudo junto; o custo das duas entra no registro ("Refez: a pessoa escreveu mais"). Se a resposta já começou a sair, a mensagem nova é respondida em seguida, só com o que falta. Urgência, pedido de pessoa e **PARAR** não esperam. Os outros fluxos continuam respondendo na hora.
  - **Leitura no card:** com a chave ligada na tela dele (começa desligada), a IA marca no card do Pipeline a intenção, o que está pesando e o sentimento da pessoa (Animação, Confusão, Insegurança, Incômodo, Irritação ou Neutro). É um palpite: não muda etapa nem marca perdido. Se ela perceber irritação, a equipe recebe um aviso no celular. Não aparece em Conversas.
  - **Quem ele atende:** com o agente ligado, quem escreve a palavra-chave exata no WhatsApp. Mais dois casos têm chave própria na tela dele, desligada de início: **Botão do Instagram** (a pessoa toca no botão e a IA conversa no WhatsApp) e **Instagram** (a IA conversa no Direct, e o WhatsApp só confirma). O lugar do bloco no fluxo decide qual é. Sem a chave, o fluxo não começa e os outros atendem. Direto no WhatsApp, só publica com palavra-chave exata. Nesse caso, escrever a palavra de novo recomeça a conversa, mesmo com a equipe já chamada. Por enquanto, a trava por etapa do card só vale no botão Testar.
  - **Ritmo de conversa:** a resposta sai em até 4 mensagens curtas, com uma pausa do tamanho do texto entre elas. No WhatsApp e no Testar, aparece “digitando…” antes de cada uma. As mensagens prontas do mesmo fluxo seguem o mesmo ritmo.
  - **Foto e PDF:** o agente vê o que a pessoa manda, para entender qual área ela quer melhorar. Fotos mandadas juntas (até 5) são lidas de uma vez. Exame, receita, laudo, documento, comprovante e foto íntima ou de menor vão para a equipe, assim como arquivo de outro tipo, acima de 7 MB ou PDF comprido. O arquivo vai para a Anthropic ler e não fica no registro do agente. O botão Testar não recebe arquivo.
  - **Áudio:** até 3 minutos, transcrito pelo AI Gateway da Vercel (Voxtral, da Mistral). O texto vale como mensagem escrita: urgência, pedido de pessoa e PARAR são conferidos nele antes da IA. Áudios mandados juntos têm uma resposta só. Se não der para entender, ou sem crédito de IA na Vercel, pede para escrever; na segunda vez, chama a equipe. Áudio mais longo ou falha na transcrição vai direto para a equipe. O custo entra no limite do mês, em linha própria do registro, só com a duração. Vídeo ele não vê.
  - **Antes da IA:** urgência clara, pedido de pessoa e o máximo de respostas não chegam nela.
  - **Depois da IA:** resposta com valor, porcentagem, data ou link fora da base, ou que dê a reserva como confirmada, não sai; a conversa vai para a equipe. O mesmo quando a IA falha.
  - **Tela do agente** (`/flows/agente`): liga e desliga, onde ele atende, gasto do mês, limite (padrão US$ 10) e as últimas respostas com o custo. O limite soma o WhatsApp, o Instagram e o botão Testar; ao chegar nele, o agente desliga e a equipe é avisada no celular.
- **Pedir de novo:** em Guardar resposta com formato (telefone, e-mail, número ou CPF), um texto opcional para quando a resposta vem errada, de 1 a 5 vezes (padrão 2). O prazo é o da pergunta. Depois disso, segue por "Não é válido". Sem o texto, sai direto por ali.
- **Pausa entre mensagens:** de 1 a 10 segundos antes de cada mensagem do bloco, a partir da segunda. A soma por rodada vai até 30 segundos.
- **PDF:** vai como arquivo no WhatsApp e como link no texto no Instagram, que não recebe arquivo.
- **Palavras que não ativam:** a mensagem ou o comentário com uma delas não começa aquele fluxo; outro fluxo ainda pode atender.
- **Começos:** palavra em comentário, clique em anúncio de mensagem, palavra na mensagem, primeira mensagem ou qualquer mensagem. O clique em anúncio vale para a primeira mensagem depois do toque, com qualquer texto, e ganha dos outros começos. Dá para limitar marcando campanhas e anúncios em uma lista, ou por parte do nome (que vale também para campanhas novas).
- **Continuar no WhatsApp:** manda no Instagram um botão que abre o WhatsApp com a mensagem pronta e um código. Quando a pessoa chega, o mesmo fluxo continua de lá, no mesmo card. O código vale uma vez e por 24 horas. Quem não chega no prazo segue por **Não chegou**.
- **Dois fluxos com a mesma palavra:** só um responde, o que foi publicado há mais tempo. A conferência avisa. Como trocar um pelo outro sem deixar ninguém sem resposta: [`agente-de-ia.md`](agente-de-ia.md#dois-fluxos-com-a-mesma-palavra).
- **As linhas do quadro** dão a volta nos blocos: nenhuma passa por trás de outro bloco e parece terminar no lugar errado.
- **Testar** conversa com o desenho da tela, sem enviar nem gravar nada.
- **Publicar** confere o fluxo antes: erro impede, aviso só alerta. Quem está no meio termina na versão em que começou.
- **Atendente e robô:** quando alguém da equipe responde pelo CRM (texto, modelo, foto, arquivo, áudio ou **Nova mensagem**), os fluxos param naquela conversa por 24 horas. Mensagem mandada fora do CRM não para o robô. O botão **Devolver ao robô**, na conversa, desfaz. Se a pessoa estava com o Agente de IA (nos últimos 7 dias), ele continua de onde parou, sabendo o que a equipe escreveu: responde na hora o que ficou sem resposta ou espera ela escrever. Se a equipe falou por último e a pessoa não responder, o follow-up do bloco sai no prazo dele, contado da devolução, só se a conversa ainda estiver dentro das 24 horas. Pelo assistente (MCP), ele só continua na próxima mensagem dela.
- **Iniciar fluxo:** o botão do robô, no topo da conversa do Instagram (no WhatsApp, no menu de três pontos), põe a pessoa em um fluxo que está no ar. Só aparecem os fluxos em que o administrador marcou “A equipe pode iniciar este fluxo pela conversa”, no começo do fluxo. Serve para quem escreveu algo que nenhum começo reconhece. O fluxo lê a última mensagem da pessoa, e vale até 24 horas depois dela. Quem pediu para sair, ou já está em um fluxo, não recebe.
- **Chamar atendente** avisa a equipe e para o robô por 24 horas. Com **Deixar os botões funcionando até a equipe responder** marcado, ele só avisa: quem toca em um botão continua o fluxo, e o que a pessoa escreve fica com a equipe. Quando alguém da equipe responde, o robô para como sempre.
- **Retomada:** a Pergunta aceita até 4 variações de texto, sorteadas por pessoa. Em fluxo com o Agente de IA, a que vem de uma saída “Não respondeu” também pode ser escrita pela IA a partir da conversa, com o texto do bloco de reserva. Cada uma usa créditos da IA.
- **Lembrete não sai de madrugada:** prazo de pergunta (ou de chegada no WhatsApp) que vence entre 21h e 8h, horário de Brasília, espera até as 8h. Se até lá as 24 horas da pessoa já tiverem fechado, sai na noite anterior, antes das 21h.
- **Mensagem sem conteúdo** do Instagram é ignorada, e compartilhar um post ou marcar a conta em um story no meio de uma pergunta não conta como resposta: o fluxo continua esperando.
- **Fila de envio:** se a Zernio recusar por excesso de mensagens, o robô espera a vez e manda depois, na ordem do fluxo e sem repetir.
- **Em quais posts:** o começo por comentário vale para todos os posts ou só para os marcados (lista com foto, inclusive os antigos). O anúncio feito a partir de um post marcado também conta. Fluxo com o post marcado ganha do que vale para todos.
- **Responder comentário:** até 3 textos; o robô sorteia um para cada pessoa.
- **Condição "Segue a conta" (Instagram):** separa quem segue de quem não segue, com consulta na hora. O Instagram só informa isso de quem já respondeu no Direct, então a condição vem depois de uma mensagem com botão. Sem saber, ou se a consulta falhar, a pessoa vale como quem segue. No Testar, uma caixa diz se a pessoa segue.
- **Áudio ou foto no lugar da resposta:** o robô escreve "Não consigo ouvir áudio nem ver foto por aqui. Pode escrever?" e continua esperando. Na segunda vez seguida, passa a conversa para a equipe. No fluxo com o Agente de IA, vale para vídeo e para áudio que não deu para ouvir. Vale nas perguntas com opções ou com a resposta guardada; pergunta que pede uma foto para a equipe não muda.
- **PARAR** ou **SAIR** tira a pessoa de todos os fluxos; **VOLTAR** traz de volta.
- **Resultados:** entradas, leads, mensagens e quantas pessoas passaram em cada bloco.
- **Telefone digitado:** se o número já é de outro card, ou de um contato excluído, esse outro contato não muda. Quem digitou ganha o próprio card, com o número em **Respostas** ("Telefone informado") e o aviso para confirmar com a pessoa. O mesmo vale quando o número é diferente do que já está no card.
- Quem já está no CRM (pela conversa ou pelo número do próprio WhatsApp) não muda de etapa nem de responsável: ganha a origem, as etiquetas e a conversa do Direct. O bloco tem a opção de mover para a etapa escolhida.
- **Um card, duas conversas:** se a pessoa do Instagram escreve no WhatsApp com o mesmo telefone, a conversa entra no mesmo card, com os botões **Abrir Direct** e **Abrir WhatsApp**.
- Lead que nasceu no Instagram não gera evento de conversão para a Meta.

### Mensagem no privado e a janela de 24 horas

Quem monta o fluxo escolhe só **Mensagem no privado**; o CRM se adapta ao momento da conversa e mostra o que vai fazer:

| Momento | O que acontece |
|---|---|
| A pessoa só comentou | Sai como a única resposta que o Instagram permite; mídia não vai; o fluxo espera ela responder |
| Respondeu há menos de 24 horas | Sai normalmente |
| Passaram 24 horas | Não sai. Se o bloco só é alcançado assim, publicar é impedido e o editor oferece trocar por um modelo |

**Modelo do WhatsApp** é a outra forma de enviar: um modelo aprovado pela Meta, que sai a qualquer hora para o telefone que o fluxo guardou. Cada variável vem do nome, de uma resposta guardada ou de um texto fixo. Antes de enviar, o servidor confere quem pediu para sair e a lista de bloqueio.

- **Limites:** 3 modelos em 24 horas por pessoa e por telefone; até 2 telefones diferentes por pessoa em 30 dias; 1.500 modelos em 24 horas no total. O que passa do limite não sai e aparece como falha nos resultados.
- **O que a pessoa escreve:** do nome vai só o primeiro; nome com link, telefone ou sem letras vira "cliente". Resposta escrita com link ou com mais de 60 letras não sai em modelo.

### Opções para a pessoa tocar

| Canal | Como aparece |
|---|---|
| WhatsApp, até 3 opções | Botões |
| WhatsApp, de 4 a 10 | Lista, aberta pelo botão **Ver opções** |
| WhatsApp, um link sozinho | Botão que abre o link |
| WhatsApp, link junto de opções | O link vai escrito no texto: o WhatsApp não mistura os dois |
| Instagram | Até 3 botões (links inclusive) ou até 13 respostas rápidas |

- O editor numera as opções e mostra a prévia de como chegam em cada canal.
- **Cada opção pode ir para um bloco diferente.** Quem escreve outra coisa segue por "Outra resposta".
- Além do toque, vale escrever o número da posição, o nome ou parte do nome da opção.
- **Link para o WhatsApp:** uma opção com link `https://wa.me/<número>?text=<frase>` leva a pessoa do Instagram ao número oficial com a frase pronta. Um fluxo do WhatsApp que começa por essa frase continua a conversa.
- **Botão de um fluxo que saiu do ar:** quem toca é atendido pelo fluxo no ar que o substituiu na mesma conta (o que começa com as mesmas palavras ou o mesmo anúncio). Sem substituto, ou se a pessoa já tem data marcada ou já comprou, a equipe é avisada com o nome do botão. Com a equipe na conversa, o robô continua quieto.

### Respostas no card

O que a pessoa responde em **Guardar resposta** aparece no card do lead, na seção **Respostas**, com o nome que o campo recebeu. Quem toca em uma opção ou escreve o número dela fica com o nome da opção. Só entram as respostas guardadas antes do bloco de lead; o editor avisa quando uma ficou depois.

### Modelos do WhatsApp (aba Modelos)

- **Para aprovar** (rascunhos e em análise), **Aprovados**, **Recusados** (com o motivo) e **Biblioteca da Meta** (42 textos em português; o texto é fixo, só muda o destino dos botões).
- O editor de modelo tem título, mensagem com variáveis e exemplos, rodapé e até 3 botões, com prévia. Confere as regras da Meta antes de enviar.
- Um modelo recusado pode ser recomeçado com outro nome.
- Só modelo aprovado, sem imagem no topo e sem variável fora do texto principal, pode ir em um fluxo.

## Notificações push

- Avisa quando um lead escreve no WhatsApp, mesmo com o CRM fechado. Cada pessoa liga em cada aparelho.
- O app é instalável (PWA). No iPhone, o push só funciona com o app instalado na Tela de Início (iOS 16.4 ou mais novo).
- Tocar na notificação abre a conversa. Telefones na lista de bloqueio não geram aviso.

Limites: só mensagem recebida de WhatsApp gera aviso, e todos os aparelhos de quem vê o WhatsApp recebem tudo (sem filtro por responsável).

## Assistente de IA (MCP) (Integrações, `/settings`)

Conecta um assistente, como o Claude, ao CRM com o login de cada pessoa. O painel mostra:

- O **endereço** para colar no aplicativo de IA e o passo a passo para conectar.
- Três chaves, só do administrador: **Assistente ligado** (desligada, tudo para na hora, inclusive a consulta), **Pode alterar dados** (mover e etiquetar leads, organizar pipelines, etapas e etiquetas, montar fluxos e modelos em rascunho, tirar um fluxo do ar) e **Pode enviar e publicar** (mandar mensagem a um lead, pôr um fluxo no ar, mandar um modelo à Meta; nasce desligada e pede confirmação para ligar).
- A lista do que o assistente consulta, altera e envia, com o estado de cada grupo.
- Os **aplicativos conectados** com o login da pessoa, com o botão Desconectar. Cada um vê só os seus.

O assistente nunca exclui nada e nunca passa do que o login da pessoa permite. Detalhes em [`mcp.md`](mcp.md).

## Excluir leads e lista de bloqueio

O administrador exclui leads na página **Contatos** (marque os contatos e use **Excluir**). Como a conversa continua existindo na Zernio, o telefone de cada lead excluído entra numa **lista de bloqueio**, que:

- impede que o lead seja recriado: o banco ignora qualquer criação de lead com telefone bloqueado, por qualquer caminho (sincronização de conversas, formulário da Meta), sem erro e sem afetar o resto do lote;
- esconde a conversa na lista de Conversas;
- silencia as notificações push desse telefone.

Limites: a conversa continua na Zernio (o CRM só a esconde, e quem abrir o endereço direto dela ainda consegue vê-la). Não há tela para gerenciar a lista: para voltar a aceitar um telefone, é preciso apagar a linha dele em `lead_blocklist` no banco.

## Tempo real

- Mudanças em leads, notas, eventos, etapas e etiquetas chegam na hora a toda a equipe (Supabase Realtime, com as regras de acesso valendo).
- A conversa aberta atualiza a cada 5 segundos e a lista de conversas a cada 10. Lead novo aparece no Pipeline em cerca de 10 segundos.
- As sincronizações com a Zernio rodam enquanto alguém está com o CRM aberto.

## Menu e telas

- **Computador:** barra no topo, igual em todas as páginas.
- **Celular:** barra inferior com Conversas, Pipeline, Dashboard e "Mais".
- Tema claro e escuro, área segura do iPhone tratada e telefone no formato brasileiro.
