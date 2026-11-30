'use client';

import { useLocale, useTranslations } from 'next-intl';

import { LOCALE_NAMES, LOCALE_QUERY_PARAM, SUPPORTED_LOCALES } from '../../../i18n/locale';
import { getPathname, usePathname } from '../../../i18n/navigation';

type LanguageSwitcherProps = {
  className?: string;
  linkClassName?: string;
};

/**
 * Links to the current page in every other language, each written in its own
 * name. Plain anchors (full page load) so the server renders the new language
 * from scratch.
 *
 * The `?lang=` makes the choice visible to the server (proxy.ts): it saves the
 * `jarvi_locale` cookie (on `.jarvi.life` in production, shared with the app)
 * and redirects to the clean URL. This works without JS, before hydration and
 * from "open in new tab", so `/` never bounces back to `/en` after choosing
 * Português.
 */
export function LanguageSwitcher({ className, linkClassName }: LanguageSwitcherProps) {
  const locale = useLocale();
  const pathname = usePathname();
  const t = useTranslations('footer');

  return (
    <span className={className} role="group" aria-label={t('languageLabel')}>
      {SUPPORTED_LOCALES.filter((other) => other !== locale).map((other) => (
        <a
          key={other}
          href={`${getPathname({ locale: other, href: pathname })}?${LOCALE_QUERY_PARAM}=${other}`}
          hrefLang={other}
          lang={other}
          className={linkClassName}
        >
          {LOCALE_NAMES[other]}
        </a>
      ))}
    </span>
  );
}
