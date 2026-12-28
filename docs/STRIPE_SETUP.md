# Stripe Subscription Setup

Este guia explica como configurar o Stripe para gerenciar assinaturas no Jarvi.

## Visão Geral

O Jarvi usa Stripe para:
- Processar pagamentos recorrentes (mensal)
- Espelhar o fim do trial interno (quando o usuário adiciona cartão)
- Enviar notificações de fim de trial (3 dias antes)
- Gerenciar status da assinatura
- Assinar e trocar de cartão numa página do Stripe que só aceita crédito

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
     - `checkout.session.completed` (assinatura e troca de cartão)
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

# Portais próprios da Jarvi (opcionais; sem elas, abre o portal padrão da conta)
STRIPE_PORTAL_CONFIGURATION_ID=bpc_...              # "Gerenciar Plano"
STRIPE_PORTAL_PLAN_CONFIGURATION_ID=bpc_...         # "Trocar de plano"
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
- `POST /api/subscriptions/checkout` cria a sessão do Checkout com a moeda da conta explícita.
- O preço mostrado na tela vem de `GET /api/subscriptions/prices` (valor e moeda reais do Stripe, cache de 10 minutos no servidor), nunca escrito no código.

### Frontend (`packages/web/.env`)

```env
VITE_STRIPE_PUBLISHABLE_KEY=pk_test_sua_chave_aqui
```

Os botões "Assinar" abrem o Checkout criado pela API. As variáveis `VITE_STRIPE_PAYMENT_LINK_*` e `VITE_STRIPE_BILLING_PORTAL_URL` não são mais lidas e podem ser apagadas na Vercel.

O preço mostrado vem de `GET /api/subscriptions/prices`, na moeda da conta (dólar quando `STRIPE_PRICE_ID_USD` existe e a conta é en-US).

### Portais da Jarvi

