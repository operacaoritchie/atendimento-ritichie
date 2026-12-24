# Zerncrm: o que o sistema faz

Atualizado em 21/12/2026. Descreve cada parte do sistema como está em `main`. Para a parte técnica (banco, rotas, segurança, instalação), veja [`arquitetura.md`](arquitetura.md).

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
- **Painel do lead:** barra de etapas no topo (tocar move o lead), valor, motivo, data marcada, próxima ação, etiquetas, notas, jornada e os eventos enviados à Meta.
- Mover para uma etapa de ganho ou perda pede o motivo (e o valor, no ganho). Cada coluna soma o valor dos negócios.
- **Filtros:** busca, responsável, etiqueta, campanha, aguardando resposta, ação atrasada e janela grátis.
- **Radar:** selo "Espera há…" (a última mensagem é do lead; aparece com 1 h e fica crítico com 24 h) e "Esfriando…" (a última é nossa; aparece com 2 dias e fica crítico com 7), com uma faixa de contadores que funciona como filtro.

## Contatos (`/contatos`)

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
- **Números:** leads novos, matrículas em R$, em negociação, ticket médio e conversão.
- **Funil:** quantos leads chegaram a cada etapa, e o tempo médio e mediano em cada uma.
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

- **Fluxos:** respostas automáticas montadas com blocos, no Instagram e no WhatsApp. **Criar fluxo** pergunta o nome, o modelo de partida (captura de telefone, enviar link, em branco), quando começa e o que acontece no funil.
- **Editor:** os blocos são arrastados para o quadro (no celular, tocados em **+ Bloco**) e ligados pela bolinha dourada. O desenho se salva sozinho; se o fluxo mudar em outra janela, o editor avisa em vez de gravar por cima.
- **Blocos:** Mensagem, Pergunta, Guardar resposta, Condição, Esperar, Etiqueta, Chamar atendente, Lead no Zerncrm, Responder comentário, Teste A/B, Ir para outro fluxo, Chamar outro sistema e Parar de receber.
- **Começos:** palavra em comentário, palavra na live, palavra na mensagem, primeira mensagem ou qualquer mensagem.
- **Testar** conversa com o desenho da tela, sem enviar nem gravar nada.
- **Publicar** confere o fluxo antes: erro impede, aviso só alerta. Quem está no meio termina na versão em que começou.
- **Atendente e robô:** quando alguém da equipe responde pelo CRM, os fluxos param naquela conversa por 24 horas. O botão **Devolver ao robô**, na conversa, desfaz.
- Quem só comentou recebe uma única mensagem no Direct até responder (regra do Instagram). Fora da janela de 24 horas, as mensagens livres não saem.
- **PARAR** ou **SAIR** tira a pessoa de todos os fluxos; **VOLTAR** traz de volta.
- **Resultados:** entradas, leads, mensagens e quantas pessoas passaram em cada bloco.
- Quem já está no CRM (pela conversa ou pelo telefone) não muda de etapa nem de responsável: ganha a origem, as etiquetas e a conversa do Direct. O bloco tem a opção de mover para a etapa escolhida.
- **Um card, duas conversas:** se a pessoa do Instagram escreve no WhatsApp com o mesmo telefone, a conversa entra no mesmo card, com os botões **Abrir Direct** e **Abrir WhatsApp**.
- Lead que nasceu no Instagram não gera evento de conversão para a Meta.

## Notificações push

- Avisa quando um lead escreve no WhatsApp, mesmo com o CRM fechado. Cada pessoa liga em cada aparelho.
- O app é instalável (PWA). No iPhone, o push só funciona com o app instalado na Tela de Início (iOS 16.4 ou mais novo).
- Tocar na notificação abre a conversa. Telefones na lista de bloqueio não geram aviso.

Limites: só mensagem recebida de WhatsApp gera aviso, e todos os aparelhos de quem vê o WhatsApp recebem tudo (sem filtro por responsável).

## Assistente de IA (MCP) (Integrações, `/settings`)

Conecta um assistente, como o Claude, ao CRM com o login de cada pessoa. O painel mostra:

- O **endereço** para colar no aplicativo de IA e o passo a passo para conectar.
- Três chaves, só do administrador: **Assistente ligado** (desligada, tudo para na hora, inclusive a consulta), **Pode alterar dados** (mover leads, etiquetar, criar e renomear pipelines, etapas e etiquetas) e **Pode enviar mensagens aos leads** (nasce desligada e pede confirmação para ligar).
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
