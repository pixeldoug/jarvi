import { LOCALE_PREFIXES, SUPPORTED_LOCALES, type Locale } from './locale';
import { routing } from './routing';

type Pathnames = typeof routing.pathnames;

/** The URL path of an internal route in a locale: `/precos` → `/en/pricing`. */
function publicPath(route: keyof Pathnames, locale: Locale): string {
  const entry = routing.pathnames[route] as string | Record<Locale, string>;
  const path = typeof entry === 'string' ? entry : entry[locale];
  const prefix = LOCALE_PREFIXES[locale] ?? '';
  if (!prefix) return path;
  return path === '/' ? prefix : `${prefix}${path}`;
}

/** Which locale a URL path is in, and the route it shows; null for unknown paths. */
function readPath(pathname: string): { locale: Locale; route: keyof Pathnames } | null {
  const clean = pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname;
  for (const locale of SUPPORTED_LOCALES) {
    for (const route of Object.keys(routing.pathnames) as (keyof Pathnames)[]) {
      if (publicPath(route, locale) === clean) return { locale, route };
    }
  }
  return null;
}

/**
 * The same page in `target`: `/precos` + en-US → `/en/pricing`,
 * `/en/terms` + pt-BR → `/termos-de-uso`. Null when the path is not a page of
 * the site or is already in that language.
 *
 * Used by proxy.ts for `?lang=`: an explicit choice of language opens the
 * page in that language (it used to save the cookie and reload the page in
 * the language of its URL, so `/precos?lang=en-US` stayed in Portuguese).
 */
export function localizedPath(pathname: string, target: Locale): string | null {
  const current = readPath(pathname);
  if (!current || current.locale === target) return null;
  return publicPath(current.route, target);
}
