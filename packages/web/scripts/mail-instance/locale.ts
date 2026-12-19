// The regular locale bootstrap writes a cookie shared across loopback ports.
// Select the browser language once and keep this instance entirely in memory.
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { DEFAULT_LOCALE, resolveLocale } from '@jarvi/shared';
import { DEFAULT_NAMESPACE, NAMESPACES, resources } from '../../src/i18n/resources';

const locale = resolveLocale([...navigator.languages, navigator.language]);
export const getCurrentLocale = () => locale;
void i18n.use(initReactI18next).init({
  resources, lng: locale, fallbackLng: DEFAULT_LOCALE, ns: [...NAMESPACES],
  defaultNS: DEFAULT_NAMESPACE, initAsync: false, interpolation: { escapeValue: false },
  returnNull: false, returnEmptyString: false, react: { useSuspense: false },
});
document.documentElement.lang = locale;
// Unused re-exports of the shared i18n entry point. Disallow any later
// attempt to persist preferences or attach analytics to this page.
export const detectInitialLocale = getCurrentLocale;
export const LOCALE_STORAGE_KEY = '';
export function registerAnalyticsLocale(): never { throw new Error('Analytics disabled'); }
export async function applyLocale(): Promise<never> { throw new Error('Fixed local language'); }
export default i18n;
