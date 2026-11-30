/**
 * The one way to change the language from the UI (LanguageSelect).
 *
 * Switches i18next right away (the UI re-renders, cookie/localStorage are
 * written) and, when someone is logged in, saves it on the server with
 * `PATCH /api/users/locale { locale }` so e-mails, WhatsApp and the AI follow.
 * A server without the route yet (404) is ignored; other failures reject so
 * the caller can show `common:language.changeError`. The UI language stays
 * changed either way.
 */

import { isLocale, type Locale } from '@jarvi/shared';
import { apiClient, ApiError } from '../lib/apiClient';
import { applyLocale } from './instance';

const TOKEN_STORAGE_KEY = 'jarvi_token';

function hasSession(): boolean {
  try {
    return Boolean(window.localStorage.getItem(TOKEN_STORAGE_KEY));
  } catch {
    return false;
  }
}

export async function changeLocale(locale: Locale): Promise<void> {
  if (!isLocale(locale)) return;
  await applyLocale(locale);
  if (!hasSession()) return;
  try {
    await apiClient.patch<{ locale: Locale }>('/api/users/locale', { locale });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return;
    throw error;
  }
}
