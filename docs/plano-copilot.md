# Plano: Copilot de agendamento (melhoria futura)

Registrado em 04/12/2026, na versão 0.47.0. **Situação: modo assistido em construção** (etapa 1).

## Andamento

| Data | Feito |
|---|---|
| 04/12 | Decidido começar pelo **modo assistido**. |
| 04/12 | **Leitor de intenção** na extensão (`intentOf`, em `core.js`), sem IA e sem custo: agendar, remarcar ou cancelar, com negação ("não quero cancelar"), dia (hoje, amanhã, dia da semana, dd/mm, "dia 15", "semana que vem"), período e hora. Testes em `test/copilot-intencao.test.ts`. |
| 04/12 | **Sonda do SDK** no painel da conversa (`sondarSdk`, em `app.js`): mostra no console só os nomes das funções do SDK e dos campos da conversa aberta, nunca os valores. Serve para descobrir se a extensão consegue ler as mensagens. |
| 04/12 | **Resultado da sonda** (0.47.2, instância de apresentação): o SDK tem `chats.getMessages` e `chats.getMessage`, além de `chats.sendMessage`, `runAutomation`, `bus` e `channel` (eventos). A conversa aberta traz `id`, `contact {id, name, phone, email}`, `lastMessageAt`, `queueId`, `status` e `unread`. **A extensão consegue ler as mensagens: o modo assistido é viável.** Falta saber o formato de cada mensagem (quem enviou e onde está o texto). |
| 04/12 | **Sonda das mensagens** (0.47.3): chama `chats.getMessages` e manda só os nomes e tipos dos campos de uma mensagem, mais os valores de código dos campos que dizem quem enviou (ex.: `fromMe: true/false`). Nunca o texto. |
| 04/12 | **Formato das mensagens** (sonda 0.47.3): `getMessages(id)` devolve uma lista; o texto está em `text` (áudio em `transcription`), quem enviou em `direction` (`in` = paciente, `out` = clínica, `alert` = aviso do sistema), a hora em `at`, e `deleted` marca as apagadas. |
| 04/12 | **Sugestão no painel** (0.48.0): com a opção `copilot` = "sim" na configuração da instalação, o painel lê a última fala do paciente (as mensagens `in` depois da última resposta da clínica, até 3) e mostra uma faixa: "O paciente quer remarcar · qui, 10/12 · à tarde", com o botão para a aba certa (Consultas para remarcar e cancelar, Agendar para agendar). "Dispensar" esconde a sugestão daquela fala. O texto da conversa não sai do navegador. |
| 04/12 | **Ligar pelo Conector** (0.48.1): a Kentro só lê os campos de configuração do manifest na instalação, e o campo `copilot` não apareceu. O copilot passou a ser uma opção da clínica na página de implantação (Recursos → Copilot de agendamento), gravada em `tenants.copilot` (migração 023) e entregue à extensão em `/v1/capacidades`. O campo saiu do manifest. |
| 04/12 | **Testado na instância de apresentação** (0.48.1): copilot ligado pela implantação, mensagem de paciente na conversa de teste, a faixa apareceu no painel do ClinFy. **Modo assistido, primeira parte, funcionando.** |
| 04/12 | **Pedido levado à aba Agendar** (0.48.2): ao seguir a faixa, a aba Agendar mostra "Pedido do paciente: qui, 10/12 · à tarde". Escolhido o profissional, o dia pedido abre sozinho (ou o próximo com agenda, com aviso) e os horários que combinam com a hora (até 1 h de diferença) ou o período ficam destacados. Na remarcação vale o mesmo, e em Consultas a consulta do dia pedido fica marcada. "Ignorar" tira os destaques. Nada é escolhido nem gravado sozinho. |
| 04/12 | **Painel ao vivo e mais frases** (0.48.3): com o painel aberto e a página visível, o ClinFy confere a conversa a cada 15 s (tudo no navegador); a faixa aparece quando o paciente escreve e some quando a clínica responde. Seguida ou dispensada, a mesma fala não volta. O leitor passou a entender "não vou conseguir ir", "desistir da consulta", "não preciso mais da consulta", "passar/adiantar/transferir a consulta" e "mudar minha consulta". |
| 04/12 | **Testado na instância de apresentação** (0.48.3): com o painel aberto, a faixa apareceu sozinha quando o paciente escreveu. **Modo assistido completo.** |
| 04/12 | **Medição do uso** (0.48.4): a extensão avisa o Conector (`POST /v1/copilot/evento`) quando mostra uma sugestão e quando o atendente a segue ou dispensa, só com a ação e a intenção (`copilot:<acao>:<intencao>` na contagem diária, nunca o texto). A aba Uso da implantação ganhou o quadro "Copilot de agendamento": taxa de sugestões seguidas e divisão por intenção. Esses avisos ficam fora da base da taxa de falhas do ERP. |
| 04/12 | **Modo automático adiado** por decisão do produto: primeiro o assistido em clínica real, com os números da medição. |
| — | **Próximo:** ligar o copilot numa clínica real, acompanhar a taxa de sugestões seguidas e juntar frases que ele não entendeu. |

## Objetivo

Quando o paciente escreve no WhatsApp que quer **agendar, remarcar ou cancelar**, o ClinFy resolve o pedido sozinho ou deixa tudo pronto para o atendente. É uma opção que o **administrador liga por clínica**, e fica desligada por padrão.

## Dá para fazer?

**Sim**, mas o "automático" não pode morar na extensão.

