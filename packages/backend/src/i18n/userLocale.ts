/**
 * Stored language of a user (`users.locale`), for code that runs without a
 * request: schedulers, queues, WhatsApp/e-mail senders.
 *
 *   const locale = await getUserLocale(userId); // never throws, pt-BR fallback
 *   t(locale, 'notifications.…');
 *
 * Reads are cached in memory for CACHE_TTL_MS. saveUserLocale updates the row
 * and the cache; invalidateUserLocale drops one entry (call it after any other
 * code path that writes users.locale). The cache is per process, so on several
 * instances a change can take up to CACHE_TTL_MS to reach the others; clients
 * send X-Jarvi-Locale on every request, so this only affects background sends.
 */
import { getDatabase, getPool, isPostgreSQL } from '../database';
import { DEFAULT_LOCALE, isLocale, matchLocale, type Locale } from './locale';

const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_ENTRIES = 10_000;

const cache = new Map<string, { locale: Locale; expiresAt: number }>();

/** Any stored/sent value -> supported locale (`en` -> `en-US`), else null. */
export const normalizeLocale = (value: unknown): Locale | null => {
  if (isLocale(value)) return value;
  return typeof value === 'string' ? matchLocale(value) : null;
};

const remember = (userId: string, locale: Locale): void => {
  if (cache.size >= CACHE_MAX_ENTRIES) cache.clear();
  cache.set(userId, { locale, expiresAt: Date.now() + CACHE_TTL_MS });
};

/** Cached `users.locale`, or null when the user does not exist / DB fails. */
export const findUserLocale = async (userId: string): Promise<Locale | null> => {
  const cached = cache.get(userId);
  if (cached && cached.expiresAt > Date.now()) return cached.locale;

  try {
    let raw: unknown;
    let found = false;
    if (isPostgreSQL()) {
      const result = await getPool().query('SELECT locale FROM users WHERE id = $1', [userId]);
      found = result.rows.length > 0;
      raw = result.rows[0]?.locale;
    } else {
      const row = await getDatabase().get<{ locale?: string | null }>(
        'SELECT locale FROM users WHERE id = ?',
        [userId],
      );
      found = Boolean(row);
      raw = row?.locale;
    }
    if (!found) return null;
    const locale = normalizeLocale(raw) ?? DEFAULT_LOCALE;
    remember(userId, locale);
    return locale;
  } catch (error) {
    console.error('[i18n] Failed to read users.locale:', error);
    return null;
  }
};

/** Stored locale of the user, pt-BR when unknown. Never throws. */
export const getUserLocale = async (userId: string | null | undefined): Promise<Locale> => {
  if (!userId) return DEFAULT_LOCALE;
  return (await findUserLocale(userId)) ?? DEFAULT_LOCALE;
};

export const invalidateUserLocale = (userId: string): void => {
  cache.delete(userId);
};

/** Writes users.locale and refreshes the cache. */
export const saveUserLocale = async (userId: string, locale: Locale): Promise<void> => {
  const now = new Date().toISOString();
  if (isPostgreSQL()) {
    await getPool().query('UPDATE users SET locale = $1, updated_at = $2 WHERE id = $3', [
      locale,
      now,
      userId,
    ]);
  } else {
    await getDatabase().run('UPDATE users SET locale = ?, updated_at = ? WHERE id = ?', [
      locale,
      now,
      userId,
    ]);
  }
  invalidateUserLocale(userId);
  remember(userId, locale);
};
