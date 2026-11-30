/**
 * Server-side i18n (docs/decisions/0005-i18n.md).
 *
 *   import { t } from '../i18n';
 *   t(req.locale, 'errors.notFound');
 *   t(locale, 'notifications.tasksDue', { count: 3, name: 'Ana' });
 *
 * - Keys are dot paths checked against the pt-BR catalog (TranslationKey).
 * - `{{var}}` placeholders are replaced from `vars`; a missing var is left as is.
 * - Plurals: pass `vars.count` and define `<key>_one` / `<key>_other` (any
 *   Intl.PluralRules category works: zero, one, two, few, many, other). Call
 *   the base key; `<key>_zero` (only when count is 0, like i18next), then
 *   `<key>_<category>`, then `<key>_other`, then `<key>` are tried. Note that
 *   pt-BR treats 0 as "one" ("0 tarefa"), so add `_zero` when 0 matters.
 * - Fallback: requested locale -> pt-BR -> the key itself (never throws).
 *
 * Locale for the current request: `req.locale` (src/middleware/locale.ts).
 * Locale without a request (schedulers, queues): `await getUserLocale(userId)`.
 */
import ptBR, { type Catalog } from './locales/pt-BR';
import enUS from './locales/en-US';
import { DEFAULT_LOCALE, isLocale, type Locale } from './locale';
import type { CatalogKey, CatalogTree } from './types';

export * from './locale';
export type { Catalog } from './locales/pt-BR';
export { getUserLocale, invalidateUserLocale, saveUserLocale, normalizeLocale } from './userLocale';

export type TranslationKey = CatalogKey<Catalog>;

export type TranslationVars = Record<string, string | number | null | undefined>;

const catalogs: Record<Locale, CatalogTree> = {
  'pt-BR': ptBR as unknown as CatalogTree,
  'en-US': enUS as unknown as CatalogTree,
};

const pluralRulesCache = new Map<Locale, Intl.PluralRules>();

const pluralRules = (locale: Locale): Intl.PluralRules => {
  let rules = pluralRulesCache.get(locale);
  if (!rules) {
    rules = new Intl.PluralRules(locale);
    pluralRulesCache.set(locale, rules);
  }
  return rules;
};

const lookup = (catalog: CatalogTree, key: string): string | undefined => {
  let node: string | CatalogTree | undefined = catalog;
  for (const part of key.split('.')) {
    if (!node || typeof node === 'string') return undefined;
    node = node[part];
  }
  return typeof node === 'string' ? node : undefined;
};

const lookupWithPlural = (
  locale: Locale,
  key: string,
  count: number | undefined,
): string | undefined => {
  const catalog = catalogs[locale];
  if (typeof count === 'number' && Number.isFinite(count)) {
    const category = pluralRules(locale).select(count);
    return (
      (count === 0 ? lookup(catalog, `${key}_zero`) : undefined) ??
      lookup(catalog, `${key}_${category}`) ??
      lookup(catalog, `${key}_other`) ??
      lookup(catalog, key)
    );
  }
  return lookup(catalog, key);
};

const INTERPOLATION = /\{\{\s*([\w.]+)\s*\}\}/g;

export const interpolate = (template: string, vars?: TranslationVars): string => {
  if (!vars) return template;
  return template.replace(INTERPOLATION, (match, name: string) => {
    const value = vars[name];
    return value === undefined || value === null ? match : String(value);
  });
};

/**
 * Translate `key` for `locale`. Accepts any string as locale (an unknown or
 * missing one is treated as pt-BR), so `t(user.locale, ...)` works on raw rows.
 */
export function t(
  locale: Locale | string | null | undefined,
  key: TranslationKey,
  vars?: TranslationVars,
): string {
  const resolved: Locale = isLocale(locale) ? locale : DEFAULT_LOCALE;
  const count = typeof vars?.count === 'number' ? vars.count : undefined;
  const template =
    lookupWithPlural(resolved, key, count) ??
    (resolved !== DEFAULT_LOCALE ? lookupWithPlural(DEFAULT_LOCALE, key, count) : undefined);
  if (template === undefined) return key;
  return interpolate(template, vars);
}

/** `t` bound to one locale: `const tr = translator(locale); tr('errors.internal')`. */
export const translator =
  (locale: Locale | string | null | undefined) =>
  (key: TranslationKey, vars?: TranslationVars): string =>
    t(locale, key, vars);

/** True when `key` exists in pt-BR (useful for dynamic keys built from ids). */
export const hasTranslation = (key: string): boolean =>
  lookup(catalogs[DEFAULT_LOCALE], key) !== undefined ||
  lookup(catalogs[DEFAULT_LOCALE], `${key}_other`) !== undefined;

/**
 * Escape hatch for keys only known at runtime (e.g. built from an enum value).
 * Prefer `t` with a literal key; check with `hasTranslation` when unsure.
 */
export const tDynamic = (
  locale: Locale | string | null | undefined,
  key: string,
  vars?: TranslationVars,
): string => t(locale, key as TranslationKey, vars);
