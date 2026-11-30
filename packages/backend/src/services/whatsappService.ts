import twilio from 'twilio';
import { DEFAULT_LOCALE, isLocale, t, type Locale } from '../i18n';
import { formatDate, formatClockString } from '../i18n/format';
import { pickTemplate } from '../i18n/templates';

interface TaskConfirmationData {
  title: string;
  due_date?: string | null;
  time?: string | null;
  priority?: string | null;
}

let twilioClient: ReturnType<typeof twilio> | null = null;

const getTwilioCredentials = (): { accountSid: string; authToken: string } => {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;

  if (!accountSid || !authToken) {
    throw new Error('TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN environment variables are required');
  }

  return { accountSid, authToken };
};

const getTwilioClient = (): ReturnType<typeof twilio> => {
  const { accountSid, authToken } = getTwilioCredentials();

  if (!twilioClient) {
    twilioClient = twilio(accountSid, authToken);
  }

  return twilioClient;
};

const toWhatsappAddress = (value: string): string =>
  value.startsWith('whatsapp:') ? value : `whatsapp:${value}`;

const getTwilioWhatsappNumber = (): string => {
  const twilioNumber = process.env.TWILIO_WHATSAPP_NUMBER;

  if (!twilioNumber) {
    throw new Error('TWILIO_WHATSAPP_NUMBER environment variable is required');
  }

  return toWhatsappAddress(twilioNumber);
};

/** Calendar date in the locale's numeric style: pt-BR "24/04/2026", en-US "04/24/2026". */
const formatDueDateForLocale = (rawDueDate: unknown, locale: Locale): string | null => {
  if (rawDueDate == null) return null;

  // PostgreSQL driver returns DATE columns as Date objects; normalize to a calendar date.
  if (rawDueDate instanceof Date) {
    if (Number.isNaN(rawDueDate.getTime())) return null;
    const calendarDay = Date.UTC(
      rawDueDate.getFullYear(),
      rawDueDate.getMonth(),
      rawDueDate.getDate(),
    );
    return formatDate(calendarDay, locale, 'UTC');
  }

  const trimmed = String(rawDueDate).trim();
  if (!trimmed) return null;

  const isoDateMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoDateMatch) {
    const [, year, month, day] = isoDateMatch;
    return formatDate(Date.UTC(Number(year), Number(month) - 1, Number(day)), locale, 'UTC');
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return formatDate(parsed, locale);
};

const formatTimeForDisplay = (rawTime: unknown, locale: Locale): string | null => {
  if (rawTime == null) return null;
  const str = String(rawTime).trim();
  if (!str) return null;
  // PG TIME columns may come back as 'HH:MM:SS' — keep just HH:MM.
  return formatClockString(str.length >= 5 ? str.substring(0, 5) : str, locale);
};

/**
 * Twilio Content SID env name per template. Each one can have an English twin
 * in `<ENV>_EN_US` (src/i18n/templates.ts). Templates whose Portuguese SID is
 * hard-coded below keep it as the fallback when the env var is not set.
 */
export const TEMPLATE_ENV = {
  verificationCode: 'TWILIO_VERIFICATION_CODE_CONTENT_SID',
  taskReminder: 'TWILIO_TASK_REMINDER_CONTENT_SID',
  dailySummary: 'TWILIO_DAILY_SUMMARY_CONTENT_SID',
  dailySummaryToday: 'TWILIO_DAILY_SUMMARY_TODAY_CONTENT_SID',
  dailySummaryReminders: 'TWILIO_DAILY_SUMMARY_REMINDERS_CONTENT_SID',
  weeklyPlanning: 'TWILIO_WEEKLY_PLANNING_CONTENT_SID',
  onboardingWelcome: 'TWILIO_ONBOARDING_WELCOME_CONTENT_SID',
  onboardingRescue: 'TWILIO_ONBOARDING_RESCUE_CONTENT_SID',
} as const;

const VERIFICATION_CODE_TEMPLATE_SID = 'HX8830c6449781229c647abbc819285165';

/** Freeform body (only delivered inside the 24h window); `text` is already in the user's language. */
export const sendTextMessage = async (to: string, text: string): Promise<void> => {
  const client = getTwilioClient();

  await client.messages.create({
    from: getTwilioWhatsappNumber(),
    to: toWhatsappAddress(to),
    body: text,
  });
};

/** `locale`: the request/user language, so en-US gets the English template when configured. */
export const sendVerificationCode = async (
  to: string,
  code: string,
  locale: Locale | string | null = DEFAULT_LOCALE,
): Promise<void> => {
  const client = getTwilioClient();
  const { sid } = pickTemplate(TEMPLATE_ENV.verificationCode, locale, VERIFICATION_CODE_TEMPLATE_SID);

  await client.messages.create({
    from: getTwilioWhatsappNumber(),
    to: toWhatsappAddress(to),
    contentSid: sid,
    contentVariables: JSON.stringify({ '1': code }),
  });
};

