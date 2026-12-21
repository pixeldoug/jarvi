# Google Calendar na Jarvi

## Contas e tarefas

Cada conexão usa a agenda principal de uma conta Google. O usuário pode importar
de várias contas ao mesmo tempo. A agenda escolhida em **Tarefas na agenda**
recebe as tarefas elegíveis ainda sem vínculo. Adicionar uma conta mantém a
escolha anterior e habilita a importação da nova conta.

- A primeira conexão habilita os dois sentidos. Só uma conexão por usuário pode
  exportar. Trocar o destino pausa as atualizações da anterior e preserva os
  eventos já enviados. Para sincronizá-los de novo, reative a conta de origem.
- `calendar_export` aceita um booleano na criação e na edição da tarefa. O valor
  inicial é `true`. Omitir o campo na edição preserva a escolha. A recorrência
  copia a preferência. A importação de um evento nunca gera outra exportação.
- Desmarcar a opção individual remove o evento criado pela Jarvi na próxima
  exportação bem-sucedida da conta de origem. A tarefa permanece na Jarvi.
- Desconectar encerra a sincronização da conta selecionada, remove as tarefas
  abertas importadas dela e mantém o histórico e os vínculos de exportação.
  Os eventos ficam no Google. Nenhuma outra conta assume o envio automaticamente.

## Clientes e sincronização

`GET /api/google-calendar/status` retorna `accounts` e os campos antigos de
resumo. `configured` indica se o servidor oferece a integração e
`taskExportActive` indica se há uma conta com exportação habilitada e sem
pedido de reconexão. O controle da tarefa reflete a preferência individual.
Mostre o controle somente quando `configured` for `true` e `taskExportActive`
for um booleano. Servidores antigos omitem esse campo e ignoram a preferência.
Se o envio estiver pausado, explique quando a preferência terá efeito.

Para adicionar outra conta, use `GET /api/google-calendar/connect?intent=add`.
Se um cliente antigo omitir tanto a intenção quanto o identificador, a
autorização fica vinculada à conta exibida no resumo, caso exista.
Ao receber uma autorização iniciada pelo backend anterior à migração, o novo
backend pede que o usuário reinicie o fluxo. Esse pedido antigo não identifica
a conta a reconectar. As conexões já salvas continuam válidas.

Envie `connectionId` e `connectedAt` da conta selecionada ao ajustar
preferências, reconectar, sincronizar manualmente ou desconectar. Se a escolha
for ambígua ou estiver desatualizada, o cliente deve atualizar o status após um
`409 GOOGLE_CALENDAR_CONNECTION_CHANGED`. Ao sair da fila, a sincronização
manual verifica novamente a versão da autorização. Uma reconexão ou remoção
durante a espera também devolve esse `409`. A sincronização automática com
`auto: true` sem identificador percorre todas as conexões.

O par `(user_id, connection_id)` delimita credenciais, cursores, canais, cotas,
tentativas e eventos. IDs de evento iguais em contas diferentes são independentes.
O vínculo de saída é único por tarefa. Uma resposta incerta do Google mantém
a reserva na conta original até a reconciliação. O identificador do evento
é determinístico para que uma nova tentativa possa recuperar o vínculo.
O valor de `fingerprint` fica nulo durante uma inclusão ou exclusão incerta.
`export_state` distingue uma remoção iniciada pela Jarvi (`deleting`) de uma
remoção local já confirmada (`removed`). Se a resposta do `DELETE` ou sua
confirmação local se perder, o próximo ciclo consulta o evento. Se ele estiver
cancelado ou ausente, o vínculo preserva o cancelamento mesmo ao desfazer a
exclusão da tarefa. A Jarvi não consegue distinguir esse caso de uma exclusão
manual no Google. Se o evento ainda existir, a sincronização pode prosseguir.

Com a remoção confirmada (`removed`), a reserva pode
aguardar a reabertura ou o reagendamento da tarefa sem consultar o Google a
cada rodada. Quando o Google já esqueceu o evento, a Jarvi registra a
reinserção pendente (`reinserting`) na mesma conta. Se a tentativa for
interrompida antes do envio ou recusada, a reserva volta a `removed`.
O mesmo vale se o Google esquecer o ID entre a consulta e a reativação
e responder `404` ou `410` ao `PATCH` de confirmação.
Se a resposta se perder, a Jarvi consulta o ID original antes de tentar de
novo e respeita um cancelamento feito no Google.
Se o primeiro envio recebe `409`, o estado `conflict` registra
que aquele ID já existia e permite repetir a consulta se ela falhar.
Se a primeira resposta se perdeu e a nova tentativa recebe `409`, a Jarvi
registra `verifying` antes da consulta. Se ela falhar, a próxima rodada
consulta o mesmo ID na conta original. Um cancelamento ou desaparecimento
do evento depois desse conflito preserva a exclusão manual feita no Google.
Restaurar um evento cancelado exige que a tarefa continue aberta, com data
atual ou futura, mesmo horário e a preferência habilitada.

### Desfazer a exclusão de uma tarefa

`DELETE /api/tasks/:id?undo=1` devolve um `receipt` de uso único, válido por
30 segundos para a mesma tarefa e o mesmo usuário. Guarde-o em memória e
envie-o no corpo de `POST /api/tasks/:id/restore`. Vale o horário de chegada
ao serviço de restauração. O processo protege o pedido enquanto aguarda a
primeira gravação. A partir dela, a reserva fica visível para as outras
réplicas e expira dez minutos após o prazo original. Novas tentativas só
são aceitas dentro dos 30 segundos.

