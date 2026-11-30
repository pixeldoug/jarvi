/**
 * Default category names are stored data ("Trabalho", "Pessoal", "Compras").
 * Only the label on screen is translated, and only while the stored name is
 * still exactly the default. Anything the user typed is shown as it is.
 *
 * Call it while rendering, from a component that uses
 * `useTranslation('taskDetails')`, so it re-renders when the language changes.
 */

import { i18n } from '../../../../i18n';

const DEFAULT_CATEGORY_KEYS = {
  Trabalho: 'work',
  Pessoal: 'personal',
  Compras: 'shopping',
} as const;

type DefaultCategoryName = keyof typeof DEFAULT_CATEGORY_KEYS;

function isDefaultCategoryName(name: string): name is DefaultCategoryName {
  return Object.prototype.hasOwnProperty.call(DEFAULT_CATEGORY_KEYS, name);
}

/** "Trabalho" → "Work" in en-US; any other name is returned unchanged. */
export function getCategoryLabel(name: string): string;
export function getCategoryLabel(name: string | null | undefined): string | null | undefined;
export function getCategoryLabel(name: string | null | undefined): string | null | undefined {
  if (!name || !isDefaultCategoryName(name)) return name;
  return i18n.t(`taskDetails:category.defaults.${DEFAULT_CATEGORY_KEYS[name]}`);
}