| Onde | O que consegue | Serve para o copilot? |
|---|---|---|
| **Extensão ClinFy** (painel da conversa) | Só roda com o painel aberto e só vê a conversa selecionada (`omniChatSelected`). Não recebe as mensagens novas em segundo plano. | Serve para o **modo assistido**: o atendente abre a conversa e o ClinFy já sugere a ação. |
| **Fluxos da Kentro** (URA e automações) + **Conector** | Rodam em qualquer conversa, a qualquer hora, sem atendente. Já fazem isso na confirmação de véspera: a URA de resposta chama o Conector com a chave da automação e grava a resposta do paciente no ERP. | Serve para o **modo automático**. |

O caminho é o mesmo da confirmação D-1 (`automations/confirmacao-d1/`): a Kentro conversa com o paciente, e o Conector decide e grava no ERP.

## Os dois modos

### Modo 1: assistido (primeiro passo, baixo risco)

1. O atendente abre a conversa, e o ClinFy lê as últimas mensagens do paciente.
2. Ele identifica a intenção ("quero remarcar para quinta à tarde") e abre a aba certa já preenchida: paciente achado pelo telefone, a consulta dele e os horários livres próximos do que ele pediu.
3. **O atendente confirma com um clique.** Nada é gravado sem ele.

Ganho: menos cliques e menos procura. Não muda quem decide.

### Modo 2: automático (autoatendimento)

1. O paciente escreve. Um fluxo da Kentro manda a mensagem ao Conector.
2. O Conector identifica a intenção e o paciente (pelo telefone da conversa).
3. O fluxo responde com opções fechadas, por exemplo: "Tenho quinta às 09:00 ou às 10:30. Responda 1 ou 2."
4. **O paciente confirma** ("Responda 1 para confirmar o cancelamento"). Só então o Conector grava no ERP.
5. Em qualquer dúvida, o fluxo transfere para um atendente, com o resumo do pedido.

## Como reconhecer o pedido

- **Palavras-chave** ("agendar", "remarcar", "cancelar") são simples, mas erram fácil. Por exemplo, "não quero cancelar" seria lido como pedido de cancelamento, e "pode ser semana que vem de manhã?" não tem palavra-chave nenhuma.
- **Recomendado: um modelo de linguagem (IA)** que classifica a intenção e extrai data, período e profissional. Ele devolve só um resultado estruturado, por exemplo `{intencao: "remarcar", quando: "quinta à tarde"}`. Quem consulta a agenda e grava continua sendo o Conector, com as regras atuais.
- **Custo:** uma chamada curta por mensagem que chega com pedido. Por isso, só passam pela IA as mensagens do horário e das filas que o administrador escolher.

## Regras de segurança (obrigatórias)

1. **Nada é gravado sem a confirmação explícita** do paciente (modo 2) ou do atendente (modo 1).
2. **Cancelar** pede confirmação dupla e nunca vale para consulta de hoje: essa vai para um atendente.
3. **Paciente pelo telefone da conversa.** Se o telefone tiver mais de um paciente (mãe e filho), o fluxo pergunta de quem é a consulta ou transfere.
4. **O horário é conferido de novo antes de gravar** (P5: a Asa não trava horário), com chave de idempotência, como já é hoje.
5. **Transferência para humano** sempre disponível ("falar com atendente") e automática quando a IA não tiver certeza.
6. **LGPD:** a mensagem vai à IA só com o necessário, sem CPF, e não fica guardada. As métricas contam ações, não textos.
7. **Modo teste**, como na D-1: começa só com os telefones de quem testa.

## Opções na implantação (por clínica)

- Copilot: desligado / assistido / automático.
- Ações liberadas: agendar, remarcar e cancelar, cada uma separada.
- Filas e horários em que o automático atende.
- Para onde transferir (fila ou grupo).
- Modo teste, com os telefones liberados.

## Etapas sugeridas

| Etapa | Entrega | Depende de |
|---|---|---|
| 1 | Modo assistido na extensão: ler a conversa, sugerir a ação e preencher a aba | Ler as mensagens da conversa pelo SDK da Kentro (a confirmar) |
| 2 | Rota do Conector para o fluxo: intenção, paciente e horários sugeridos, sem gravar | Escolha do modelo de IA e do custo |
| 3 | Fluxo da Kentro de autoatendimento, só para **remarcar** (o caso mais comum), em modo teste numa clínica | Etapa 2, template e fila |
| 4 | Agendar e cancelar no automático; painel com o que o copilot fez | Resultado da etapa 3 |

## Para o modo automático: assistente de IA da própria Kentro

A Kentro tem **assistentes de IA com funções**: a IA conversa com o paciente e chama automações que fazem chamadas HTTP. Isso já foi montado como estrutura, sem teste real, num projeto à parte, para uma clínica na Clinicorp. No modo automático do ClinFy, as funções da assistente podem chamar o **Conector** em vez de cada ERP, e assim valem para todos os ERPs que o ClinFy já atende.

## Perguntas em aberto

- O SDK da Kentro deixa a extensão ler as mensagens da conversa selecionada? Ele já entrega contato e chat; falta confirmar o histórico.
- Uma automação da Kentro pode ser disparada por **mensagem recebida** numa fila, ou só por agenda e URA? Se só por URA, o autoatendimento entra como opção do menu de entrada da clínica.
- Qual IA usar e quem paga o custo (incluído no ClinFy ou cobrado à parte)?