// Approved Utility template ("task_reminder") — works both inside and outside
// the 24h customer-service window, unlike sendTextMessage's freeform body.
const TASK_REMINDER_TEMPLATE_SID = 'HX76262ae33884f71f46e7dd767ea26188';

/** Language the task_reminder template is sent in for this user ({{2}} must be written in it). */
export const resolveReminderTemplateLocale = (locale: Locale | string | null | undefined): Locale =>
  pickTemplate(TEMPLATE_ENV.taskReminder, locale, TASK_REMINDER_TEMPLATE_SID).locale;

/**
 * `scheduleLabel` must be written in `resolveReminderTemplateLocale(locale)`;
 * pass the same user `locale` here so the matching template is picked.
 */
export const sendReminderTemplateMessage = async (
  to: string,
  taskTitle: string,
  scheduleLabel: string,
  locale: Locale | string | null = DEFAULT_LOCALE,
): Promise<void> => {
  const client = getTwilioClient();
  const { sid } = pickTemplate(TEMPLATE_ENV.taskReminder, locale, TASK_REMINDER_TEMPLATE_SID);

  await client.messages.create({
    from: getTwilioWhatsappNumber(),
    to: toWhatsappAddress(to),
    contentSid: sid,
    contentVariables: JSON.stringify({ '1': taskTitle, '2': scheduleLabel }),
  });
};

/**
 * Approved Utility templates for the proactive "Resumo do Dia". One per
 * section combination, because Meta allows neither empty variables nor
 * conditionals — so "only tasks today" and "only reminders" need their own
 * body instead of a dead "Lembretes: nenhum" line.
 *
 *   daily_summary            Bom dia, {{1}}! ☀️ / Você tem {{2}} para ficar de olho hoje: / Hoje: {{3}} / Lembretes: {{4}} / Tenha um bom dia! 💜
 *   daily_summary_today      Bom dia, {{1}}! ☀️ / Você tem {{2}} para ficar de olho hoje: / Hoje: {{3}} / Tenha um bom dia! 💜
 *   daily_summary_reminders  Bom dia, {{1}}! ☀️ / Hoje você tem {{2}} para se lembrar: / {{3}} / Tenha um bom dia! 💜
 *
 * {{1}} first name · {{2}} "N coisas" · {{3}}/{{4}} items joined with " · ".
 *
 * All three are Utility (deliverable outside the 24h window, not subject to
 * Meta's marketing caps). Setting `reminders` to null makes
 * `dailySummaryService` fall back to the `full` template with a
 * "nada com vencimento hoje" Hoje line.
 *
 * The SIDs below are the Portuguese ones. English twins are read from
 * `TWILIO_DAILY_SUMMARY[_TODAY|_REMINDERS]_CONTENT_SID_EN_US`.
 */
export type DailySummaryTemplateVariant = 'full' | 'today' | 'reminders';

export const DAILY_SUMMARY_TEMPLATE_SIDS: Record<DailySummaryTemplateVariant, string | null> = {
  full: 'HX950bb9e0e1e2f0c1f236855d888e5808',
  today: 'HX6c2b7ef61f7dabde19771f1107bc7c22',
  reminders: 'HXcc2f4d5590eedc0971fe38d608a7c291',
};

const DAILY_SUMMARY_TEMPLATE_ENV: Record<DailySummaryTemplateVariant, string> = {
  full: TEMPLATE_ENV.dailySummary,
  today: TEMPLATE_ENV.dailySummaryToday,
  reminders: TEMPLATE_ENV.dailySummaryReminders,
};

/**
 * Language the Resumo do Dia goes out in for this user. Another language is
 * used only when both its `full` and `today` templates are configured, so a
 * summary never mixes languages; otherwise Portuguese.
 */
export const resolveDailySummaryTemplateLocale = (
  locale: Locale | string | null | undefined,
): Locale => {
  const full = pickTemplate(DAILY_SUMMARY_TEMPLATE_ENV.full, locale, DAILY_SUMMARY_TEMPLATE_SIDS.full);
  const today = pickTemplate(DAILY_SUMMARY_TEMPLATE_ENV.today, locale, DAILY_SUMMARY_TEMPLATE_SIDS.today);
  return full.locale === today.locale ? full.locale : DEFAULT_LOCALE;
};

