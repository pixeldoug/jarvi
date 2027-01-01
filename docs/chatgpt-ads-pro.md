# Jarvi · ChatGPT Ads e três ofertas de entrada

**No código e desligado.** Nada muda para ninguém enquanto as variáveis abaixo não forem definidas. Este texto descreve a oferta oficial e o experimento `chatgpt_pro_v2`. A versão anterior de dois grupos nunca foi ativada aqui. Chave, cookie, coluna de vínculo, tabelas e aprovação têm uma nova versão para evitar misturar o antigo B com o novo.

## Oferta oficial única, sem teste A/B

**Escolha atual: C para todos**, até segunda ordem. As três ofertas continuam no código e o sorteio fica parado.

`JARVI_OFFICIAL_OFFER` recebe `A`, `B` ou `C` e precisa ter o mesmo valor na API e no marketing. O marketing também usa `JARVI_CHATGPT_API_ORIGIN` (origem HTTPS da API, sem `/api`). A chave do proxy e o ID da campanha só servem ao sorteio.

| Valor | Efeito para contas novas criadas no navegador |
| --- | --- |
| ausente | Grátis e Pro, ou o experimento abaixo se ele estiver ligado. |
| `A` | Grátis e Pro. O checkout continua aberto para quem já entrou em B ou C. |
| `B` | Só Pro, sete dias sem cartão. |
| `C` | Só Pro, cartão de crédito para começar, sete dias sem cobrança. |

