import type { MetadataRoute } from 'next';

import { SUPPORTED_LOCALES } from '../i18n/locale';
import type { AppPathname } from '../i18n/routing';
import { languageAlternates, localizedUrl } from './lib/seo';

type SitemapPage = {
  href: AppPathname;
  changeFrequency: NonNullable<MetadataRoute.Sitemap[number]['changeFrequency']>;
  priority: number;
};

const PAGES: SitemapPage[] = [
  { href: '/', changeFrequency: 'weekly', priority: 1 },
  { href: '/precos', changeFrequency: 'monthly', priority: 0.8 },
  { href: '/manifesto', changeFrequency: 'monthly', priority: 0.7 },
  { href: '/termos-de-uso', changeFrequency: 'yearly', priority: 0.3 },
  { href: '/politica-de-privacidade', changeFrequency: 'yearly', priority: 0.3 },
];

/** Every page in every locale, each listing its hreflang alternates. */
export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date();

  return PAGES.flatMap(({ href, changeFrequency, priority }) =>
    SUPPORTED_LOCALES.map((locale) => ({
      url: localizedUrl(locale, href),
      lastModified,
      changeFrequency,
      priority,
      alternates: { languages: languageAlternates(href) },
    })),
  );
}