Durante esses 30 segundos, a tarefa sai da Jarvi e o evento continua no Google.
Um lembrete do Google pode tocar nesse intervalo. A sincronização manual
e a automática respeitam o mesmo prazo. Se outra réplica iniciar a remoção
antes de enxergar a reserva, o pedido que chegou a tempo ainda pode restaurar
a tarefa. A sincronização recupera o evento na conta original quando a remoção
pela Jarvi foi confirmada. Se o resultado for incerto e o evento estiver ausente
ou cancelado, a Jarvi preserva o cancelamento para respeitar exclusões manuais.
Se uma remoção anterior do evento já estiver em andamento, a exclusão da
tarefa aguarda o fim dessa operação antes de iniciar os 30 segundos.

Desfazer mantém o ID da tarefa e restaura as subtarefas, o histórico de descrição
e os lembretes elegíveis. Cada lembrete recebe um ID novo. Horários futuros
permanecem inalterados. Para uma recorrência vencida, a Jarvi calcula a próxima
ocorrência no fuso atual do usuário. Lembretes avulsos vencidos ficam de fora.
Antes de enviar uma mensagem ou iniciar uma ligação, o agendador confere se o
lembrete selecionado ainda está ativo.

A cada dois segundos, o agendador consulta os recibos vencidos e solicita
uma exportação na conta de origem se ela continuar ativa para envios. O
prazo persiste no banco e sobrevive a reinícios. Antes de excluir, a Jarvi
verifica novamente a tarefa, a conexão e o prazo. Filas, cotas ou falhas
podem atrasar a remoção. A sincronização periódica retoma o trabalho pendente.
Desativar o envio na tarefa ou tirar seu horário não gera esse prazo.

Trate o recibo como uma string opaca. O servidor pode compactá-lo para
respeitar o limite de 75 MiB do JSON de restauração. Se o pedido ainda
exceder o limite, a exclusão é revertida com `413 UNDO_RECEIPT_TOO_LARGE`.

O ID da tarefa, o vínculo e a eventual vaga no Grátis voltam na mesma transação.
Somente uma vaga efetivamente devolvida no mês atual precisa ser reservada de
novo. Se outra tarefa já a ocupou, a API pode responder `403 plan_limit_reached`.
Se a agenda de origem já apagou o evento, a reserva continua nessa agenda.
Para tarefas importadas, a fila da conta de origem consulta o evento de novo,
mesmo se o cursor já avançou. Se a importação foi desativada ou a conexão
estiver indisponível, restaurar um espelho aberto retorna `409`.
Um erro ao restaurar nunca deve levar a outra tentativa via criação de tarefa.

Sem `undo=1`, a exclusão mantém a resposta `204`, exceto para tarefas com
`calendar_export=false`. Nesse caso a API mantém a tarefa e responde
`409 TASK_UNDO_REQUIRED` para impedir que um cliente antigo a recrie com a
sincronização ligada. Clientes novos usam a recriação antiga apenas se a
tarefa não traz `calendar_export` e a exclusão não devolve `receipt`.

## Migração

A inicialização executa `migrateCalendars` em SQLite e PostgreSQL. Ela copia a
conexão antiga e os vínculos para `legacy` dentro de cada usuário, mantendo os
tokens cifrados, as opções e o progresso da fila. A chave de criptografia
existente deve ser preservada. Uma falha durante a cópia ou a criação dos
índices reverte a transação. Conflitos de unicidade exigem revisão dos dados.

### Recuperação sem identidade anterior

Uma conexão antiga sem e-mail ou um histórico sem conexão não identifica a
conta original. A migração reserva os vínculos desconectados com a chave
`unidentified` por usuário. Se uma autorização do Google não corresponder
a nenhuma conta conhecida, `POST /api/google-calendar/complete` responde
`409 GOOGLE_CALENDAR_RECOVERY_REQUIRED` nesses casos. Nenhuma autorização
nova é gravada antes da escolha.

Mostre o endereço verificado ao usuário. Só após confirmação explícita,
repita `/complete` com o novo `handoff` em memória e `recovery` igual a
`recover` para reutilizar os vínculos. A opção `separate` cria uma conexão
independente e mantém o histórico reservado. Essa opção só existe ao adicionar
uma conta. Uma reconexão direcionada exige a conta original. Cancelar descarta
a autorização pendente. Se a resposta falhar, consulte `/status` antes de
oferecer uma nova tentativa. Se a conta já estiver conectada, mostre-a sem
repetir a confirmação. O prazo original (`expiresAt`, em milissegundos desde
a época Unix) permanece o mesmo. Uma mudança no vínculo invalida a decisão.

### Implantação

Em uma futura implantação, faça backup e interrompa os processos antigos da API
e da sincronização antes da migração. Eles consultam as tabelas usando apenas
`user_id` e podem afetar outras contas se coexistirem com a nova versão.
Valide a migração e inicie o novo backend antes de disponibilizar os clientes
com as novas opções. Uma reversão para o esquema antigo exige restauração ou
uma migração específica para reconciliar as contas adicionadas.
