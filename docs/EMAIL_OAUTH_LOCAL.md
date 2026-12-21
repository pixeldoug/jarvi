# OAuth de teste com IA simulada

Este roteiro é para a interface completa em **Apps** e **Tarefas**. A preparação local foi feita com respostas sintéticas. Os passos com contas hospedadas ficam a cargo do titular autorizado. Não use a caixa pessoal, dados de clientes, o projeto de produção ou o cliente do Calendar. Não cole senhas, códigos, URLs de retorno, segredos ou tokens no chat, em arquivos versionados ou em capturas.

## Escolher a etapa

| Modo | O que faz | Limite |
|---|---|---|
| `--check` ou sem argumentos | Compila a web e confere o banco em memória. Encerra sem escutar uma porta. | Não lê credenciais nem procura arquivos de ambiente. |
| `--live gmail` ou `--live outlook` | OAuth de teste, troca de código, identificação da conta e leitura de assuntos sob demanda. | Não permite ampliar o acesso nem pedir o corpo. |
| O mesmo comando com `--body` | Também oferece a ampliação opcional para leitura e o consentimento por mensagem. | O corpo é real e deve conter apenas dados sintéticos. A IA é sempre simulada localmente. |

Cada execução ativa um provedor e aceita um endereço de teste. A web e a API usam **uma origem**, `http://localhost:3001`. A interface não é a prévia sem senha das portas 43170 a 43173. Essas prévias continuam isoladas. Não é necessário iniciar o backend comum, editar `.env`, habilitar a OpenAI nem preencher `JWT_SECRET`, `MAIL_TOKEN_KEY` ou quaisquer variáveis de produção.

Na raiz do worktree de e-mail, usando o Node 24 e as dependências já presentes, a verificação que não solicita acesso é a seguinte.

```sh
cd /Users/doughenrique/.codex/worktrees/jarvi-mail-import/jarvi
export PATH="/Users/doughenrique/.volta/tools/image/node/24.22.1/bin:$PATH"
sh packages/backend/scripts/mail-oauth.sh --check
```

**Pare aqui enquanto não houver autorização para configurar clientes e usar contas externas de teste.** Os passos seguintes são manuais. O servidor não abre o navegador nem concede acesso.

## 1. Preparar o provedor

O teste de OAuth e identidade funciona com uma caixa de teste vazia. Para validar conteúdo, confirme antes que a caixa seja exclusiva do teste, com apenas mensagens sintéticas. O provedor pode acrescentar notificações automáticas. Não prossiga se houver informações pessoais. Desative extensões de navegador que possam capturar páginas e use um perfil de navegador descartável, sem sessões pessoais ou outras aplicações em localhost.

### Gmail