O portal padrão da conta não é da Jarvi. A Jarvi usa duas configurações próprias, porque o Stripe só permite trocar de plano num portal que também troca o cartão, e ali o débito passa ([regra](chatgpt-ads-pro.md#só-cartão-de-crédito)). O portal padrão não muda.

| Botão em Pagamentos | Página | Variável |
| --- | --- | --- |
| Gerenciar Plano | Portal com cancelamento, faturas e dados de cobrança | `STRIPE_PORTAL_CONFIGURATION_ID` |
| Trocar de plano | Portal aberto direto na página do plano (`flow_data`), sem campo de cartão | `STRIPE_PORTAL_PLAN_CONFIGURATION_ID` |
| Trocar cartão | Checkout de `mode: setup`, que recusa débito | nenhuma |

Sem a segunda variável, "Trocar de plano" abre o mesmo portal de "Gerenciar Plano".

**Portal de "Gerenciar Plano".** É o conteúdo abaixo com `"name": "Jarvi (sem cartão)"`, `"payment_method_update": { "enabled": false }` e `"subscription_update": { "enabled": false }`.

**Portal de "Trocar de plano".** Conteúdo (`POST /v1/billing_portal/configurations`):

```json
{
  "name": "Jarvi",
  "business_profile": {
    "headline": "Jarvi",
    "privacy_policy_url": "https://jarvi.life/politica-de-privacidade",
    "terms_of_service_url": "https://jarvi.life/termos-de-uso"
  },
  "default_return_url": "https://app.jarvi.life/",
  "login_page": { "enabled": false },
  "features": {
    "customer_update": { "enabled": true, "allowed_updates": ["name", "email", "address", "phone"] },
    "invoice_history": { "enabled": true },
    "payment_method_update": { "enabled": true, "payment_method_configuration": "pmc_..." },
    "subscription_cancel": {
      "enabled": true,
      "mode": "at_period_end",
      "proration_behavior": "none",
      "cancellation_reason": { "enabled": true, "options": ["too_expensive", "switched_service", "unused", "other"] }
    },
    "subscription_update": {
      "enabled": true,
      "default_allowed_updates": ["price"],
      "products": [{
        "product": "prod_...",
        "prices": ["price_1UhGZkGES2JJaug6MASJKzkM", "price_1UhGZpGES2JJaug6rBabzCzO"]
      }],
      "proration_behavior": "always_invoice",
      "schedule_at_period_end": { "conditions": [{ "type": "shortening_interval" }] },
      "trial_update_behavior": "continue_trial"
    }
  }
}
```

- **Do mensal para o anual:** vale na hora, mas a data de renovação não muda. A pessoa paga só os dias que faltam até completar um ano do início do mês em curso, menos o que não usou desse mês. Exemplo testado: assinatura cobrada em 31/12/2026 e troca em 10/01/2027 geram R$ 266,97 (290,61 − 23,64) e a renovação seguinte, de R$ 298,80, é em 31/12/2027.
- **Do anual para o mensal:** vale no fim do ano já pago, sem crédito nem devolução. Cancelar a assinatura ou excluir a conta também desfaz a mudança agendada.
- **Durante o teste grátis:** a troca mantém os 7 dias. O app não abre o portal nesse período, só oferece o cancelamento.
- **Igual ao portal atual:** dados de cobrança, faturas e cancelamento no fim do período.
- **Diferente do portal atual:** não aceita cupom, não oferece pausa e não tem página de login própria.
- **Assinantes de preços antigos:** podem mudar para os preços atuais, mas não voltar.

As trocas foram testadas no ambiente de teste em 24/12/2026 ([resultados](chatgpt-ads-pro.md#testado-no-ambiente-de-teste-em-24122026)). Para ligar: definir as duas variáveis no Railway e abrir os três botões com uma conta paga. Para desfazer, apagar as variáveis.

### Ao mudar um preço

O preço **mostrado** e o preço **cobrado** vêm do mesmo lugar: o primeiro id de `STRIPE_PRICE_ID` / `STRIPE_PRICE_ID_ANNUAL` (servidor). A lista de troca do portal e os valores de reserva são digitados à parte. Então, na ordem:

1. Stripe: criar o preço novo (com real e dólar).
2. Railway: pôr o id novo **primeiro** em `STRIPE_PRICE_ID`, `STRIPE_PRICE_ID_ANNUAL` e nas variáveis `_USD`, mantendo os antigos depois da vírgula.
3. Código: `FALLBACK_PRICES` em `packages/web/src/components/features/subscription/usePlanOptions.ts` e `PRICES` em `packages/marketing/app/[locale]/(site)/precos/pricingData.ts` (`annualPerMonth`, `annualDiscount` e `dailyUnder` são digitados à mão: refazer a conta).
4. Stripe: trocar os preços no portal de "Trocar de plano" e conferir a descrição do produto (ela aparece no checkout de todos os planos).
5. Conferir com uma conta Grátis: o valor em Configurações → Pagamentos e o valor na página do Stripe ao clicar em "Assinar".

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

### Checkout

Ao clicar em "Assinar":

1. A API cria a sessão e o app vai para o Stripe na mesma aba
2. Stripe cria um `checkout.session` (e, para assinaturas, um `customer` e `subscription`)
3. O backend recebe o webhook `checkout.session.completed`
4. O backend acha o usuário pela referência assinada (`client_reference_id`) e grava `stripe_customer_id` e `stripe_subscription_id`
5. A partir daí, os outros webhooks (`invoice.*` e `customer.subscription.*`) mantêm `subscription_status` sincronizado
```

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

Resposta: `{ "url": "https://checkout.stripe.com/...", "currency": "USD" }`. `successUrl` e `cancelUrl` só são aceitas quando apontam para `APP_URL`; senão o servidor usa `APP_URL/?checkout=success|cancel`. A sessão leva um `client_reference_id` assinado, que o webhook `checkout.session.completed` usa para ligar a assinatura ao usuário. Quem já tem assinatura em vigor ou com cobrança atrasada não consegue abrir outra.

### Trocar cartão

`POST /api/subscriptions/card` devolve `{ "url" }` de uma página do Stripe que só aceita crédito. O webhook `checkout.session.completed` passa o cartão novo para a assinatura e, se houver cobrança atrasada, paga a fatura em aberto com ele.

### Portal de cobrança

`POST /api/subscriptions/portal` abre o Portal no idioma da tela (`X-Jarvi-Locale`, `pt-BR` ou `en`). Com `{ "page": "plan" }`, abre só a troca entre mensal e anual.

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
