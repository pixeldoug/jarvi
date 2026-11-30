import OpenAI from 'openai';
import { DEFAULT_LOCALE, getUserLocale, type Locale } from '../i18n';
import { GmailEmail } from './gmailService';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface EmailTaskSuggestion {
  isActionable: boolean;
  title: string;
  description: string;
  priority: 'low' | 'medium' | 'high';
  due_date: string | null;
  category: string | null;
}

// ---------------------------------------------------------------------------
// OpenAI client
// ---------------------------------------------------------------------------

let openaiClient: OpenAI | null = null;

const getOpenAIClient = (): OpenAI => {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY environment variable is required');
  }
  if (!openaiClient) {
    openaiClient = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  }
  return openaiClient;
};

// Simple JSON extraction — gpt-4o-mini is ~6-8x cheaper than gpt-5.4-mini
// and plenty reliable for this schema. Do NOT upgrade without cost analysis.
const EMAIL_ANALYSIS_MODEL = 'gpt-4o-mini';

// ---------------------------------------------------------------------------
// System prompt
// ---------------------------------------------------------------------------

const SYSTEM_PROMPT_PT = `Você é um assistente de produtividade que analisa emails e decide se precisam virar tarefas.

REGRA PRINCIPAL: Em caso de dúvida, crie a tarefa. É melhor sugerir uma tarefa desnecessária do que perder algo importante.

ACIONÁVEL (isActionable: true):
- Pedidos diretos de ação de qualquer pessoa ("pode fazer X?", "precisa comprar", "responda até...")
- Prazos ou deadlines com consequência (conta encerrada, multa, expiração)
- Problemas que exigem resolução (armazenamento cheio, pagamento pendente, documento vencendo)
- Solicitações de reunião, aprovação ou revisão
- Qualquer email onde NÃO responder ou agir causa algum prejuízo

NÃO ACIONÁVEL (isActionable: false) — SOMENTE:
- Newsletters e digests de conteúdo sem pedido de ação
- Recibos/confirmações de compras já realizadas (apenas informativos)
- Notificações de redes sociais (curtidas, seguidores, comentários)
- Extratos bancários de movimentações já concluídas

EXEMPLOS:

Remetente: Aureliah Milagres | Assunto: Compras
Corpo: "Douglas, precisa comprar um VALE lá no Dr. Augusto pra fazer colageno e botox. URGENTE!"
→ {"isActionable":true,"title":"Comprar vale no Dr. Augusto (colageno e botox)","priority":"high","category":"Pessoal"}

Remetente: no-reply@dlocal.com | Assunto: Pedido Facebook_Direct_BR efetuado, finalize seu pagamento com PIX
Corpo: "Seu pedido está aguardando pagamento via PIX. Finalize para não perder."
→ {"isActionable":true,"title":"Finalizar pagamento PIX - Facebook Ads","priority":"high","category":"Financeiro"}

Remetente: iCloud | Assunto: Your iCloud storage is full
Corpo: "Your iCloud storage is full. Upgrade your plan or free up space."
→ {"isActionable":true,"title":"Resolver armazenamento iCloud cheio","priority":"medium","category":"Pessoal"}

Remetente: Avenue | Assunto: Mantenha sua Conta corrente ativa
Corpo: "Lembrete: aceite nossos termos até 27/04. Caso você não confirme, sua conta será encerrada."
→ {"isActionable":true,"title":"Aceitar termos da Avenue até 27/04","priority":"high","due_date":"2026-04-27","category":"Financeiro"}

Remetente: Meta for Business | Assunto: Seu recibo de fundos da Meta
Corpo: "Você adicionou R$88,78 à sua conta de anúncios."
→ {"isActionable":false}

Remetente: ben's bites | Assunto: Big lab leaks - Headless software
Corpo: "Newsletter semanal sobre IA..."
→ {"isActionable":false}

Prioridade:
- high: urgente, tem prazo próximo ou causa prejuízo se ignorado
- medium: importante, pode esperar alguns dias
- low: pode esperar mais de uma semana

Responda APENAS com JSON válido, sem texto adicional.`;

const SYSTEM_PROMPT_EN = `You are a productivity assistant that reads emails and decides whether they need to become tasks.

MAIN RULE: When in doubt, create the task. Suggesting an unnecessary task is better than missing something important.

ACTIONABLE (isActionable: true):
- Direct requests for action from anyone ("can you do X?", "need to buy", "reply by...")
- Deadlines with a consequence (account closed, fine, expiration)
- Problems that need fixing (storage full, payment pending, document expiring)
- Requests for a meeting, an approval or a review
- Any email where NOT replying or acting causes some harm

NOT ACTIONABLE (isActionable: false) — ONLY:
- Newsletters and content digests with no request for action
- Receipts/confirmations of purchases already made (informational only)
- Social media notifications (likes, followers, comments)
- Bank statements of transactions already completed

EXAMPLES:

From: Sarah Mitchell | Subject: Errands
Body: "Hey, can you grab a gift card at Dr. Patel's office for the skin treatment? URGENT!"
→ {"isActionable":true,"title":"Buy gift card at Dr. Patel's office","priority":"high","category":"Personal"}

From: billing@stripe.com | Subject: Your invoice is past due
Body: "Your invoice for Facebook Ads is past due. Pay now to avoid service interruption."
→ {"isActionable":true,"title":"Pay overdue Facebook Ads invoice","priority":"high","category":"Finance"}

From: iCloud | Subject: Your iCloud storage is full
Body: "Your iCloud storage is full. Upgrade your plan or free up space."
→ {"isActionable":true,"title":"Fix full iCloud storage","priority":"medium","category":"Personal"}

From: Chase | Subject: Keep your checking account active
Body: "Reminder: accept our updated terms by 04/27. If you don't confirm, your account will be closed."
→ {"isActionable":true,"title":"Accept Chase terms by 04/27","priority":"high","due_date":"2026-04-27","category":"Finance"}

From: Meta for Business | Subject: Your Meta funds receipt
Body: "You added $88.78 to your ad account."
→ {"isActionable":false}

From: ben's bites | Subject: Big lab leaks - Headless software
Body: "Weekly AI newsletter..."
→ {"isActionable":false}

Priority:
- high: urgent, has a close deadline or causes harm if ignored
- medium: important, can wait a few days
- low: can wait more than a week

Write "title", "description" and "category" in US English, whatever the email's language.

Reply ONLY with valid JSON, no extra text.`;

