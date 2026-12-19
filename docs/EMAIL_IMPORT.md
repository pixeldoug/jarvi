# E-mail para tarefas na Jarvi

Implementação local no backend e na web. Ambos os provedores ficam indisponíveis para novas conexões sem configuração própria. O trabalho foi validado com dados sintéticos, sem credenciais, concessões OAuth, caixas reais ou alterações de ambiente hospedado.

## O que a pessoa vê

1. Em **Apps**, abrir Gmail ou Outlook Mail. A tela explica os dados consultados e o armazenamento de acesso. A pessoa escolhe **Autorizar leitura** e dá consentimento na página do provedor.
2. Na mesma aba, a Jarvi finaliza a conexão com a sessão que iniciou o pedido. Conectar consulta a identidade da conta. Abrir a tela ou voltar da autorização não lista mensagens.
3. Em **Gerenciar**, escolher **Consultar assuntos**. A prévia traz até dez assuntos da caixa de entrada da conta selecionada. Assuntos vazios e mensagens já importadas são omitidos. Pode haver várias contas de cada provedor.
4. Editar o título e escolher **Criar tarefa** para cada item desejado. O título inicial é o assunto normalizado, limitado a 200 unidades UTF-16. A tarefa fica sem data, descrição, categoria ou lembrete. A cota mensal comum de tarefas se aplica. A lista web indica a origem e permite filtrar por provedor.
5. **Desconectar** pede confirmação na mesma tela. Apaga o acesso local daquela conexão, cancela a autorização pendente daquele usuário e provedor e mantém as tarefas. Para retirar a concessão também no provedor, usar os controles de acesso da conta Google ou Microsoft. A Jarvi não tenta revogar o projeto inteiro.

O escopo inicial é a revisão manual na web, inclusive em tela estreita. O app nativo continua sem a conexão. Não há monitoramento, paginação, busca, análise de corpo, classificação por IA, envio, resposta, alteração, marcação como lida ou leitura de anexos. Um pedido que aparece só no corpo não será detectado. O chat orienta a abrir Apps para as novas contas.

## Diferenças entre provedores

