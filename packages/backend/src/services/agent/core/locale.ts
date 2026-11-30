/**
 * Locale plumbing for the agent (docs/decisions/0005-i18n.md).
 *
 * The locale is loaded ONCE per run by the channel adapter (web: the request
 * locale or `users.locale`; WhatsApp: `users.locale`) and travels on
 * `AgentContext.locale`. Every module that writes text the person reads takes
 * it from there. A missing locale is pt-BR, so evals and older call sites keep
 * today's Portuguese behaviour byte for byte.
 *
 * Locale is language, not country: Brazil-only rules (IRPF, IPVA, ...) stay in
 * the pt-BR prompt and are never presented to en-US users as defaults.
 */
import { DEFAULT_LOCALE, isLocale, type Locale } from '../../../i18n/locale';
import { formatList } from '../../../i18n/format';

export type { Locale } from '../../../i18n/locale';

export function resolveAgentLocale(value: unknown): Locale {
  return isLocale(value) ? value : DEFAULT_LOCALE;
}

/** Locale of a run context (pt-BR when absent). */
export function agentLocale(ctx?: { locale?: Locale | null } | null): Locale {
  return resolveAgentLocale(ctx?.locale);
}

export function isEnglish(locale: Locale | string | null | undefined): boolean {
  return locale === 'en-US';
}

/**
 * Join already-formatted items into a list. pt-BR keeps the historical
 * comma-only join (", ") so its copy does not change; en-US uses Intl
 * ("a, b, and c").
 */
export function joinItems(items: string[], locale: Locale): string {
  if (!isEnglish(locale)) return items.join(', ');
  return formatList(items, locale, 'conjunction');
}