- **Vale para qualquer origem**: acesso direto, busca, anúncio, Google, Apple, WhatsApp ou e-mail. Não há sorteio, cookie ou registro de visita. A API grava uma linha por conta criada em `chatgpt_offer_v2_visits`, com a campanha `official`. Portanto a consulta de coortes não calcula conversão por visitante para essa campanha.
- **O mensal de R$ 34,90 é o plano padrão.** A home anterior destaca o mensal e cita o anual logo abaixo, a home nova abre no anual com o mensal ao lado e o checkout lista o mensal primeiro. O plano escolhido na home nova segue no link do cadastro (`?plan=annual` ou `?plan=monthly`): o Checkout abre nele, ou no mensal se nada foi escolhido. O experimento e o site padrão continuam destacando o anual.
- **A home muda junto.** Com `C` oficial, `/` mostra a home nova (`HomeV3`), que fala do cartão no teste. Nos outros casos, inclusive no experimento, mostra a anterior (`HomeV2`). As duas ficam sempre em `/v3` e `/home-v2`, fora da busca.
- **A página de preços sai do caminho.** Com `C` oficial, `/precos` e `/en/pricing` levam à seção de preço da home, com os parâmetros do link. Nas outras ofertas a página volta sozinha. Ela fica fora do sitemap e com `noindex` em todos os casos.
- **Reembolso à vista.** A seção de preço e as perguntas da home nova e a tela de planos do app dizem que dá para pedir o valor de volta por e-mail, como no item 7 dos Termos.
- **Do cadastro direto ao Stripe.** Em `C`, o formulário de cadastro não mostra as condições. Logo depois da conta, o app abre o Checkout sozinho, uma vez por aba. Quem volta sem confirmar vê a tela de planos, com as condições e o reembolso. Quem confirma vê "Liberando seu acesso à Jarvi…" até o webhook chegar e entra no app, sem entrevista.
- **Troca para o anual na página do Stripe.** O Checkout do mensal oferece o anual. A API aceita essa troca, na mesma moeda, e recusa qualquer outro preço.
- **Trocar a oferta só muda as próximas contas.** Cada conta conserva as condições com que foi criada. Contas anteriores ao modo oficial não mudam. Se a oferta mudar com o cadastro aberto, a pessoa vê as novas condições antes de criar a conta.
- **Condições vistas.** Uma conta nova pelo navegador só é criada se o formulário mostrou a oferta de hoje. Se ela ligou ou mudou com a página aberta, a API responde `OFFER_CHANGED`, a página mostra as condições novas e a pessoa confirma. O código do WhatsApp continua valendo. Quem abre `/login` ou `/login/whatsapp` não vê as condições da oferta oficial, porque já deve ter conta. Elas aparecem ali só quando a API responde que o acesso é de uma conta nova, antes de criá-la.
- **Travas.** B e C exigem na API as duas aprovações (`JARVI_CHATGPT_TERMS_V2_APPROVED` e `JARVI_CHATGPT_CREDIT_ONLY_VERIFIED`), `APP_URL` em HTTPS, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_ID` e `STRIPE_PRICE_ID_ANNUAL`. Se faltar algo, as contas novas recebem Grátis e Pro, o site acompanha e a API registra `[official offer]` no log.
- **O site pergunta à API** em `GET /api/subscriptions/official-offer` e guarda a resposta por 60 segundos. `204` significa Grátis e Pro. Se a API não responder, o site mantém a última oferta conhecida ou, na falta dela, a da própria variável com a tabela pública de preços.
- **Apps de iOS e Android.** Contas criadas no app continuam com sete dias sem cartão e depois Grátis, porque o app não vende assinatura. Contas C criadas na web são respeitadas no app a partir da versão que inclui a tela de acesso pendente.
- **Voltar depois de cancelar.** Em B e C, quem teve a assinatura encerrada (`canceled` ou `incomplete_expired`) pode assinar de novo com a mesma conta. O Checkout reutiliza o cliente do Stripe, não oferece outro teste e cobra na confirmação. Assinatura em atraso, pausada ou incompleta continua sendo resolvida no Portal, para não haver duas cobranças. A API informa isso em `canResubscribe`. O app mostra apenas que a assinatura está inativa, porque não vende.
- **Pausar.** Para voltar a Grátis e Pro, use `A` na API e no marketing. Não apague a variável da API enquanto houver contas em B ou C: sem ela e sem `JARVI_CHATGPT_OFFER_V2=drain`, o checkout dessas contas fecha.

### Só cartão de crédito

**Regra da Jarvi, confirmada em 24/12/2026: só cartão de crédito, no mensal ou no anual.**

A própria página do Stripe recusa débito e pré-pago, com o aviso "Cartões de débito não são aceitos.", antes de criar a assinatura ou cobrar. O código pede isso em cada Checkout com [`funding_types_blocked`](https://docs.stripe.com/changelog/dahlia/2026-08-26/adds-card-funding-type-filtering-to-checkout-sessions), então não é preciso criar regra do Radar, que também atingiria outros produtos da mesma conta do Stripe. Vale para todas as contas:

- **Assinar**, no cadastro, na volta de quem cancelou e nas contas antigas, do Grátis ou criadas no app nativo. O app web não usa mais Payment Links, que aceitam débito.
- **Trocar cartão**, em Pagamentos. É um Checkout de `mode: setup` (`POST /api/subscriptions/card`). Com cobrança atrasada, a API paga a fatura em aberto com o cartão novo, e a tela avisa antes.

O portal do Stripe não tem esse bloqueio e só permite trocar de plano se também permitir trocar o cartão. Por isso são [dois portais](STRIPE_SETUP.md#portais-da-jarvi): "Gerenciar Plano" abre um sem troca de plano nem de cartão, e "Trocar de plano" abre o outro direto na página do plano, que não tem campo de cartão.

- A opção exige a versão `2026-08-26.dahlia` da API do Stripe, definida só nessa chamada. A partir de `2026-09-30.endive`, `payment_method_types` deixa de existir no Checkout: ao subir a versão, usar `allowed_payment_method_types`.
- O Link fica desligado nessa página, porque o Stripe [não aplica o bloqueio](https://docs.stripe.com/payments/checkout/customization/card-brands) a quem paga com ele.
- Cartão de tipo desconhecido não pode ser bloqueado pela página. No cadastro, a API cancela a assinatura sem cobrança. Na volta de quem cancelou, a cobrança já aconteceu, então o acesso é liberado e a API registra um aviso no log.

**Onde o débito ainda passa.** Só para pagar uma cobrança que já falhou direto numa página do Stripe, que não oferece bloqueio (testado em 24/12/2026):

- na página da fatura em aberto, aberta pelo portal ou por e-mail do Stripe. No teste, o débito pagou aquela fatura e o cartão da assinatura não mudou;
- em "Trocar de plano", quando o cartão falha ao confirmar e o Stripe pede outra forma de pagamento.

Os bloqueios de lançamento de C e as condições de Stripe, termos e webhooks descritos abaixo também valem para o modo oficial. Os itens sobre campanha, chave do proxy e coortes valem só para o experimento.

### Testado no ambiente de teste em 24/12/2026

API local ligada ao sandbox "Staging Jarvi", com o tempo avançado pelo Stripe. Produto, preços em real e portal foram recriados lá com as mesmas regras. Nada da conta real foi usado.

| Situação | Resultado |
| --- | --- |
| Conta sem cartão | Sem acesso até concluir o Checkout. |
| Crédito, mensal | R$ 0 no cadastro, 7 dias exatos, R$ 34,90 cobrados sozinhos no fim. |
| Crédito, anual | R$ 0 no cadastro, R$ 298,80 cobrados uma vez após 7 dias. |
| Débito ou pré-pago no cadastro | A página recusa e avisa. Nenhuma assinatura é criada. Na mesma página, o crédito funciona. |
| Débito na volta de quem cancelou | A página recusa. Nada é cobrado. |
| Débito sem o bloqueio da página (proteção extra da API) | Assinatura cancelada em cerca de 1 s, sem cobrança e sem acesso. |
| Cancelar durante os 7 dias, pela API do app | Cancela na hora, sem cobrança, e o acesso termina. |
| Cobrança recusada no fim dos 7 dias | O acesso fecha e a fatura fica aberta. Paga com outro cartão, o acesso volta. |
| Mensal para anual no portal | R$ 266,97 na hora (troca no 10º dia pago), acesso mantido. |
| Anual para mensal no portal | Nada cobrado até o fim do ano pago; depois, R$ 34,90 por mês. |
| Cancelar no portal com mudança agendada | A mudança cai, o acesso segue até o fim do ano pago e então fecha, sem nova cobrança. |
| Excluir a conta com mudança agendada | Assinatura e mudança canceladas no Stripe na hora. A API não faz reembolso. |
| Voltar depois de cancelar | R$ 34,90 na hora, sem novo teste. |
| Débito ao assinar por uma conta antiga | A página recusa. O crédito paga R$ 34,90 na hora. Uma segunda assinatura é recusada. |
| Débito em "Trocar cartão" | A página recusa. |
| "Trocar cartão" com cobrança atrasada | Fatura paga com o cartão novo e acesso de volta em segundos. |
| "Gerenciar Plano" no portal novo | Mostra o cartão, sem opção de mudar. Cancelamento e faturas disponíveis. |
| Cartão falha em "Trocar de plano" | O Stripe pede outra forma de pagamento, e ali o débito passa. O plano já pago continua. |
| Aviso de compra repetido após trocar de plano | Aceito, sem voltar o plano antigo. |

O sandbox não cobre: as variáveis e o webhook de produção, preços em dólar, Apple Pay e Google Pay, cartão que pede confirmação do banco e o repasse da visita entre o site e o cadastro. O cadastro real da última etapa abaixo confere as variáveis, o webhook e o repasse.

### Ordem para ligar

1. Stripe, com autorização: criar o portal sem troca de plano nem de cartão ([conteúdo](STRIPE_SETUP.md#portais-da-jarvi)). Na API, definir `STRIPE_PORTAL_CONFIGURATION_ID` com o id criado e `STRIPE_PORTAL_PLAN_CONFIGURATION_ID` com o do outro portal. Conferir que `APP_URL` está definida em HTTPS: sem ela a oferta não liga e as contas novas recebem Grátis e Pro. Sem ela, quem paga em produção volta para `https://app.jarvi.life`, inclusive em outro ambiente com `NODE_ENV=production`; com um endereço inválido, a API recusa abrir o Stripe. Publicar API e web, com `JARVI_OFFICIAL_OFFER` ausente. A API vai primeiro: a web nova usa a rota nova de troca de cartão. Abrir os três botões de Pagamentos com uma conta paga.
2. Stripe, com autorização: desativar os dois Payment Links da Jarvi, que ainda aceitam débito.
3. Publicar o marketing, ainda com `JARVI_OFFICIAL_OFFER` ausente. Os Termos novos entram no ar aqui e já falam do cartão no teste: fazer os passos 3 a 5 em seguida, no mesmo dia.
4. Na API, definir `JARVI_CHATGPT_TERMS_V2_APPROVED=true` e `JARVI_CHATGPT_CREDIT_ONLY_VERIFIED=true`, conferir as outras travas e definir `JARVI_OFFICIAL_OFFER=C`. O endpoint acima deve devolver `variant: C`, `monthly: 3490` e `annual: 29880`.
5. No marketing, definir `JARVI_OFFICIAL_OFFER=C` e `JARVI_CHATGPT_API_ORIGIN`, e publicar de novo.
6. Fazer um cadastro real até o Stripe e confirmar que o webhook libera o acesso.

