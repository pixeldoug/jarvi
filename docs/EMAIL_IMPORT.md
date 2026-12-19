# E-mail para tarefas na Jarvi

Implementação local no backend e na web. Ambos os provedores ficam indisponíveis para novas conexões sem configuração própria. O trabalho foi validado com dados sintéticos, sem credenciais, concessões OAuth, caixas reais ou alterações de ambiente hospedado.

## O que a pessoa vê

1. Em **Apps**, abrir Gmail ou Outlook Mail. A tela explica os dados consultados e o armazenamento de acesso. A pessoa escolhe **Autorizar leitura** e dá consentimento na página do provedor.
2. Na mesma aba, a Jarvi finaliza a conexão com a sessão que iniciou o pedido. Conectar consulta a identidade da conta. Abrir a tela ou voltar da autorização não lista mensagens.
3. Em **Gerenciar**, escolher **Consultar assuntos**. A prévia traz até dez assuntos da caixa de entrada da conta selecionada. Assuntos vazios e mensagens já importadas são omitidos. Pode haver várias contas de cada provedor.
4. Para uma tarefa sem prazo, editar o assunto e escolher **Criar tarefa**. O título tem limite de 200 unidades UTF-16. Para extrair tarefas e prazos do corpo, seguir o fluxo opcional abaixo. A cota mensal comum de tarefas se aplica. A lista web indica a origem e permite filtrar por provedor.
5. **Desconectar** pede confirmação na mesma tela. Apaga o acesso local daquela conexão, cancela a autorização pendente daquele usuário e provedor e mantém as tarefas. Para retirar a concessão também no provedor, usar os controles de acesso da conta Google ou Microsoft. A Jarvi não tenta revogar o projeto inteiro.

O app nativo continua sem a conexão. Não há monitoramento, paginação, busca, envio, resposta, alteração, marcação como lida ou consulta de anexos por API. O chat orienta a abrir Apps para as novas contas.

## Análise opcional do corpo com IA

O recurso começa desligado. A configuração do servidor, a permissão do provedor, o consentimento para compartilhar uma mensagem e a criação de uma tarefa são decisões separadas.

1. Em **Gerenciar**, escolher **Autorizar leitura do corpo** e autorizar a mesma identidade no provedor. O escopo permite ler a caixa inteira. A integração limita a leitura ao item escolhido. O vínculo atual permanece até a conclusão da troca. Recusa, respostas com escopos inesperados ou outra identidade não substituem o vínculo local. Uma autorização concedida ao provedor pode continuar lá mesmo quando a Jarvi rejeita a troca. Para voltar ao acesso limitado, desconectar, revogar no provedor e conectar de novo.
2. Usar **Consultar assuntos** e **Analisar com IA**. A tela mostra o assunto original, mesmo que o título manual tenha sido editado. Selecionar **Cancelar** encerra essa etapa sem ler o corpo. O texto completo não é exibido na Jarvi. Se houver assuntos iguais ou dúvida sobre dados confidenciais, conferir a mensagem no provedor antes de prosseguir.
3. **Enviar à OpenAI** autoriza a leitura e o compartilhamento daquela mensagem. A Jarvi envia a data local de recebimento e até 6.000 unidades UTF-16 de texto do corpo. Remetente, destinatários, assunto, identificadores, tokens e outros dados da conta não são incluídos como campos do pedido. O corpo pode conter essas informações. Não há envio em lote, por agendamento ou por ação do chat.
4. Revisar até três sugestões na ordem dos pedidos. Editar cada título, corrigir ou apagar o prazo, **Descartar** ou escolher **Criar tarefa**. Cada criação precisa de um clique próprio. A tarefa fica sem descrição, categoria, hora ou lembrete. Uma mensagem sem texto utilizável ou sem ação sugerida continua disponível para criação pelo assunto. Erros não criam tarefas nem provocam nova tentativa automática.

### Como a análise funciona