/** SID of a variant written in `templateLocale`, or null when that one is not available. */
export const getDailySummaryTemplateSid = (
  variant: DailySummaryTemplateVariant,
  templateLocale: Locale = DEFAULT_LOCALE,
): string | null => {
  const picked = pickTemplate(
    DAILY_SUMMARY_TEMPLATE_ENV[variant],
    templateLocale,
    DAILY_SUMMARY_TEMPLATE_SIDS[variant],
  );
  return picked.locale === templateLocale ? picked.sid ?? null : null;
};

/**
 * Proactive "Resumo do Dia" message. Which template and what goes in each
 * variable is decided by the backend (`dailySummaryService`); this function
 * only transports it. Being a Utility template it is delivered outside the
 * 24h customer-service window, like task reminders.
 */
export const sendDailySummaryMessage = async (
  to: string,
  message: {
    variant: DailySummaryTemplateVariant;
    variables: Record<string, string>;
    /** Language the variables are written in (resolveDailySummaryTemplateLocale). Default pt-BR. */
    locale?: Locale;
  },
): Promise<void> => {
  const templateLocale = message.locale ?? DEFAULT_LOCALE;
  const contentSid = getDailySummaryTemplateSid(message.variant, templateLocale);
  if (!contentSid) {
    throw new Error(`Daily summary template "${message.variant}" (${templateLocale}) is not available`);
  }

  const client = getTwilioClient();
  await client.messages.create({
    from: getTwilioWhatsappNumber(),
    to: toWhatsappAddress(to),
    contentSid,
    contentVariables: JSON.stringify(message.variables),
  });
};

/**
 * Approved template for the proactive Sunday "Planejamento Semanal"
 * (`sunday_reminder`). Single variable: {{1}} = first name.
 *
 *   Olá, {{1}}! 💜 Amanhã é uma nova semana. Quer se preparar?
 *   Se quiser, me conta *3 coisas* … Eu anoto. Leva só 2 minutos.
 *
 * Meta categorised it as **Marketing** (it asks for a reply rather than
 * reporting account state), unlike the Utility daily-summary templates. That
 * means it is still deliverable outside the 24h window, but it counts against
 * Meta's marketing conversation caps and is not delivered to people who opted
 * out of marketing messages at the WhatsApp level. Re-submitting the same body
 * as Utility would just get recategorised again.
 */
export const WEEKLY_PLANNING_TEMPLATE_SID = 'HXed4f959387bd77323ed1af03aa2feea8';

/** Language the sunday_reminder template is sent in for this user. */
export const resolveWeeklyPlanningTemplateLocale = (
  locale: Locale | string | null | undefined,
): Locale => pickTemplate(TEMPLATE_ENV.weeklyPlanning, locale, WEEKLY_PLANNING_TEMPLATE_SID).locale;

export const sendWeeklyPlanningMessage = async (
  to: string,
  firstName: string,
  locale: Locale | string | null = DEFAULT_LOCALE,
): Promise<void> => {
  const client = getTwilioClient();
  const { sid } = pickTemplate(TEMPLATE_ENV.weeklyPlanning, locale, WEEKLY_PLANNING_TEMPLATE_SID);
  await client.messages.create({
    from: getTwilioWhatsappNumber(),
    to: toWhatsappAddress(to),
    contentSid: sid,
    contentVariables: JSON.stringify({ '1': firstName }),
  });
};

/** `locale`: the user's stored language (users.locale / req.locale). */
export const sendOnboardingWelcomeTemplate = async (
  to: string,
  name: string,
  locale: Locale | string | null = DEFAULT_LOCALE,
): Promise<void> => {
  const template = pickTemplate(TEMPLATE_ENV.onboardingWelcome, locale);
  const contentSid = template.sid;
  const safeName =
    name.slice(0, 40) || t(template.locale, 'whatsapp.onboardingWelcome.nameFallback');
  if (!contentSid) {
    console.warn(
      'TWILIO_ONBOARDING_WELCOME_CONTENT_SID is not set; skipping onboarding welcome WhatsApp.'
    );
    return;
  }

  const client = getTwilioClient();
  await client.messages.create({
    from: getTwilioWhatsappNumber(),
    to: toWhatsappAddress(to),
    contentSid,
    contentVariables: JSON.stringify({ '1': safeName }),
  });
};

/**
 * Onboarding rescue — nudge for people who confirmed the WhatsApp code but
 * never finished the wizard (never created their first tasks).
 *
 * Almost none of them ever *sent* a message to the Jarvi number (they only
 * typed the code on the site), so there is no 24h customer-service window
 * and a freeform body would not be delivered. The send therefore goes
 * through an approved Meta template (`TWILIO_ONBOARDING_RESCUE_CONTENT_SID`,
 * zero variables — the copy is the same for everyone, on purpose: we do not
 * know which screen most of them stopped at).
 *
 * `ONBOARDING_RESCUE_FREEFORM_FALLBACK=true` sends `ONBOARDING_RESCUE_BODY`
 * as plain text when no template SID is configured — dev/testing only, it
 * only reaches numbers that already talked to Jarvi in the last 24h.
 *
 * English twin of the template: `TWILIO_ONBOARDING_RESCUE_CONTENT_SID_EN_US`.
 */
