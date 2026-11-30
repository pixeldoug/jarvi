/**
 * i18n for packages/web. Rules: compliance.md › "Textos e idiomas".
 * Contract: docs/decisions/0005-i18n.md.
 *
 * Import this module once, first thing in main.tsx (and in Storybook's
 * preview): it initialises i18next and makes every API request carry
 * `X-Jarvi-Locale`.
 *
 * Text in components:
 *   import { useTranslation, Trans } from 'react-i18next';
 *   const { t } = useTranslation('tasks');        // or useTranslation() for common
 *   t('toast.created')                            // tasks:toast.created
 *   t('actions.save', { ns: 'common' })           // another namespace
 *   t('counts.tasks', { ns: 'common', count })    // plural: tasks_one / tasks_other
 *   // `ns:key` prefixes type-check only for namespaces passed to the hook:
 *   const { t } = useTranslation(['tasks', 'common']); t('common:actions.save')
 *   <Trans i18nKey="notes:empty" components={{ strong: <strong /> }} />
 *
 * Text outside React (toasts in hooks, lib/): `import { i18n } from '@/i18n'`
 * and call `i18n.t('ns:key')` at the moment the text is shown, never at
 * module load.
 *
 * Dates, times, numbers, money, lists: `useFormat()` in components,
 * `formatDate` & co. elsewhere (src/i18n/format.ts).
 *
 * Changing the language: `changeLocale(locale)` (also saves it for the
 * logged-in user). The current one: `useLocale()` / `getCurrentLocale()`.
 */

import type { Locale } from '@jarvi/shared';
import i18n, { getCurrentLocale } from './instance';
import { installLocaleFetch } from './fetchLocale';

installLocaleFetch(getCurrentLocale);

/**
 * Each language written in itself, for the language picker. Not translated
 * on purpose: someone who cannot read the current language must still find
 * their own.
 */
export const LOCALE_NATIVE_NAMES: Record<Locale, string> = {
  'pt-BR': 'Português (Brasil)',
  'en-US': 'English (US)',
};

export { i18n };
export {
  applyLocale,
  detectInitialLocale,
  getCurrentLocale,
  registerAnalyticsLocale,
  LOCALE_STORAGE_KEY,
} from './instance';
export { changeLocale } from './changeLocale';
export { isApiRequestUrl } from './fetchLocale';
export { useFormat, useLocale } from './hooks';
export { NAMESPACES, DEFAULT_NAMESPACE, type Namespace } from './resources';
export * from './format';
export default i18n;