| | Gmail | Outlook Mail |
|---|---|---|
| Permissão de correio | `https://www.googleapis.com/auth/gmail.metadata` | `https://graph.microsoft.com/Mail.ReadBasic` delegado |
| Identificação | `users/me/profile` retorna o endereço com o mesmo escopo. O endereço normalizado identifica a conta. Uma renomeação pode exigir desconexão e novo vínculo. | `openid email` para o [UserInfo do Microsoft Graph](https://learn.microsoft.com/en-us/entra/identity-platform/userinfo). O identificador é `sub`. Se faltar endereço, a interface mostra um identificador local. |
| Conexão persistente | `access_type=offline`, sem agregar permissões concedidas a outros recursos | `offline_access` no [fluxo de código da Microsoft](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow) |
| Consulta | [Listar IDs](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list) com `labelIds=INBOX`, sem `q`, incompatível com esse escopo. Até dez [leituras de metadados](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get) com `metadataHeaders=Subject`. | [Listar mensagens](https://learn.microsoft.com/en-us/graph/api/user-list-messages?view=graph-rest-1.0) em `/me/mailFolders/inbox/messages` com `$select=id,subject`, ordem decrescente de recebimento e [IDs imutáveis](https://learn.microsoft.com/en-us/graph/outlook-immutable-id). |
| Limite efetivo | Primeira página devolvida pela API. Uma falha de detalhe interrompe a prévia, que pode ser repetida. | Caixa principal da pessoa, em conta pessoal ou corporativa com acesso permitido. Sem caixas compartilhadas, contas de serviço ou acesso de aplicativo. |

Ambos os escopos permitem mais metadados que os solicitados pela Jarvi. O código restringe os campos e só executa GETs contra endereços fixos de dados. POSTs externos do novo fluxo se limitam à troca de código e renovação de token. Redirecionamentos HTTP do provedor e URLs de paginação são ignorados ou recusados. A ausência do escopo esperado, permissões extras fora da lista aceita ou ausência de token de renovação inicial impedem a conexão. Uma instalação com escopos agregados pode precisar de um cliente dedicado e novo consentimento.

## Fronteiras de dados

- O backend fica em `packages/backend/src/services/mail/`. Os adaptadores de `providers.ts` concentram escopos, identidade, URLs e normalização da caixa. Para outro provedor, implementar o contrato `Provider`, registrar o identificador permitido na rota e na web e incluir testes de escopos, identidade e somente leitura.
- `/api/mail/{gmail|outlook}` exige JWT, exceto no retorno público do provedor. Há limite de solicitações por usuário em conexão e consulta. Os erros não repetem respostas externas. O middleware omite os caminhos sensíveis no log de acesso e suprime detalhes até em desenvolvimento. Também é necessário filtrar parâmetros e corpos nos proxies e ferramentas de observabilidade antes de disponibilizar o serviço.
- `POST /connect` exige `consent: true`. O backend gera estado aleatório de dez minutos e um verificador PKCE S256. Só a aba guarda o verificador em `sessionStorage`. Um novo início substitui o pendente do mesmo usuário e provedor.
- `GET /callback` valida o estado uma vez e guarda o código cifrado por até dois minutos de validade. A URL de volta leva uma referência aleatória que a web retira antes da inicialização de analytics. `POST /complete` exige essa referência, o verificador e o JWT do dono. A troca ocorre no servidor. O código cifrado é removido ao terminar. Pendências abandonadas expiram e são limpas no próximo início de autorização.
- `mail_oauth` e `mail_connections` são tabelas aditivas em SQLite e PostgreSQL. A chave de conta usa HMAC por usuário e provedor. O endereço e o token de renovação ficam cifrados com AES-256-GCM, vinculados ao cliente, usuário, provedor, conexão e chave da conta. O token de acesso só vive na requisição. A renovação compara a versão anterior antes de persistir o novo segredo. Reconectar a mesma identidade substitui só esse vínculo e invalida prévias antigas.
- `GET /status` nunca retorna tokens. `POST /accounts/:id/preview` produz títulos e comprovantes cifrados com validade de dez minutos. Não grava a caixa, os assuntos ou IDs de mensagem em banco ou em `pending_tasks`. O painel usa `ph-no-capture` e as requisições de e-mail são excluídas da captura de rede do PostHog. A prévia fica no estado do componente até sair ou atualizar. O botão de voltar do navegador pode restaurar uma página em memória.
- `POST /accounts/:id/tasks` exige `confirmed: true`, título e comprovante da conta correta. A inserção verifica o vínculo e usa um ID de tarefa determinístico derivado de HMAC do usuário, provedor, conta e ID da mensagem. A chave primária evita duplicatas em confirmações concorrentes. Apagar a tarefa permite nova importação. Não há deduplicação por conversa nem entre contas.
- Só o título aprovado e a origem passam a integrar a tarefa comum. Os recursos que já usam tarefas podem acessar esse título, inclusive chat, resumos e integrações habilitadas. A importação não agenda exportação ao Calendar. Alterações posteriores de data e hora seguem as preferências de calendário. Antes de uso público, revisar o percurso dos dados derivados, subprocessadores, retenção, exclusão e consentimento para cada uso.
- `DELETE /accounts/:id` remove somente o vínculo do usuário autenticado. A exclusão do usuário remove também vínculos e pendências de OAuth. Mudança de chave sem migração exige reconexão e pode quebrar a deduplicação. Uma conta com segredo ilegível continua removível. Erros de renovação ou de caixa são genéricos, sem retentativas automáticas ou diagnóstico persistente de revogação.

## Compatibilidade com Calendar, login e Gmail anterior

Os novos vínculos não usam `users.google_*_token`, `gmail_processed_emails`, as tabelas do Calendar ou a fila Gmail. A criação de tarefas não toca nos serviços de sincronização, nos eventos nem nas preferências de exportação. O trabalho paralelo de múltiplas agendas não é dependência desta branch.

A autorização anterior do Gmail compartilhava o cliente do Calendar, pedia leitura completa, persistia tokens nas colunas do usuário e podia revogar a concessão compartilhada após erro de sessão. Os antigos caminhos `/api/gmail/connect`, `/callback` e `/complete` sob o mesmo prefixo agora retornam HTTP 410. Clientes antigos precisam iniciar a nova autorização em Apps. Retornos antigos em trânsito não são concluídos.

Vínculos anteriores não são migrados, apagados ou usados na nova prévia. **Gmail anterior** aparece separadamente para gerenciamento. A desconexão dessa entrada usa a rota anterior, apenas com confirmação. O status, a sincronização manual legada, o histórico, o worker e a ferramenta antiga do chat continuam separados. Com uma autorização antiga, esses caminhos ainda podem ler conteúdo completo, enviá-lo ao serviço de IA e guardar contexto em sugestões pendentes. As colunas antigas continuam no formato anterior, sem a cifra da nova integração. A orientação do chat não é uma barreira de autorização. Antes de ativar publicamente, revisar a retirada ou migração consentida desse fluxo e a proteção dos dados antigos. Desconectar uma entrada antiga não permite recriar o acesso amplo pela tela nova.

## Configuração e requisitos para uma futura ativação

Não há credenciais no repositório. A implementação não criou projetos, clientes, chaves, concessões ou contas de teste externas. Cada provedor fica em **Em breve** até receber configuração completa no servidor. Uma conexão prévia ainda pode ser gerenciada.

| Variáveis do backend | Finalidade |
|---|---|
| `FRONTEND_URL`, `JWT_SECRET` | Origem web de retorno e autenticação da Jarvi. URLs HTTPS, com exceção de HTTP em localhost fora de produção. |
| `MAIL_TOKEN_KEY` | Segredo independente de 32 bytes em 64 caracteres hexadecimais. Guardar em gerenciador de segredos, sem fallback para o JWT. |
| `MAIL_GMAIL_CLIENT_ID`, `MAIL_GMAIL_CLIENT_SECRET`, `MAIL_GMAIL_REDIRECT_URI` | Cliente web dedicado, com retorno exato em `/api/mail/gmail/callback`. |
| `MAIL_OUTLOOK_CLIENT_ID`, `MAIL_OUTLOOK_CLIENT_SECRET`, `MAIL_OUTLOOK_REDIRECT_URI` | Cliente web confidencial do Microsoft Entra, com retorno exato em `/api/mail/outlook/callback`. |

### Google

- Planejar **projeto Google Cloud separado** com Gmail API. O código recusa IDs iguais aos de login e Calendar configurados, mas não consegue verificar o projeto de origem. [A revogação do Google alcança os clientes do mesmo projeto](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke).
- [Gmail classifica `gmail.metadata` como restrito](https://developers.google.com/workspace/gmail/api/auth/scopes). Para distribuição externa, salvo exceções aplicáveis, preparar verificação de marca e escopo, domínio verificado, política de privacidade pública, explicação da necessidade do escopo e demonstração em vídeo de consentimento, uso e exclusão. Como o backend recebe os dados, prever [avaliação independente de segurança e renovação anual](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification). Não há aprovação obtida ou garantida.
- Demonstrar o uso de produtividade permitido pela [política do Workspace](https://developers.google.com/workspace/workspace-api-user-data-developer-policy). A [política de uso limitado](https://developers.google.com/terms/api-services-user-data-policy) abrange inclusive dados derivados. Não usar e-mails para anúncios ou treinamento de modelos generalistas.
- Em projeto externo com estado de publicação **Testing**, o [token de renovação para esse escopo expira em sete dias](https://developers.google.com/identity/protocols/oauth2#expiration).

### Microsoft

O endpoint `common` pressupõe registro compatível com as contas desejadas. Configurar as [permissões delegadas do Graph](https://learn.microsoft.com/en-us/graph/api/user-list-messages?view=graph-rest-1.0#permissions) e a plataforma Web. As políticas da organização podem impedir consentimento individual ou exigir administrador e [verificação do publicador](https://learn.microsoft.com/en-us/entra/identity-platform/publisher-verification-overview). A integração usa a nuvem pública, sem suporte específico a nuvens nacionais.

## Verificação isolada

Com as dependências do monorepo instaladas, executar na raiz de um checkout limpo, sem arquivos de ambiente reais. O teste de e-mail monta somente os roteadores locais em loopback, usa SQLite em memória e intercepta todas as chamadas dos provedores. O Chromium usa dados simulados e intercepta HTTP e WebSocket. `CHROMIUM_PATH` pode apontar para o Chromium local.

```sh
npm run build:shared
(cd packages/backend && node --require ts-node/register/transpile-only --test src/services/mail/mail.test.ts)
npm test -w @jarvi/backend
npm run check:locales -w @jarvi/web
npm run build:web
npm run check:mail -w @jarvi/web
npm run check:interactions -w @jarvi/web
```

A suíte cobre recusa de acesso, PKCE, estado e retorno de uso único, troca de usuário e provedor, prazos, escopo excessivo, cifra, rotação, reconexão, isolamento do Calendar, autorização antiga, duplicatas, cotas, erros, desconexão concorrente, edição e confirmação na web. A execução local não valida PostgreSQL real, consentimento do provedor, regras de tenants, limites de produção ou autorização de publicação.