/** Rescue copy (freeform body / stored preview) in a given language. */
export const onboardingRescueBody = (locale: Locale | string | null = DEFAULT_LOCALE): string =>
  t(locale, 'whatsapp.onboardingRescue.body');

/** Portuguese rescue copy, kept for existing imports. */
export const ONBOARDING_RESCUE_BODY = onboardingRescueBody(DEFAULT_LOCALE);

export type OnboardingRescueTransport = 'template' | 'freeform';

/** Which transport the rescue can use right now, or null when it must not send. */
export const resolveOnboardingRescueTransport = (): OnboardingRescueTransport | null => {
  if (process.env.TWILIO_ONBOARDING_RESCUE_CONTENT_SID?.trim()) return 'template';
  if ((process.env.ONBOARDING_RESCUE_FREEFORM_FALLBACK || '').toLowerCase() === 'true') {
    return 'freeform';
  }
  return null;
};

/**
 * Language the rescue reaches this user in: the template's language (English
 * only when its `_EN_US` SID is set), or the user's own for the freeform body.
 */
export const resolveOnboardingRescueLocale = (
  locale: Locale | string | null | undefined,
): Locale => {
  if (resolveOnboardingRescueTransport() === 'freeform') {
    return isLocale(locale) ? locale : DEFAULT_LOCALE;
  }
  return pickTemplate(TEMPLATE_ENV.onboardingRescue, locale).locale;
};

export const sendOnboardingRescueMessage = async (
  to: string,
  locale: Locale | string | null = DEFAULT_LOCALE,
): Promise<void> => {
  const transport = resolveOnboardingRescueTransport();
  if (!transport) {
    throw new Error(
      'TWILIO_ONBOARDING_RESCUE_CONTENT_SID is not set (and freeform fallback is off)',
    );
  }

  const client = getTwilioClient();
  if (transport === 'freeform') {
    await client.messages.create({
      from: getTwilioWhatsappNumber(),
      to: toWhatsappAddress(to),
      body: onboardingRescueBody(resolveOnboardingRescueLocale(locale)),
    });
    return;
  }

  await client.messages.create({
    from: getTwilioWhatsappNumber(),
    to: toWhatsappAddress(to),
    contentSid: pickTemplate(TEMPLATE_ENV.onboardingRescue, locale).sid,
  });
};

export const downloadMedia = async (mediaUrl: string): Promise<Buffer> => {
  const { accountSid, authToken } = getTwilioCredentials();
  const credentials = Buffer.from(`${accountSid}:${authToken}`).toString('base64');

  const response = await fetch(mediaUrl, {
    headers: {
      Authorization: `Basic ${credentials}`,
    },
  });

  if (!response.ok) {
    throw new Error(`Failed to download Twilio media. Status: ${response.status}`);
  }

  return Buffer.from(await response.arrayBuffer());
};

export const formatTaskConfirmation = (
  task: TaskConfirmationData,
  locale: Locale | string | null = DEFAULT_LOCALE,
): string => {
  const lang: Locale = isLocale(locale) ? locale : DEFAULT_LOCALE;
  const priorityEmoji: Record<string, string> = {
    low: '🟢',
    medium: '🟡',
    high: '🔴',
  };

  const priorityLabel: Record<string, string> = {
    low: t(lang, 'whatsapp.taskConfirmation.priority.low'),
    medium: t(lang, 'whatsapp.taskConfirmation.priority.medium'),
    high: t(lang, 'whatsapp.taskConfirmation.priority.high'),
  };

  const lines = [t(lang, 'whatsapp.taskConfirmation.title'), '', `📌 *${task.title}*`];

  if (task.due_date) {
    const formattedDueDate = formatDueDateForLocale(task.due_date, lang);
    if (formattedDueDate) {
      lines.push(`📅 ${formattedDueDate}`);
    }
  }

  if (task.time) {
    const formattedTime = formatTimeForDisplay(task.time, lang);
    if (formattedTime) {
      lines.push(`⏰ ${formattedTime}`);
    }
  }

  if (task.priority && priorityEmoji[task.priority]) {
    lines.push(`${priorityEmoji[task.priority]} ${priorityLabel[task.priority]}`);
  }

  lines.push('', t(lang, 'whatsapp.taskConfirmation.reply'));
  return lines.join('\n');
};