## O que muda para o visitante

A abertura e a chamada final da home são iguais nas três variantes. Na home, os termos da oferta aparecem na seção de planos. Nessa seção e em `/precos`, A mantém “Seu ritmo, seu plano.”, como fora do experimento. B e C usam “Comece com Jarvi”. A comparação com uma caixa de bombons e um refrigerante de 2 L só aparece na oferta anual de R$ 298,80 (R$ 24,90 por mês). É uma possibilidade que depende da loja e das promoções. Ao selecionar o mensal, mudar de moeda ou receber outra cotação anual, a descrição é neutra. O cartão único de B e C reúne o início do teste, a condição de cartão, as regras de cobrança e cancelamento, o equivalente mensal e o total anual. No seletor mensal de `/precos`, aparece o valor mensal da cotação.

| Etapa | A · atual | B · só Pro sem cartão no teste | C · só Pro com cartão de crédito no teste |
| --- | --- | --- | --- |
| Planos na home, preços e cadastro | Grátis limitado e Pro. Ambos levam ao cadastro. | Uma oferta Pro, com aviso de que o acesso acaba ao fim do teste. | Uma oferta Pro, com aviso de cartão, cobrança automática e cancelamento. |
| Primeiro acesso | Pro por sete dias desde a criação da conta, sem cartão, inclusive antes de verificar o e-mail. | Mesmo teste interno de A. | O cadastro e a verificação continuam disponíveis. Sem acesso ao onboarding ou ao produto até a confirmação do Stripe. |
| Assinatura | Upgrade voluntário pelo Checkout do servidor, só com crédito. | Ao fim dos sete dias, Checkout pago mensal ou anual para continuar. Sem segundo teste. | Checkout de assinatura com cartão obrigatório e sete dias sem cobrança. A confirmação inicia o teste no Stripe. |
| Fim do teste | Sem compra, continuam os limites do Grátis. | Sem assinatura, o acesso termina. O teste interno não gera cobrança. | Sem cancelamento, começa a cobrança automática no intervalo escolhido. |
| Cancelamento | Em Gerenciar Plano, no Portal. | Não há assinatura para cancelar no teste. Após a compra, gestão no Portal. | Durante o teste, confirmação em Gerenciar Plano ou Pagamentos na web e em Ajustes no app. Também é possível cancelar antes de concluir o onboarding nas duas superfícies. A API cancela imediatamente e o acesso termina. Depois do teste, gestão no Portal. |