1. No [Google Cloud](https://console.cloud.google.com/), selecione ou crie um projeto dedicado. [Ative a Gmail API](https://developers.google.com/workspace/guides/enable-apis).
2. Em Google Auth Platform, preencha a identificação do aplicativo e os contatos de teste. Para público externo, use **Testing** e adicione somente a conta Gmail de teste em **Audience → Test users**. Veja a [configuração de consentimento](https://developers.google.com/workspace/guides/configure-oauth-consent).
3. Em **Data Access**, declare inicialmente `https://www.googleapis.com/auth/gmail.metadata`. Acrescente `https://www.googleapis.com/auth/gmail.readonly` apenas para a etapa opcional de corpo. A Jarvi pede um de cada vez. A renovação usa `access_type=offline`, sem agregar escopos de outros clientes.
4. Em **Clients → Create client**, escolha **Web application**. Em **Authorized redirect URIs** cadastre exatamente `http://localhost:3001/api/mail/gmail/callback`, sem barra final. Não é um cliente de desktop nem um fluxo de login Google da Jarvi. Guarde o ID e o segredo do cliente no gerenciador de segredos de teste. Veja o [fluxo Google para servidor Web](https://developers.google.com/identity/protocols/oauth2/web-server).

Os [dois escopos do Gmail são restritos](https://developers.google.com/workspace/gmail/api/auth/scopes). Com esses escopos, planeje nova autorização após sete dias em projeto externo em Testing, conforme as [regras de expiração](https://developers.google.com/identity/protocols/oauth2#expiration). Não publicar para testar. Para distribuição externa, revisar exceções, verificação de marca e escopos, justificativa, domínio, política de privacidade, vídeo, uso limitado e eventual avaliação anual de segurança para dados restritos processados no servidor. Confira os [requisitos do Google](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification).

### Outlook Mail

1. Em [Microsoft Entra](https://entra.microsoft.com/), abra **App registrations → New registration**. Use um registro de teste. A branch usa `common` na nuvem pública. Para cobrir contas de organização e pessoais, selecione o público que aceita ambos, sem estender um registro corporativo existente. Consulte os [tipos de conta](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app). Se a organização exigir cliente de tenant único, pare e valide a adaptação do endpoint.
2. Em **Authentication**, selecione a plataforma **Web** e registre exatamente `http://localhost:3001/api/mail/outlook/callback`. Não habilite fluxo implícito nem cliente público. Veja as [regras de retorno do Entra](https://learn.microsoft.com/en-us/entra/identity-platform/reply-url).
3. Em **API permissions → Add a permission → Microsoft Graph → Delegated permissions**, use `Mail.ReadBasic` para [listar assuntos](https://learn.microsoft.com/en-us/graph/api/user-list-messages?view=graph-rest-1.0). Para a ampliação, adicione `Mail.Read`. A Jarvi solicita também [`openid email offline_access`](https://learn.microsoft.com/en-us/entra/identity-platform/scopes-oidc) nas duas fases. Confira e remova permissões padrão desnecessárias, como `User.Read`, somente no registro dedicado. Não usar permissões de aplicativo, envio, escrita ou caixas compartilhadas. Não conceder consentimento amplo ao tenant. Se o tenant bloquear o teste, consultar o administrador responsável.
4. Copie **Application (client) ID**. Em **Certificates & secrets → Client secrets**, crie um segredo de teste de duração curta. Guarde o **Value**, não o identificador do segredo. Consulte o [guia de credenciais de teste](https://learn.microsoft.com/en-us/entra/identity-platform/how-to-add-credentials).

Use uma caixa principal Outlook.com ou Exchange Online habilitada. O teste exige correspondência do endereço de e-mail retornado por [UserInfo](https://learn.microsoft.com/en-us/entra/identity-platform/userinfo). Se o atributo faltar ou o alias for diferente, o vínculo falha. Não ampliar permissões para contornar isso. A comparação de e-mail é uma proteção contra seleção acidental. O titular deve conferir a conta no provedor antes de permitir acesso.

## 2. Iniciar e conferir a identidade

Execute **um** dos comandos abaixo no mesmo diretório. O processo roda em primeiro plano. Para mudar de provedor ou de fase, encerre com **Ctrl+C** antes de iniciar outro. Se a porta 3001 já estiver ocupada em IPv4 ou IPv6, o processo falha antes de pedir segredos. Não encerre serviços alheios nem redirecione a porta.

```sh
sh packages/backend/scripts/mail-oauth.sh --live gmail
```

```sh
sh packages/backend/scripts/mail-oauth.sh --live outlook
```

- Use um terminal privado interativo. Informe, na ordem solicitada, **endereço exato da caixa de teste**, **ID do cliente Web** e **segredo do cliente**. Os campos não ecoam. Há três minutos para preencher. Não passe valores como argumentos nem por variáveis de ambiente. A senha e o segundo fator pertencem exclusivamente à tela do provedor.
- Quando o terminal exibir a URL e os dois códigos temporários de acesso, abra [Apps](http://localhost:3001/apps). Digite **apenas o código local de Ana** na tela inicial. O código de Bruno serve para verificar isolamento em outra aba. Esses códigos dão acesso à respectiva sessão enquanto o servidor estiver rodando. Não compartilhe o terminal. O processo termina após uma hora.
- Em **Apps**, escolha **Conectar** no provedor habilitado e **Autorizar leitura**. Recuse na primeira vez. Verifique que não há vínculo. Repita na mesma aba, selecione a conta dedicada, confira os escopos e permita somente se apropriado. A troca exige estado válido, sessão e verificador PKCE da aba inicial. Voltar, atualizar ou trocar de aba durante o retorno pode exigir reiniciar a conexão.
- Confira a identidade exibida antes de consultar. Uma identidade divergente impede salvar o vínculo local, mas a autorização no provedor pode já ter ocorrido. Nesse caso, interrompa e revise as concessões na conta.
- Em **Gerenciar → Consultar assuntos**, a Jarvi solicita no máximo dez mensagens da caixa de entrada. A filtragem ocorre **depois** da leitura dos metadados. A tela mostra apenas os assuntos exatos dos exemplos abaixo. Uma prévia vazia é válida se a caixa estiver vazia ou se não houver correspondência. Só **Criar tarefa** salva o título editado. Confira a tarefa em **Tarefas** e a ausência dos dados no perfil de Bruno.

## 3. Testar o corpo com IA local, se autorizado

Encerre a execução anterior. Reabra com `sh packages/backend/scripts/mail-oauth.sh --live gmail --body` ou `sh packages/backend/scripts/mail-oauth.sh --live outlook --body`. O banco é novo. Repita a conexão limitada. Em **Gerenciar**, recuse a ampliação uma vez e confira se a conta limitada permanece. Depois autorize a leitura do corpo para a mesma conta. O escopo do provedor permite ler a caixa inteira. A aplicação usa esse acesso para a mensagem escolhida, com autorização por item.

Os exemplos de [mail-fixtures.cjs](../packages/backend/scripts/mail-fixtures.cjs) devem estar previamente disponíveis na caixa de teste para validar o corpo. O servidor não envia, cria, move nem altera mensagens. Usar texto simples, sem assinatura, links ou dados reais.

| Provedor | Assunto exato | Corpo sintético |
|---|---|---|
| Gmail | [Jarvi OAuth] Contrato do projeto Lótus | Por favor, revise o contrato até amanhã. Prepare também a ata da reunião. |
| Gmail | [Jarvi OAuth] Apresentação de março | Atualize os slides até 22 de março de 2032. |
| Gmail | [Jarvi OAuth] Boletim da equipe | A apresentação foi aprovada. Apenas para ciência. |
| Outlook | [Jarvi OAuth] Orçamento da feira | Confirme o orçamento até amanhã. Solicite também o mapa do evento. |
| Outlook | [Jarvi OAuth] Entrega da maquete | Entregue a maquete até 24 de março de 2032. |
| Outlook | [Jarvi OAuth] Reserva confirmada | A sala já está reservada. Nenhuma ação necessária. |

- Use **Consultar assuntos → Analisar com IA → Cancelar** e depois repita com **Simular análise**. A segunda confirmação solicita o corpo no provedor. Só há respostas predefinidas para texto reconhecido após filtragem e normalização de espaços. Conteúdo diferente não gera sugestões. Não há API de IA, chave de modelo ou custo de inferência.
- O primeiro exemplo traz duas sugestões e resolve “amanhã” pela data de recebimento no fuso de São Paulo. O segundo traz uma data fixa. O terceiro é informativo. Edite, descarte e confirme individualmente. Em **Tarefas → Lista**, use **Expandir tudo** para ver prazos futuros. Repita a consulta para verificar a deduplicação.
- Desconecte em **Apps → Gerenciar**. A tarefa deve permanecer até encerrar o servidor. Confira a revogação separadamente nas configurações de acesso do provedor de teste. O encerramento apaga o SQLite, as chaves efêmeras e os vínculos locais. Não revoga uma concessão mantida pelo Google ou pela Microsoft. Feche as abas, descarte o perfil de navegador temporário, limpe o histórico de saída do terminal e retire os segredos de teste quando autorizado.

## Limites técnicos e diagnóstico

O [servidor](../packages/backend/scripts/mail-oauth-server.cjs) aceita apenas localhost e códigos temporários de perfil. A sessão local e o verificador ficam no armazenamento da aba durante o redirecionamento e são retirados no retorno. Feche a aba se abandonar o login. O [transporte](../packages/backend/scripts/mail-oauth-transport.cjs) limita destinos e métodos por etapa. São POSTs de troca e renovação de token, GETs de identidade e caixa. O navegador navega para o login do provedor e para o retorno local. Telemetria, pixels, filas, workers e sockets de tempo real ficam desativados.

Se a conexão falhar, compare o cliente Web, a URL literal de retorno, o endereço permitido, a validade do segredo, o público do aplicativo, o consentimento e os escopos devolvidos. Permissões adicionais inesperadas, ausência de token de renovação, identidade ausente ou diferente e retornos expirados bloqueiam o vínculo. O estado inicial dura dez minutos e a transferência para a aba tem até dois minutos. Se a página local não carregar, confira o processo, as duas interfaces de loopback e a porta. Nunca compartilhe logs de rede brutos.

A validação [automatizada](../packages/backend/scripts/check-mail-oauth.cjs) usa portas temporárias e respostas interceptadas, sem segredos de provedores. Exercita a navegação, o callback, os serviços de vínculo, a renovação, os assuntos, a leitura consentida, a simulação, a criação e a desconexão. Não comprova a política do tenant, as telas de consentimento reais, os formatos de resposta de uma conta específica ou a aprovação pública. As rotas deste laboratório não substituem autenticação, cotas ou limites do servidor de produção.

```sh
env -i PATH="$PATH" HOME="$HOME" \
  CHROMIUM_PATH="$HOME/Library/Caches/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-mac-arm64/chrome-headless-shell" \
  node packages/backend/scripts/check-mail-oauth.cjs
```
