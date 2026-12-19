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
resumo. Envie `connectionId` e `connectedAt` da conta selecionada ao ajustar
preferências, reconectar, sincronizar manualmente ou desconectar. Se a escolha
for ambígua ou estiver desatualizada, o cliente deve atualizar o status após um
`409 GOOGLE_CALENDAR_CONNECTION_CHANGED`. A sincronização automática com
`auto: true` sem identificador percorre todas as conexões.

O par `(user_id, connection_id)` delimita credenciais, cursores, canais, cotas,
tentativas e eventos. IDs de evento iguais em contas diferentes são independentes.
O vínculo de saída é único por tarefa. Uma resposta incerta do Google mantém
a reserva na conta original até a reconciliação. O identificador do evento
é determinístico para que uma nova tentativa possa recuperar o vínculo.

## Migração

A inicialização executa `migrateCalendars` em SQLite e PostgreSQL. Ela copia a
conexão antiga e os vínculos para `legacy` dentro de cada usuário, mantendo os
tokens cifrados, as opções e o progresso da fila. A chave de criptografia
existente deve ser preservada. Uma falha durante a cópia ou a criação dos
índices reverte a transação. Conflitos de unicidade exigem revisão dos dados.

Em uma futura implantação, faça backup e interrompa os processos antigos da API
e da sincronização antes da migração. Eles consultam as tabelas usando apenas
`user_id` e podem afetar outras contas se coexistirem com a nova versão.
Valide a migração e inicie o novo backend antes de disponibilizar os clientes
com as novas opções. Uma reversão para o esquema antigo exige restauração ou
uma migração específica para reconciliar as contas adicionadas.