**Decisão para B**. Só oferecemos o Checkout após o prazo, de modo que a pessoa tenha os sete dias completos e escolha quando pagar. Não há compra antecipada ou renovação automática do teste interno. B e C não têm extensão nem retorno ao plano gratuito. A assinatura paga é recorrente. Cancelamento de assinatura já paga e recuperação após inadimplência dependem das regras do Portal. Quem teve a assinatura encerrada pode assinar de novo, sem outro trial.

**Superfícies**. Desktop e navegador móvel usam o app web. O Expo de iOS e Android consulta o mesmo status por conta antes do onboarding e ao voltar ao primeiro plano, sem sorteio, venda ou link de compra no app. B vencido e C antes do cartão permitem atualizar o acesso, sair e solicitar a exclusão da conta com confirmação. As contas bloqueadas ainda podem desconectar Gmail e Google Calendar. A sincronização de mensagens e de agenda fica suspensa durante o bloqueio. A contratação começa na web. O cancelamento no app depende da resposta da API. Validar a descoberta desse fluxo antes de liberar o app. Uma instalação direta pela loja sem vínculo com o cadastro web permanece fora da amostra. A mantém o atalho original da loja, B e C encaminham ao cadastro web. Isso pode afetar a comparação em celulares.

A regra dos sete dias está nos controladores de autenticação e de onboarding, em `planService.ts` e no FAQ da página de preços. A referência a 14 dias em [STRIPE_SETUP.md](STRIPE_SETUP.md) está desatualizada. O Checkout do servidor não definia um trial. A rota de assinatura direta espelha um trial interno ainda válido. Nenhuma delas demonstra quais condições estão ativas nos Payment Links.