/** The user message for one email. pt-BR is unchanged (byte-identical). */
const buildUserMessage = (email: GmailEmail, today: string, locale: Locale): string =>
  locale === 'en-US'
    ? `Today's date: ${today}

From: ${email.from}
Subject: ${email.subject}
Email date: ${email.date}

Content:
${email.body || email.snippet}

Reply with JSON in this format:
{
  "isActionable": boolean,
  "title": "short, clear task title (if actionable)",
  "description": "description with the email's context (if actionable)",
  "priority": "low" | "medium" | "high",
  "due_date": "YYYY-MM-DD or null",
  "category": "category or null"
}`
    : `Data de hoje: ${today}

Remetente: ${email.from}
Assunto: ${email.subject}
Data do email: ${email.date}

Conteúdo:
${email.body || email.snippet}

Responda com JSON no formato:
{
  "isActionable": boolean,
  "title": "título curto e objetivo da tarefa (se acionável)",
  "description": "descrição com contexto do email (se acionável)",
  "priority": "low" | "medium" | "high",
  "due_date": "YYYY-MM-DD ou null",
  "category": "categoria ou null"
}`;

// ---------------------------------------------------------------------------
// Analysis function
// ---------------------------------------------------------------------------

/**
 * `locale` is the language the suggestion (title, description, category) is
 * written in, i.e. the user's (`users.locale`).
 */
export const analyzeEmail = async (
  email: GmailEmail,
  today: string,
  locale: Locale = DEFAULT_LOCALE,
): Promise<EmailTaskSuggestion> => {
  const client = getOpenAIClient();
  const userMessage = buildUserMessage(email, today, locale);

  const response = await client.chat.completions.create({
    model: EMAIL_ANALYSIS_MODEL,
    max_tokens: 512,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: locale === 'en-US' ? SYSTEM_PROMPT_EN : SYSTEM_PROMPT_PT },
      { role: 'user', content: userMessage },
    ],
  });

  const text = response.choices[0]?.message?.content?.trim();
  if (!text) return buildNonActionable();

  try {
    const parsed = JSON.parse(text) as Partial<EmailTaskSuggestion>;

    const result = {
      isActionable: Boolean(parsed.isActionable),
      title: typeof parsed.title === 'string' ? parsed.title.trim() : '',
      description: typeof parsed.description === 'string' ? parsed.description.trim() : '',
      priority: (['low', 'medium', 'high'] as const).includes(
        parsed.priority as 'low' | 'medium' | 'high',
      )
        ? (parsed.priority as 'low' | 'medium' | 'high')
        : 'medium',
      due_date: typeof parsed.due_date === 'string' && parsed.due_date !== 'null'
        ? parsed.due_date
        : null,
      category: typeof parsed.category === 'string' && parsed.category !== 'null'
        ? parsed.category
        : null,
    };

    console.log(`[gmailAnalysis] "${email.subject.slice(0, 60)}" → actionable=${result.isActionable} priority=${result.priority}`);
    return result;
  } catch (err) {
    console.error('[gmailAnalysisService] Failed to parse AI response:', err, text);
    return buildNonActionable();
  }
};

const buildNonActionable = (): EmailTaskSuggestion => ({
  isActionable: false,
  title: '',
  description: '',
  priority: 'low',
  due_date: null,
  category: null,
});

// ---------------------------------------------------------------------------
// Batch analysis
// ---------------------------------------------------------------------------

/**
 * Pass the user's `locale`, or their `userId` to look it up (`users.locale`);
 * with neither, suggestions come out in pt-BR.
 */
export const analyzeEmails = async (
  emails: GmailEmail[],
  options: { locale?: Locale; userId?: string } = {},
): Promise<Array<{ email: GmailEmail; suggestion: EmailTaskSuggestion; analyzed: boolean }>> => {
  const today = new Date().toISOString().split('T')[0];
  const locale = options.locale ?? (options.userId ? await getUserLocale(options.userId) : DEFAULT_LOCALE);
  const results: Array<{ email: GmailEmail; suggestion: EmailTaskSuggestion; analyzed: boolean }> = [];

  for (const email of emails) {
    try {
      const suggestion = await analyzeEmail(email, today, locale);
      results.push({ email, suggestion, analyzed: true });
    } catch (err) {
      console.error(`[gmailAnalysisService] Failed to analyze email ${email.id}:`, err);
      results.push({ email, suggestion: buildNonActionable(), analyzed: false });
    }
  }

  return results;
};
