import type { MetadataRoute } from 'next';

import { SUPPORTED_LOCALES } from '../i18n/locale';
import type { AppPathname } from '../i18n/routing';
import { languageAlternates, localizedUrl } from './lib/seo';

const PAGES: AppPathname[] = [
  '/',
  '/precos',
  '/manifesto',
  '/termos-de-uso',
  '/politica-de-privacidade',
];

/** Every page in every locale, each listing its hreflang alternates. */
export default function sitemap(): MetadataRoute.Sitemap {
  // Next emits optional fields after xhtml:link, which must come last in the
  // sitemap schema. We also have no per-page modification dates to publish.
  return PAGES.flatMap(href =>
    SUPPORTED_LOCALES.map(locale => ({
      url: localizedUrl(locale, href),
      alternates: { languages: languageAlternates(href) },
    }))
  );
}