A tabela pública em [pricingData.ts](../packages/marketing/app/%5Blocale%5D/%28site%29/precos/pricingData.ts) exibe R$ 34,90/mês ou R$ 298,80/ano e US$ 6/mês ou US$ 48/ano. B e C só mostram cotações de preços recorrentes ativos, lidas com a resolução de moeda existente. O total do período e a moeda são conferidos novamente pelo servidor. Um valor de reserva da interface nunca autoriza a compra em B ou C.

**Bloqueio de lançamento de C**. O tipo `card` do Checkout permite diferentes [tipos de cartão](https://docs.stripe.com/api/payment_methods/object). O webhook só libera o acesso se o método padrão da assinatura confirmar `card.funding=credit`. Débito, pré-pago, tipo desconhecido ou ausente não passam. Essa verificação é posterior à criação da assinatura. Se os termos ou o cartão forem incompatíveis, o servidor bloqueia o acesso, solicita o cancelamento e só permite outra tentativa depois de confirmar o encerramento da assinatura recusada. Desde 24/12/2026 a página do Stripe recusa débito e pré-pago antes de criar a assinatura, comprovado no ambiente de teste ([detalhes](#só-cartão-de-crédito)). A chave `JARVI_CHATGPT_CREDIT_ONLY_VERIFIED` é uma trava de lançamento da Jarvi, não configura o Stripe. Pode ser ligada ao lançar esta versão da API.

O item 7 dos [Termos](../packages/marketing/content/legal/pt-BR/terms.mdx), em português e inglês, descreve teste, renovação, troca de plano, cancelamento e reembolso a pedido. O texto vale para a oferta C. Ele não descreve B, que não pede cartão: revisar antes de escolher B. Em particular, o Portal pode ter regras diferentes das da API. O evento de aviso antes do fim do trial hoje só gera log no backend. Não há promessa de lembrete ou tolerância. O reembolso é manual, a pedido. Consultar a documentação do Stripe sobre [Checkout com trial](https://docs.stripe.com/payments/checkout/free-trials), [criação da sessão](https://docs.stripe.com/api/checkout/sessions/create) e [cancelamento](https://docs.stripe.com/billing/subscriptions/cancel).

## Distribuição e identidade

- Só a chegada na home, incluindo o redirecionamento para `/en`, com `utm_source=chatgpt`, `utm_medium=cpc` e o **valor resolvido da campanha autorizada** pode gerar nova exposição. `{campaign_id}` literal, UTMs duplicadas, um link direto para preços, um prefetch detectado e `oppref` sozinho não iniciam o teste.
- O proxy Next consulta o backend com uma chave privada. O servidor sorteia A, B ou C com probabilidade de 1/3 por novo visitante. Essa divisão igual é a proposta para os três grupos. A contagem observada pode variar. Um UUID aleatório em cookie primário por 90 dias, compartilhado em `.jarvi.life`, recupera a mesma linha em `chatgpt_offer_v2_visits`. A página recebe preços pelo proxy e a resposta é privada. O cookie contém o UUID, a variante para exibição e a campanha codificada. A API determina a variante a partir da visita armazenada. UTMs divergentes podem interromper a transferência. Nenhum parâmetro ou cookie comprova identidade.
- A visita pode vincular uma nova conta no INSERT, com índice único em `users.offer_v2_visit_id`. Abrir o link como usuário existente não altera o plano nem a coorte dessa conta. Após o cadastro, o banco e a sessão autenticada prevalecem até em outro aparelho. B e C não recebem extensão de trial, Payment Link ou assinatura direta. A aplicação exige a confirmação assinada do Checkout, a sessão reservada para a conta, o cliente, a variante, o preço e a assinatura correspondentes. B exige pagamento positivo confirmado sem novo trial. C exige cartão de crédito, total inicial zero e trial de sete dias. Na volta após o encerramento, B e C exigem pagamento confirmado e nenhum trial. Retornar com `?checkout=success` apenas atualiza o status.
- O sufixo `.paused` interrompe o repasse ao cadastro depois de um uso ou de uma mudança de origem. O servidor recusa a reutilização, inclusive depois da exclusão da conta. Se a visita mudar entre a abertura do formulário e o envio, é preciso conferir as condições de novo. O login por Google ou WhatsApp também pode criar contas: no experimento, exibe os termos desde o começo; na oferta oficial, só depois que a API responde que não existe conta. A web verifica a sessão ao consultar a assinatura e ao iniciar uma ação de cobrança. Uma troca de conta em outra aba provoca recarga antes de continuar.
- A chave original de atribuição, os links com idioma e UTMs, o Pixel, o CAPI e o PostHog foram mantidos. Nos testes sintéticos, o navegador incluiu `oppref` na requisição e o backend persistiu o campo em uma base descartável. Isso não demonstra entrega real, associação ao anúncio nem deduplicação do Ads. A verificação por link de e-mail ainda chama o pixel sem ID explícito. Confirmar o pareamento de IDs por método. Não enviar UUID de visita, e-mail ou dados de cartão como parâmetro de campanha.
- O denominador é um navegador elegível ao qual o servidor atribuiu uma oferta. Inclui abandonos e logins posteriores de contas existentes. Não identifica pessoas únicas nem garante uma impressão visível. Cookies bloqueados ou apagados, aparelhos distintos, bots e timeouts podem causar perda de vínculo ou duplicação. Monitorar esses desvios e a divisão por idioma. Uma nova origem explícita interrompe o repasse da visita anterior. O teste cobre a aquisição pela web. Não distribui visitas em apps nativos.

## Falhas de cobrança e exclusão

O servidor grava pendências de cancelamento e expiração em `chatgpt_offer_v2_cleanup` antes de chamar o Stripe. A fila guarda os identificadores da visita, da conta, da sessão e da assinatura disponíveis e o motivo da operação. A cada minuto o servidor tenta novamente até 20 operações pendentes, inclusive em pausa. Após concluir a operação, retira a pendência da fila. Validar a retenção desses identificadores e monitorar pendências persistentes antes de ligar o experimento.

- Uma falha assíncrona de B exige nova consulta à sessão. Se o pagamento já foi confirmado, o servidor conserva a assinatura e reconcilia o acesso. Se continua sem pagamento, encerra a assinatura recusada antes de liberar outro checkout.
- A exclusão de uma conta do experimento bloqueia novas sessões. O servidor tenta expirar a sessão aberta ou cancelar a assinatura criada, mesmo antes do webhook. A exclusão pode prosseguir com o provedor indisponível se a obrigação ficou registrada. Uma falha ao gravar a pendência interrompe a exclusão. A fila é independente da conta e preserva o vínculo das assinaturas verificadas para medir eventos posteriores.
- A tela de retorno consulta o status. Verificar a fila e os erros de webhook se a confirmação demorar. Um cancelamento solicitado durante o teste de C exige que o teste ainda esteja vigente no Stripe.

## Leitura dos resultados

A métrica proposta é **pagantes únicos por visitante até D+14**. Fixar a janela antes do início. O relógio começa em `exposed_ms`, em UTC. A janela é igual nos três grupos e exclui o instante exato do dia 14. Cada visitante precisa ter 14 dias completos no corte, incluindo quem não comprou. Não encurtar a janela para um grupo, nem comparar conversão por cadastro ou por trial como métrica principal.

Executar a [consulta de coortes](../packages/backend/scripts/chatgpt-offer.sql) em uma réplica ou exportação autorizada, vinculando `:as_of_ms` ao instante de corte em milissegundos Unix. Por exemplo, com PostgreSQL, usar a variável numérica `as_of_ms` do psql. A consulta somente lê. Separar resultados por campanha e variante.

| Evidência | Uso |
| --- | --- |
| `chatgpt_offer_v2_visits` | Uma primeira exposição por UUID. O PostHog mantém pageviews. A propriedade `chatgpt_pro_v2` identifica a oferta em `cta_clicked` quando disponível e nos eventos de cadastro e pagamento vinculados. |
| `signup`, `trial_started` | Criação da conta, inclusive pendente de verificação. Trial interno em A e B e início informado pelo Stripe em C. |
| `offer_checkout_clicked` no PostHog | Intenção na web para A, B e C. `checkout_started` no banco é a criação da sessão de B e C. Payment Links de A não geram esse registro local. |
| `checkout_completed` | Associação por referência assinada. A rota direta autenticada de A registra `direct_subscription` separadamente e permite atribuir faturas. O vínculo histórico por e-mail recebe `checkout_unattributed` e fica fora das conversões. |
| `checkout_closed` | Encerramento operacional de uma assinatura recusada ou durante exclusão. Só o cancelamento de uma assinatura verificada entra na métrica de cancelamento. |
| `payment` | Somente `invoice.payment_succeeded` de assinatura vinculada, modo real e valor positivo. Deduplicar pelo ID da fatura, mesmo com IDs de webhook diferentes. Um visitante conta uma vez como pagante. Todas as faturas válidas somam receita bruta em centavos por moeda. |
| `payment_failed`, `cancel_scheduled`, `canceled` | Visitantes com falha, agendamento ou cancelamento efetivo, separadamente. A data de falha é a do evento do Stripe. Falhas repetidas da mesma fatura ou sessão contam uma única vez. Sair do checkout não é cancelar a assinatura. |

A receita é bruta, sem ajustes de reembolso, estorno, impostos ou tarifas. Não somar moedas. Revisar faturas sem referência, trocas de assinatura e eventos atrasados antes do fechamento. A consulta conta pagamentos observados mesmo que o visitante cancele depois. Os eventos do Ads e os eventos legados do PostHog não são a fonte contábil. Combinar previamente duração, tamanho de amostra e tolerância a queda de receita e aumento de cancelamentos. Esperar a maturação da última coorte e a reconciliação dos webhooks.

## Condições para iniciar

1. Confirmar o ID que substitui a macro da campanha ativa. Validar com uma chegada autorizada que o idioma, as UTMs e `oppref` atravessam o cadastro, inclusive em webviews. Não configurar `oppref` manualmente no anúncio.
2. Validar os termos e a comunicação antes de qualquer exposição. Conferir preços, moedas, intervalos, produtos, impostos, descontos, data da primeira cobrança, comunicações de fim de trial, cancelamento, reembolso e reativação. Verificar o Portal depois do período de teste. Manter a aprovação desligada enquanto houver pendências.
3. Em ambiente isolado autorizado, validar a migração PostgreSQL, a janela SQL, domínio de cookie e cache. Conferir `APP_URL`, `JWT_SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_ID` e `STRIPE_PRICE_ID_ANNUAL`, incluindo variantes USD quando usadas. Comparar os preços com os Payment Links atuais de A. Verificar em modo de teste do Stripe as duas periodicidades, B pago sem novo teste e C com cartão obrigatório e total inicial zero. Testar método padrão da assinatura, falha, retorno, repetição de sessão e cancelamento. Os testes aqui só usam mocks. Faturas de teste são intencionalmente excluídas da métrica real.
4. Confirmar entrega assinada de `checkout.session.completed`, `checkout.session.async_payment_succeeded` e `checkout.session.async_payment_failed` para métodos com confirmação tardia, `customer.subscription.created/updated/deleted`, `invoice.payment_succeeded` e `invoice.payment_failed`. Validar retentativas e a versão de payload. Monitorar erros de webhook e reconciliar sessões completas sem vínculo para evitar cobrança sem acesso. Testar em B falha seguida de sucesso tardio e repetição de webhooks em ordens diferentes. Em C testar a recusa de débito, pré-pago e categoria desconhecida antes de criar a assinatura. Simular indisponibilidade do Stripe durante exclusão e verificar as pendências após reinício. Sessões com resposta perdida há mais de 24 h requerem reconciliação antes de tentar outra compra.
5. Preparar web, mobile, API e marketing com o teste desligado. Definir no servidor da API `JARVI_CHATGPT_CAMPAIGN` com o ID confirmado. Definir `JARVI_CHATGPT_PROXY_KEY` como segredo exclusivo compartilhado entre o proxy de marketing e a API, e `JARVI_CHATGPT_API_ORIGIN` no servidor de marketing com a origem HTTPS da API, sem o caminho `/api`. Nunca expor a chave como variável pública. Após as aprovações, definir `JARVI_CHATGPT_TERMS_V2_APPROVED=true` e, só com a restrição de crédito verificada, `JARVI_CHATGPT_CREDIT_ONLY_VERIFIED=true` na API. Só então usar `JARVI_CHATGPT_OFFER_V2=running` na API e por último no marketing.
6. Para pausar, usar `drain` na API e desligar o marketing. Isso preserva as contas já vinculadas e permite concluir o checkout pendente. Para bloquear também novas sessões de B e C, retirar a opção na API. Sessões já abertas no Stripe podem continuar válidas. A pausa não cancela cobranças, não concede um segundo teste e não apaga dados. Manter webhooks, processamento das pendências e gestão de assinaturas. Planejar o tratamento de contas pendentes antes de retirar o código.

## Verificação local

- Na raiz, executar `npm run build:shared`. Em `packages/backend`, rodar `node -r ts-node/register/transpile-only --test src/services/chatgptOffer.test.ts src/services/officialOffer.test.ts src/controllers/onboardingController.test.ts src/services/planService.test.ts src/routes/webhookRoutes.test.ts src/routes/userRoutes.test.ts src/services/googleCalendar/sync.test.ts`. O teste cria SQLite em memória, substitui recursos do SDK Stripe e assina eventos sintéticos localmente, inclusive os que exercitam o filtro de modo real.
- Na raiz, usar `npm run check:locales -w @jarvi/web`, `VITE_API_URL=http://jarvi.test VITE_EMIT_PRODUCT_ANALYTICS=false npm run build:web` e o build de marketing com Next, usando fontes locais simuladas. Rodar `node scripts/check-chatgpt-offer.mjs` (experimento), `node scripts/check-official-offer.mjs` (oferta oficial) e `npm run check:interactions -w @jarvi/web`. Definir `CHROMIUM_PATH` se necessário. A checagem de ofertas usa o Next local e uma API simulada. Ela compara a abertura e a chamada final da home nas três variantes e inclui troca de conta e visita entre abas. O app é servido pelos arquivos compilados no Playwright. As portas de localhost compartilham cookies, sem provar o comportamento entre domínios reais.

- Dentro de `packages/mobile`, executar `npm run check`. Se o Watchman estiver indisponível, rodar `npm run typecheck && npm run lint && npm run check:locales && npm test -- --watchman=false --runInBand`. A suíte cobre estados da conta, temas e idiomas em componentes React Native. Ainda falta validação em aparelhos físicos e com uma assinatura de teste passando da web ao app.
