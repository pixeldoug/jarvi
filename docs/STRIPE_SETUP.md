# Stripe Subscription Setup

Este guia explica como configurar o Stripe para gerenciar assinaturas no Jarvi.

## Visão Geral

O Jarvi usa Stripe para:
- Processar pagamentos recorrentes (mensal)
- Espelhar o fim do trial interno (quando o usuário adiciona cartão)
- Enviar notificações de fim de trial (3 dias antes)
- Gerenciar status da assinatura
- (Opcional) Usar Payment Links/Checkout para upgrade fora do app

## Configuração no Stripe Dashboard

### 1. Criar Produto e Preço

1. Acesse [dashboard.stripe.com](https://dashboard.stripe.com)
2. Vá em **Products** → **Add product**
3. Configure:
   - **Name**: Jarvi Pro
   - **Pricing**: R$ 29,00 (ou seu valor)
   - **Billing period**: Monthly
4. Copie o **Price ID** (`price_...`)

### 2. Obter API Keys

1. Vá em **Developers** → **API keys**
2. Copie:
   - **Publishable key** (`pk_test_...` ou `pk_live_...`)
   - **Secret key** (`sk_test_...` ou `sk_live_...`)

### 3. Configurar Webhook (Produção)

1. Vá em **Developers** → **Webhooks**
2. Clique em **Add endpoint**
3. Configure:
   - **URL**: `https://seu-backend.com/webhooks/stripe`
   - **Events**:
     - `checkout.session.completed` (necessário para Payment Links/Checkout)
     - `customer.subscription.trial_will_end`
     - `customer.subscription.updated`
     - `customer.subscription.deleted`
     - `invoice.payment_succeeded`
     - `invoice.payment_failed`
4. Copie o **Webhook signing secret** (`whsec_...`)

## Variáveis de Ambiente

### Backend (`packages/backend/.env`)

```env
# Stripe
STRIPE_SECRET_KEY=sk_test_sua_chave_aqui
STRIPE_WEBHOOK_SECRET=whsec_sua_chave_aqui
STRIPE_PRICE_ID=price_atual,price_antigo,...        # mensal (o primeiro é o que se vende hoje)
STRIPE_PRICE_ID_ANNUAL=price_atual,price_antigo     # anual (opcional)
STRIPE_PRICE_ID_LIFETIME=price_...                  # vitalício (opcional)

# Preço para quem usa o app em inglês (liga a cobrança em dólar)
STRIPE_PRICE_ID_USD=price_atual                     # mensal
STRIPE_PRICE_ID_ANNUAL_USD=price_atual              # anual
STRIPE_PRICE_ID_LIFETIME_USD=price_...              # vitalício
```

Cada variável aceita **vários ids separados por vírgula**: o primeiro é o preço vendido hoje; os seguintes são preços antigos cujos assinantes continuam sendo reconhecidos (`detectPlanType`). Preços atuais (desde novembro de 2026, produto Jarvi):

| Plano | Real | Dólar | Price id |
|---|---|---|---|
| Mensal | R$ 34,90 | US$ 6 | `price_1UhGZkGES2JJaug6MASJKzkM` |
| Anual | R$ 298,80 | US$ 48 | `price_1UhGZpGES2JJaug6rBabzCzO` |

Preços antigos (não se vendem mais; vão **depois** da vírgula enquanto tiverem assinantes):

| Plano | Valor | Price id |
|---|---|---|
| Mensal | R$ 24,90 | `price_1THvbjGES2JJaug6TW2KS4yM` |
| Mensal | R$ 12,90 (arquivado) | `price_1SsknGGES2JJaug6NKZcjdZ4` |
| Anual | R$ 249,00 | `price_1THvfMGES2JJaug6pO0OsKmQ` |
| Anual | R$ 298,80 (julho de 2026, só real) | `price_1TwTFGGES2JJaug6yjFaRwg0` |
| Mensal | US$ 4,99 | `price_1UY5OVGES2JJaug6ny4cXjd0` |
| Anual | US$ 49,99 | `price_1UY5OWGES2JJaug6VqssNAWM` |

Quem assina um preço fora dessas listas continua Pro (o plano depende do status da assinatura), só fica sem o nome certo do plano: o app web mostra "Pro" e o app do celular mostra "Mensal".

Os dois têm **real e dólar no mesmo preço** (Stripe "currency options"). Então o mesmo id vai em `STRIPE_PRICE_ID` e em `STRIPE_PRICE_ID_USD` (e o anual nas duas variáveis do anual): o servidor escolhe a moeda e passa `currency` ao Stripe.

### Preços em dólar (en-US)

Moeda é decisão de mercado ([0005-i18n](decisions/0005-i18n.md)): quem tem `users.locale = 'en-US'` paga em USD, os demais em BRL.

- Use preços com real **e** dólar (currency options) e grave o mesmo id em `STRIPE_PRICE_ID_USD` / `STRIPE_PRICE_ID_ANNUAL_USD`. Um preço só em dólar também funciona.
- A troca para USD só liga quando `STRIPE_PRICE_ID_USD` existe. Sem ela, quem usa en-US continua pagando em reais. Se só o mensal em USD existir, o anual cai no preço em BRL; o app web não mostra moedas misturadas e cai nos valores fixos em reais, então crie os dois.
- A moeda vem do idioma **guardado** do usuário (`users.locale`), não do header da requisição. O idioma da página do Stripe (Checkout e Portal) segue o idioma da tela (`pt-BR` ou `en`).
- `detectPlanType` reconhece os ids nas duas moedas, então `/api/subscriptions/status` devolve o `planType` certo para assinaturas em dólar.
- Os botões "Assinar" do app usam `POST /api/subscriptions/checkout`: o servidor cria a sessão do Checkout com o mesmo preço e a mesma moeda que `GET /api/subscriptions/prices` mostra. Os Payment Links ficam só de reserva; eles escolhem a moeda pelo **país** de quem paga (preços com currency options).
- O preço mostrado na tela vem de `GET /api/subscriptions/prices` (valor e moeda reais do Stripe, cache de 10 minutos no servidor), nunca escrito no código.

### Frontend (`packages/web/.env`)

```env
VITE_STRIPE_PUBLISHABLE_KEY=pk_test_sua_chave_aqui
# Reserva dos botões "Assinar": só são abertos quando o servidor não consegue criar o checkout
VITE_STRIPE_PAYMENT_LINK_URL=https://buy.stripe.com/4gMeVd0HIezdffQ3xMcEw0m          # mensal (reserva de quem paga em real)
VITE_STRIPE_PAYMENT_LINK_YEARLY_URL=https://buy.stripe.com/4gMfZheyybn14Bcd8mcEw0n   # anual (reserva de quem paga em real)

# Reserva de quem paga em dólar: só links de um preço só em USD (opcionais)
VITE_STRIPE_PAYMENT_LINK_URL_USD=https://buy.stripe.com/...
VITE_STRIPE_PAYMENT_LINK_YEARLY_URL_USD=https://buy.stripe.com/...
```

Um Payment Link escolhe a moeda pelo país de quem abre, não pela conta: o link mensal aberto do Brasil com a página em inglês cobra R$ 34,90 (QA, 15/12/2026). Por isso o app **não** usa os links em real como reserva de uma conta em dólar: sem as variáveis `_USD`, se o checkout do servidor falhar, o botão oferece "Tentar novamente" em vez de cobrar em reais quem viu US$. Só o checkout do servidor (`POST /api/subscriptions/checkout`, com `currency`) garante a moeda.

Ordem de publicação: backend (Railway) primeiro, app web (Vercel) depois. O app aceita a resposta de um backend anterior, que não manda `returnOrigin` (o comprador volta para `APP_URL`), mas esse backend ainda não recusa um segundo checkout de quem já assina (`409 ALREADY_SUBSCRIBED`).

O preço mostrado vem de `GET /api/subscriptions/prices`, na moeda da conta (dólar quando `STRIPE_PRICE_ID_USD` existe e a conta é en-US). Para ver um link na moeda de outro país: `?prefilled_email=teste%2Blocation_US%40example.com`.

### Ao mudar um preço

O preço **mostrado** e o preço **cobrado** saem do mesmo lugar: o primeiro id de `STRIPE_PRICE_ID` / `STRIPE_PRICE_ID_ANNUAL` no servidor. O app mostra esse preço (`GET /api/subscriptions/prices`) e o botão "Assinar" pede ao servidor um checkout desse mesmo preço (`POST /api/subscriptions/checkout`). Trocar o id no Railway muda os dois juntos.

Os Payment Links de `VITE_STRIPE_PAYMENT_LINK_*` (app web) são a **reserva**: o app só os abre quando o servidor não consegue criar o checkout, e registra `[plans] Server checkout unavailable` no console do navegador. Um Payment Link vende sempre o mesmo preço e nada confere se é o preço mostrado, então eles precisam acompanhar a troca. Em dezembro de 2026, quando os botões ainda abriam os links direto, o app mostrou R$ 34,90 e o Stripe cobrou R$ 24,90. Então, na ordem:

1. Stripe: criar o preço novo (com real e dólar) e um Payment Link novo para cada plano.
2. Railway: pôr o id novo **primeiro** em `STRIPE_PRICE_ID`, `STRIPE_PRICE_ID_ANNUAL` e nas variáveis `_USD`, mantendo os antigos depois da vírgula. A partir daqui o app já mostra e cobra o preço novo.
3. Vercel (app web): trocar `VITE_STRIPE_PAYMENT_LINK_URL` e `VITE_STRIPE_PAYMENT_LINK_YEARLY_URL` (e as variantes `_USD`, se existirem) e **fazer Redeploy** (variáveis `VITE_` entram no build).
4. Código: `FALLBACK_PRICES` em `packages/web/src/components/features/subscription/usePlanOptions.ts` e `PRICES` em `packages/marketing/app/[locale]/(site)/precos/pricingData.ts`. O preço anual por mês e o desconto do anual ("−29%") saem da conta mensal × 12 contra anual, com a mesma regra no site e no app (`annualSavingsPercent`); só `dailyUnder` ("menos de R$ 1 por dia") é digitado à mão: refazer a conta.
5. Stripe: desativar os Payment Links antigos e conferir a descrição do produto (ela aparece no checkout de todos os planos).
6. Conferir com uma conta Grátis: o valor em Configurações → Pagamentos e o valor na página do Stripe ao clicar em "Assinar".

Se o servidor não conseguir informar o mensal e o anual, o app mostra `FALLBACK_PRICES` e registra `[plans] Showing fallback prices` no console do navegador. Nos logs do Railway, o servidor registra `[stripe] … the plan is left out of /api/subscriptions/prices` quando falta o id ou o preço está arquivado, e `[stripe] Failed to load price` quando o Stripe não responde.

### Railway (Produção)

Adicione as mesmas variáveis na aba **Variables** do serviço backend no Railway.

## Desenvolvimento Local

Para desenvolvimento local, use o **Stripe CLI** para receber webhooks.

### Setup Rápido

```bash
# Executar script de setup (instala CLI e faz login)
npm run stripe:setup
```

### Setup Manual

1. **Instalar Stripe CLI**

   ```bash
   # macOS
   brew install stripe/stripe-cli/stripe
   
   # Linux
   # Veja: https://stripe.com/docs/stripe-cli#install
   ```

2. **Fazer login**

   ```bash
   stripe login
   ```

3. **Iniciar listener de webhooks**

   ```bash
   # Na raiz do projeto
   npm run stripe:listen
   
   # Ou diretamente
   stripe listen --forward-to localhost:3001/webhooks/stripe
   ```

   O CLI vai mostrar um webhook secret temporário:
   ```
   > Ready! Your webhook signing secret is whsec_xxxxxxxxxxxxx
   ```

   Use esse `whsec_` no seu `.env` local.

### Desenvolvimento com Stripe

Para rodar backend, frontend e listener de webhooks juntos:

```bash
npm run dev:stripe
```

### Testar Eventos

```bash
# Simular fim do trial (3 dias antes)
npm run stripe:trigger:trial-end

# Simular pagamento bem sucedido
npm run stripe:trigger:payment-success

# Simular falha no pagamento
npm run stripe:trigger:payment-failed
```

Ou diretamente com o CLI:

```bash
stripe trigger customer.subscription.trial_will_end
stripe trigger invoice.payment_succeeded
stripe trigger invoice.payment_failed
stripe trigger customer.subscription.deleted
```

## Fluxo de Assinatura

```
1. Usuário registra (Google OAuth ou email/senha)
2. Trial interno começa na criação da conta (14 dias)
3. Usuário usa o app sem cartão durante o trial
4. No final do trial, o app solicita cartão em /subscribe
5. Backend cria Stripe Customer + Subscription e espelha o fim do trial interno (sem conceder trial extra)
6. Stripe cobra o cartão no fim do trial (ou imediatamente se o trial já tiver terminado)
7. Se sucesso: status = `active`
8. Se falha: status = `past_due`, usuário notificado

### Fluxo atual: Checkout criado pelo servidor

Quando o usuário clica em "Assinar" (tela Pagamentos ou aviso de upgrade):

1. O app pede `POST /api/subscriptions/checkout` e vai para o Stripe na mesma aba (se o servidor não conseguir, abre o Payment Link de reserva)
2. Stripe cria um `checkout.session` (e, para assinaturas, uma `subscription`; o `customer` é o que o usuário já tinha, quando tinha)
3. O backend recebe o webhook `checkout.session.completed`
4. O backend identifica o usuário pelo `client_reference_id` assinado (ou, na falta dele, pelo email do checkout) e grava `stripe_customer_id` e `stripe_subscription_id`
5. A partir daí, os outros webhooks (`invoice.*` e `customer.subscription.*`) mantêm `subscription_status` sincronizado
6. O Stripe devolve o usuário para `/?checkout=success`; o app consulta o plano por alguns segundos e avisa quando o Pro está ativo
```

Um usuário pode ter mais de uma assinatura no mesmo `customer` do Stripe: um cartão recusado ou um boleto não pago deixam uma assinatura `incomplete`, que expira sozinha. A linha do usuário guarda uma só (`stripe_subscription_id`), então os webhooks seguem esta regra (`packages/backend/src/services/subscriptionLinking.ts`):

- `customer.subscription.created/updated`: a assinatura que já está na linha sempre sincroniza; outra só toma o lugar dela quando está `active` ou `trialing`.
- `customer.subscription.deleted` e `invoice.payment_failed`: só valem para a assinatura que está na linha.

Sem isso, a expiração de uma tentativa antiga devolveria ao Grátis quem está pagando.

## Status da Assinatura

| Status | Descrição |
|--------|-----------|
| `none` | Usuário nunca assinou |
| `trialing` | Em período de trial |
| `active` | Assinatura ativa e paga |
| `past_due` | Pagamento falhou, aguardando |
| `canceled` | Assinatura cancelada |

## Endpoints da API

### Criar Assinatura

```http
POST /api/subscriptions/create
Authorization: Bearer <token>
Content-Type: application/json

{
  "paymentMethodId": "pm_..."
}
```

### Verificar Status

```http
GET /api/subscriptions/status
Authorization: Bearer <token>
```

Resposta:
```json
{
  "status": "trialing",
  "trialEndsAt": "2024-02-01T00:00:00.000Z",
  "currentPeriodEnd": "2024-02-01T00:00:00.000Z",
  "isActive": true
}
```

### Cancelar Assinatura

```http
POST /api/subscriptions/cancel
Authorization: Bearer <token>
```

### Preços do usuário

```http
GET /api/subscriptions/prices
Authorization: Bearer <token>
```

Resposta (lida do Stripe com `prices.retrieve`, cache de 10 minutos; `prices` vazio quando o Stripe não está configurado; planos sem price id ficam de fora):
```json
{
  "currency": "BRL",
  "prices": [
    { "plan": "monthly", "amount": 3490, "currency": "BRL", "interval": "month" },
    { "plan": "annual", "amount": 29880, "currency": "BRL", "interval": "year" }
  ]
}
```

`amount` está em centavos (unidade mínima do Stripe). `interval` é `null` para o vitalício (pagamento único).

### Checkout na moeda do usuário

```http
POST /api/subscriptions/checkout
Authorization: Bearer <token>
Content-Type: application/json

{ "plan": "monthly", "successUrl": "https://app.jarvi.life/?checkout=success", "cancelUrl": "https://app.jarvi.life/?checkout=cancel" }
```

Resposta: `{ "url": "https://checkout.stripe.com/...", "currency": "USD", "returnOrigin": "https://app.jarvi.life" }`. `successUrl` e `cancelUrl` só são aceitas quando apontam para um dos nossos front ends (a mesma lista do CORS: `app.jarvi.life`, `FRONTEND_ORIGINS`, previews da Vercel) ou para `APP_URL`; senão o servidor usa `APP_URL/?checkout=success|cancel`. Em produção, sem um endereço nosso para a volta (e nunca `localhost`), o servidor recusa com `CHECKOUT_FAILED` em vez de cobrar e mandar o comprador para o lugar errado. O app web só usa `url` quando `returnOrigin` é o endereço dele; senão abre o Payment Link de reserva. Quem já tem uma assinatura ativa, em teste no Stripe ou com fatura em atraso (`past_due`) recebe `409 ALREADY_SUBSCRIBED` (o app leva ao portal de cobrança): um segundo checkout criaria uma segunda assinatura. Um boleto ainda não pago (`incomplete`) não bloqueia: a pessoa pode desistir dele e pagar com cartão; o app só avisa que há um pagamento aguardando confirmação. Na volta, o app lê `?checkout=success`, consulta o plano por alguns segundos (o webhook pode chegar depois do redirecionamento) e avisa quando o Pro está ativo. A sessão leva o mesmo `client_reference_id` assinado dos Payment Links, então o webhook `checkout.session.completed` liga a assinatura ao usuário do mesmo jeito.

### Portal de cobrança

`POST /api/subscriptions/portal` abre o Portal no idioma da tela (`X-Jarvi-Locale`, `pt-BR` ou `en`). O corpo leva `{ "returnUrl": "https://app.jarvi.life/..." }`, aceito pela mesma regra do checkout (um dos nossos front ends ou `APP_URL`); sem um endereço nosso para a volta, responde `500 PORTAL_FAILED`.

## Troubleshooting

### Webhook não está sendo recebido

1. Verifique se o Stripe CLI está rodando: `npm run stripe:listen`
2. Confirme que o backend está rodando na porta 3001
3. Verifique se o `STRIPE_WEBHOOK_SECRET` está correto

### Erro de assinatura

1. Verifique se `STRIPE_PRICE_ID` está configurado
2. Confirme que o produto existe no Stripe Dashboard
3. Verifique os logs do backend para erros detalhados

### Cartão recusado em teste

Use os cartões de teste do Stripe:
- **Sucesso**: `4242 4242 4242 4242`
- **Falha**: `4000 0000 0000 0002`
- **Requer autenticação**: `4000 0025 0000 3155`

Mais cartões: https://stripe.com/docs/testing#cards