- `body.ts` limita a resposta da caixa a 2 MiB após descompressão. O Gmail devolve a árvore MIME, que pode incluir metadados e bytes de anexos pequenos. A Jarvi ignora partes com nome de arquivo, indicação de anexo ou `attachmentId`, não busca anexos separados e não abre mensagens encaminhadas como arquivo. Procura a primeira parte de texto utilizável, priorizando texto simples em alternativas. Decodifica base64url como UTF-8 até oito níveis de aninhamento. Codificações antigas, mensagens cifradas e conteúdos divididos podem perder texto.
- HTML é convertido em texto sem DOM nem carregamento de recursos. O filtro ignora scripts, estilos e alguns blocos citados. Remove referências HTTP(S) e endereços de e-mail comuns e descarta linhas que sugerem senhas e códigos de verificação. A remoção de histórico, assinaturas, segredos e conteúdo oculto é parcial. Mensagens longas podem perder pedidos além do corte. O consentimento não deve ser dado para informações que não possam ser compartilhadas.
- `analysis.ts` usa o [GPT-4.1 mini](https://developers.openai.com/api/docs/models/gpt-4.1-mini/) com [saída estruturada](https://developers.openai.com/api/docs/guides/structured-outputs/) via Chat Completions. A requisição única tem limite de 20 segundos e 600 tokens de saída. Texto externo fica em dados de usuário separados das instruções, sem ferramentas, histórico, executor de agentes ou instrumentação de prompts. Validação local rejeita respostas truncadas, recusas, campos extras nas sugestões, títulos inválidos e datas impossíveis. Instruções maliciosas ainda podem induzir uma sugestão incorreta. Só a confirmação do usuário grava uma tarefa.
- O modelo recebe como referência o dia do recebimento no fuso do perfil da Jarvi, com fallback `America/Sao_Paulo`. Prazos relativos, como “amanhã”, referem-se a esse dia. A instrução pede `null` para datas ausentes ou ambíguas. A saída de dia civil `YYYY-MM-DD` é revisada no controle de data e salva em `tasks.due_date`. Um prazo pode já ter passado. Não se calculam horário, fuso do remetente, feriados ou dias úteis no servidor.
- A Jarvi não persiste o corpo, o prompt, a resposta da IA ou as sugestões não confirmadas. `store: false` desativa o armazenamento da conclusão para recuperação pela API. Os [controles de dados da OpenAI](https://developers.openai.com/api/docs/guides/your-data/) preveem por padrão registros de monitoramento de abusos com possível conteúdo por até 30 dias, com exceções legais ou de segurança. Não presumir retenção zero. Validar contrato, controles do projeto, subprocessadores e eventual necessidade de retenção modificada ou zero antes de ativar. Manter desativado qualquer compartilhamento para treinamento.

## Diferenças entre provedores

| | Gmail | Outlook Mail |
|---|---|---|
| Permissão inicial | `https://www.googleapis.com/auth/gmail.metadata` | `https://graph.microsoft.com/Mail.ReadBasic` delegado |
| Permissão opcional em lugar da inicial | `https://www.googleapis.com/auth/gmail.readonly` | `https://graph.microsoft.com/Mail.Read` delegado. [Mail.ReadBasic não dá acesso ao corpo](https://learn.microsoft.com/en-us/graph/permissions-reference#mailreadbasic). |
| Corpo selecionado | [`messages.get`](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get) com `format=full` e `fields=internalDate,payload`. [`internalDate`](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages) é o instante interno em milissegundos, que pode variar em mensagens migradas. | [`GET /me/messages/{id}`](https://learn.microsoft.com/en-us/graph/api/message-get?view=graph-rest-1.0) com `$select=body,receivedDateTime`, `IdType="ImmutableId"` e preferência por texto simples. |
| Identificação | `users/me/profile` retorna o endereço com o mesmo escopo. O endereço normalizado identifica a conta. Uma renomeação pode exigir desconexão e novo vínculo. | `openid email` para o [UserInfo do Microsoft Graph](https://learn.microsoft.com/en-us/entra/identity-platform/userinfo). O identificador é `sub`. Se faltar endereço, a interface mostra um identificador local. |
| Conexão persistente | `access_type=offline`, sem agregar permissões concedidas a outros recursos | `offline_access` no [fluxo de código da Microsoft](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow) |
| Consulta | [Listar IDs](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list) com `labelIds=INBOX`, sem `q`, incompatível com o escopo inicial de metadados. Até dez [leituras de metadados](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get) com `metadataHeaders=Subject`. | [Listar mensagens](https://learn.microsoft.com/en-us/graph/api/user-list-messages?view=graph-rest-1.0) em `/me/mailFolders/inbox/messages` com `$select=id,subject`, ordem decrescente de recebimento e [IDs imutáveis](https://learn.microsoft.com/en-us/graph/outlook-immutable-id). |
| Limite efetivo | Primeira página devolvida pela API. Uma falha de detalhe interrompe a prévia, que pode ser repetida. | Caixa principal da pessoa, em conta pessoal ou corporativa com acesso permitido. Sem caixas compartilhadas, contas de serviço ou acesso de aplicativo. |

Os provedores permitem ler mais dados que os solicitados pela Jarvi. O código usa GETs em endereços fixos para os dados da caixa. Os POSTs externos se limitam à troca de código, renovação de token e análise consentida na OpenAI. Redirecionamentos HTTP do provedor e URLs de paginação são ignorados ou recusados. A ausência do escopo esperado, permissões extras fora da lista aceita ou ausência de token de renovação inicial impedem a conexão. Uma instalação com escopos agregados pode precisar de um cliente dedicado e novo consentimento.

## Fronteiras de dados

- O backend fica em `packages/backend/src/services/mail/`. Os adaptadores de `providers.ts` concentram escopos, identidade, URLs e normalização da caixa. Para outro provedor, implementar o contrato `Provider`, registrar o identificador permitido na rota e na web e incluir testes de escopos, identidade e somente leitura.
- `/api/mail/{gmail|outlook}` exige JWT, exceto no retorno público do provedor. Conexão e consulta compartilham um limite de oito pedidos por minuto por usuário e processo. A análise tem outro limite de oito. Para várias réplicas, avaliar limitação compartilhada e orçamento de IA. Os erros não repetem respostas externas. O middleware omite os caminhos sensíveis no log de acesso e suprime detalhes até em desenvolvimento. Também é necessário filtrar parâmetros e corpos nos proxies e ferramentas de observabilidade antes de disponibilizar o serviço.
- `POST /connect` exige `consent: true`. Ampliar o acesso exige também `bodyAccess: true` e `accountId`. O ID da conexão escolhida segue cifrado no estado e depois junto do código. A conta retornada pelo provedor precisa coincidir com a original. A opção de leitura do corpo fica cifrada com o token. Vínculos sem essa opção mantêm acesso apenas aos metadados. O backend gera estado aleatório de dez minutos e um verificador PKCE S256. Só a aba guarda o verificador em `sessionStorage`. Um novo início substitui o pendente do mesmo usuário e provedor.
- `GET /callback` valida o estado uma vez e guarda o código cifrado por até dois minutos de validade. A URL de volta leva uma referência aleatória que a web retira antes da inicialização de analytics. `POST /complete` exige essa referência, o verificador e o JWT do dono. A troca ocorre no servidor. O código cifrado é removido ao terminar. Pendências abandonadas expiram e são limpas no próximo início de autorização.
- `mail_oauth` e `mail_connections` são tabelas aditivas em SQLite e PostgreSQL. A chave de conta usa HMAC por usuário e provedor. O endereço e o token de renovação ficam cifrados com AES-256-GCM, vinculados ao cliente, usuário, provedor, conexão e chave da conta. O token de acesso só vive na requisição. A renovação compara a versão anterior antes de persistir o novo segredo. Reconectar a mesma identidade substitui só esse vínculo e invalida prévias antigas.
- `GET /status` nunca retorna tokens. `POST /accounts/:id/preview` produz títulos e comprovantes cifrados com validade de dez minutos. Não grava a caixa, os assuntos ou IDs de mensagem em banco ou em `pending_tasks`. O painel usa `ph-no-capture` e as requisições de e-mail são excluídas da captura de rede do PostHog. A prévia fica no estado do componente até sair ou atualizar. O botão de voltar do navegador pode restaurar uma página em memória.
- Com autorização ampliada e IA configurada, a prévia inclui um segundo comprovante cifrado com o ID da mensagem, válido por dez minutos. `POST /accounts/:id/analyze` exige esse comprovante e `shareWithOpenAI: true` a cada chamada. Não aceita ID, corpo ou instruções livres. Verifica a conexão antes de compartilhar e após o retorno. Desconectar não desfaz dados já enviados. O comprovante pode ser reapresentado dentro da validade, com novo pedido explícito e sujeito ao limite de chamadas. A resposta traz apenas sugestões e novos comprovantes de confirmação de dez minutos.
- `POST /accounts/:id/tasks` exige `confirmed: true`, título e comprovante da conta correta. A inserção verifica o vínculo e usa um ID de tarefa determinístico derivado de HMAC do usuário, provedor, conta e ID da mensagem. A primeira sugestão compartilha o ID da tarefa manual. As demais usam a posição na resposta. A chave primária evita duplicatas em confirmações concorrentes. Após confirmar a primeira, as outras continuam disponíveis na tela até sair, atualizar ou expirar a prévia. O e-mail deixa de aparecer em novas prévias. Se só uma posição posterior foi confirmada, nova análise omite a posição já usada. Uma mudança de ordem pelo modelo pode omitir ou repetir uma ação. Apagar a tarefa permite nova importação. Não há deduplicação por conversa nem entre contas.
- O título aprovado, a origem e o prazo opcional passam a integrar a tarefa comum. Os recursos que já usam tarefas podem acessar esse título, inclusive chat, resumos e integrações habilitadas. A importação não agenda exportação ao Calendar. Alterações posteriores de data e hora seguem as preferências de calendário. Antes de uso público, revisar o percurso dos dados derivados, subprocessadores, retenção, exclusão e consentimento para cada uso.
- `DELETE /accounts/:id` remove somente o vínculo do usuário autenticado. A exclusão do usuário remove também vínculos e pendências de OAuth. Mudança de chave sem migração exige reconexão e pode quebrar a deduplicação. Uma conta com segredo ilegível continua removível. Erros de renovação ou de caixa são genéricos, sem retentativas automáticas ou diagnóstico persistente de revogação.

## Compatibilidade com Calendar, login e Gmail anterior

Os novos vínculos não usam `users.google_*_token`, `gmail_processed_emails`, as tabelas do Calendar ou a fila Gmail. A criação de tarefas não toca nos serviços de sincronização, nos eventos nem nas preferências de exportação. O trabalho paralelo de múltiplas agendas não é dependência desta branch.

A autorização anterior do Gmail compartilhava o cliente do Calendar, pedia leitura completa, persistia tokens nas colunas do usuário e podia revogar a concessão compartilhada após erro de sessão. Os antigos caminhos `/api/gmail/connect`, `/callback` e `/complete` sob o mesmo prefixo agora retornam HTTP 410. Clientes antigos precisam iniciar a nova autorização em Apps. Retornos antigos em trânsito não são concluídos.

Vínculos anteriores não são migrados, apagados ou usados na nova prévia. **Gmail anterior** aparece separadamente para gerenciamento. A desconexão dessa entrada usa a rota anterior, apenas com confirmação. O status, a sincronização manual legada, o histórico, o worker e a ferramenta antiga do chat continuam separados. Com uma autorização antiga, esses caminhos ainda podem ler conteúdo completo, enviá-lo ao serviço de IA e guardar contexto em sugestões pendentes. As colunas antigas continuam no formato anterior, sem a cifra da nova integração. A orientação do chat não é uma barreira de autorização. Antes de ativar publicamente, revisar a retirada ou migração consentida desse fluxo e a proteção dos dados antigos. Desconectar uma entrada antiga não permite recriar o acesso do chat pela tela nova. A autorização opcional do corpo vale apenas no novo fluxo.

## Configuração e requisitos para uma futura ativação

Não há credenciais no repositório. A implementação não criou projetos, clientes, chaves, concessões ou contas de teste externas. Cada provedor fica em **Em breve** até receber configuração completa no servidor. Uma conexão prévia ainda pode ser gerenciada.

| Variáveis do backend | Finalidade |
|---|---|
| `FRONTEND_URL`, `JWT_SECRET` | Origem web de retorno e autenticação da Jarvi. URLs HTTPS, com exceção de HTTP em localhost fora de produção. |
| `MAIL_TOKEN_KEY` | Segredo independente de 32 bytes em 64 caracteres hexadecimais. Guardar em gerenciador de segredos, sem fallback para o JWT. |
| `MAIL_GMAIL_CLIENT_ID`, `MAIL_GMAIL_CLIENT_SECRET`, `MAIL_GMAIL_REDIRECT_URI` | Cliente web dedicado, com retorno exato em `/api/mail/gmail/callback`. |
| `MAIL_OUTLOOK_CLIENT_ID`, `MAIL_OUTLOOK_CLIENT_SECRET`, `MAIL_OUTLOOK_REDIRECT_URI` | Cliente web confidencial do Microsoft Entra, com retorno exato em `/api/mail/outlook/callback`. |
| `MAIL_AI_ENABLED`, `OPENAI_API_KEY` | A análise e a autorização ampliada só ficam disponíveis com o valor literal `true` e chave de API presente no servidor. Desligar a opção não revoga permissões já concedidas. |

### Google

- Planejar **projeto Google Cloud separado** com Gmail API. O código recusa IDs iguais aos de login e Calendar configurados, mas não consegue verificar o projeto de origem. [A revogação do Google alcança os clientes do mesmo projeto](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke).
- [Gmail classifica `gmail.metadata` e `gmail.readonly` como restritos](https://developers.google.com/workspace/gmail/api/auth/scopes). Para distribuição externa, salvo exceções aplicáveis, preparar verificação de marca e escopo, domínio verificado, política de privacidade pública, explicação da necessidade do escopo e demonstração em vídeo de consentimento, uso e exclusão. Como o backend recebe os dados, prever [avaliação independente de segurança e renovação anual](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification). Não há aprovação obtida ou garantida.
- Demonstrar o uso de produtividade permitido pela [política do Workspace](https://developers.google.com/workspace/workspace-api-user-data-developer-policy). A [política de uso limitado](https://developers.google.com/terms/api-services-user-data-policy) abrange inclusive dados derivados. Documentar a necessidade de cada escopo e a transferência para a OpenAI, obter consentimento específico, publicar declaração de uso limitado e verificar que o processamento se restringe à função pedida. Não usar e-mails para anúncios ou treinamento de modelos generalistas.
- Em projeto externo com estado de publicação **Testing**, o [token de renovação para esse escopo expira em sete dias](https://developers.google.com/identity/protocols/oauth2#expiration).

### Microsoft

O endpoint `common` pressupõe registro compatível com as contas desejadas. Configurar as [permissões delegadas do Graph](https://learn.microsoft.com/en-us/graph/api/user-list-messages?view=graph-rest-1.0#permissions) e a plataforma Web. As políticas da organização podem impedir consentimento individual ou exigir administrador e [verificação do publicador](https://learn.microsoft.com/en-us/entra/identity-platform/publisher-verification-overview). A integração usa a nuvem pública, sem suporte específico a nuvens nacionais.

## Verificação isolada

O [roteiro de validação ponta a ponta](EMAIL_VALIDATION.md) reúne o teste integrado offline, o corpus sintético, os resultados locais e os acessos pendentes para uma futura etapa externa.

Com as dependências do monorepo instaladas, executar na raiz de um checkout limpo, sem arquivos de ambiente reais. O teste de e-mail monta somente os roteadores locais em loopback, usa SQLite em memória e intercepta todas as chamadas dos provedores e da OpenAI. O Chromium usa dados simulados e intercepta HTTP e WebSocket. `CHROMIUM_PATH` pode apontar para o Chromium local.

```sh
npm run build:shared
(cd packages/backend && node --require ts-node/register/transpile-only --test src/services/mail/mail.test.ts)
npm test -w @jarvi/backend
npm run check:locales -w @jarvi/web
npm run build:web
npm run check:mail -w @jarvi/web
npm run check:interactions -w @jarvi/web
```

A suíte cobre recusa de acesso, PKCE, estado e retorno de uso único, troca de usuário e provedor, prazos, escopo excessivo, cifra, rotação, reconexão, isolamento do Calendar, autorização antiga, duplicatas, cotas, erros, desconexão concorrente, edição e confirmação na web. Os cenários de IA incluem duas contas de identidades diferentes na autorização, permissão insuficiente, mensagens MIME e HTML, limite de tamanho, isolamento do texto, data local perto da meia-noite, consentimento por mensagem, interrupção por desconexão, respostas inválidas, edição, descarte e confirmação por tarefa. A execução local não valida a qualidade real da extração, PostgreSQL real, consentimento do provedor, regras de tenants, limites de produção ou autorização de publicação.
