/**
 * WhatsApp (Twilio Content API) template per language.
 *
 * Meta approves templates per language, so each Portuguese template env var
 * can have an English twin with the `_EN_US` suffix:
 *
 *   TWILIO_TEMPLATE_DAILY_SUMMARY_SID=HX...         (pt-BR, existing)
 *   TWILIO_TEMPLATE_DAILY_SUMMARY_SID_EN_US=HX...   (en-US, optional)
 *
 *   const sid = pickTemplateSid('TWILIO_ONBOARDING_WELCOME_CONTENT_SID', locale);
 *
 * Templates whose pt SID is hard-coded today (task reminder, daily summary,
 * weekly planning, verification code in services/whatsappService.ts) pass it
 * as `ptFallbackSid` and get an env name for the English twin only:
 *
 *   pickTemplateSid('TWILIO_TASK_REMINDER_CONTENT_SID', locale, TASK_REMINDER_TEMPLATE_SID)
 *   // en-US: TWILIO_TASK_REMINDER_CONTENT_SID_EN_US ?? TWILIO_TASK_REMINDER_CONTENT_SID ?? the constant
 *
 * en-US users get the `_EN_US` SID when it is set; otherwise (and for pt-BR)
 * the Portuguese SID. Returns undefined when neither is set, same as reading
 * `process.env[envName]` directly. When the result came from the fallback,
 * `pickTemplate` reports `locale: 'pt-BR'` so callers fill the template's
 * variables in the language the template is written in.
 */
import { DEFAULT_LOCALE, isLocale, type Locale } from './locale';

const suffixFor = (locale: Locale): string => locale.toUpperCase().replace('-', '_');

const envValue = (name: string): string | undefined => {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
};

export const pickTemplate = (
  envName: string,
  locale: Locale | string | null | undefined,
  ptFallbackSid?: string | null,
): { sid: string | undefined; locale: Locale } => {
  const resolved: Locale = isLocale(locale) ? locale : DEFAULT_LOCALE;
  if (resolved !== DEFAULT_LOCALE) {
    const localized = envValue(`${envName}_${suffixFor(resolved)}`);
    if (localized) return { sid: localized, locale: resolved };
  }
  return { sid: envValue(envName) ?? (ptFallbackSid || undefined), locale: DEFAULT_LOCALE };
};

export const pickTemplateSid = (
  envName: string,
  locale: Locale | string | null | undefined,
  ptFallbackSid?: string | null,
): string | undefined => pickTemplate(envName, locale, ptFallbackSid).sid;
