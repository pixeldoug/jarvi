import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { DEFAULT_LOCALE, OG_LOCALES, SUPPORTED_LOCALES, type Locale } from '../../i18n/locale';
import { getPathname } from '../../i18n/navigation';
import type { AppPathname } from '../../i18n/routing';
import { SITE_URL } from './site';

/** Public path of a page in a locale (`/termos-de-uso`, `/en/terms`, `/en`). */
export function localizedPath(locale: Locale, href: AppPathname): string {
  return getPathname({ locale, href });
}

/** Absolute public URL of a page in a locale. */
export function localizedUrl(locale: Locale, href: AppPathname): string {
  const path = localizedPath(locale, href);
  return path === '/' ? SITE_URL : `${SITE_URL}${path}`;
}

/** hreflang map for a page: every locale plus x-default (the default locale). */
export function languageAlternates(href: AppPathname): Record<string, string> {
  const languages: Record<string, string> = {};
  for (const locale of SUPPORTED_LOCALES) {
    languages[locale] = localizedUrl(locale, href);
  }
  languages['x-default'] = localizedUrl(DEFAULT_LOCALE, href);
  return languages;
}

// Keep the title and description in sync with the live home page. Only the
// image retains the hero's line break. Metadata must be plain text.
export async function getHomeCopy(locale: Locale) {
  const t = await getTranslations({ locale });
  const headline = t.markup('v2.home.heroTitle', { br: () => '\n' });
  const title = t('metadata.home.title', {
    headline: headline.replace(/\s+/g, ' '),
  });
  const description = t.markup('v2.home.heroLead', { wideBr: () => '' });
  const socialDescription = t('metadata.home.socialDescription');
  const imageAlt = t('metadata.home.imageAlt', { title, socialDescription });
  return { title, description, socialDescription, headline, imageAlt };
}

export async function buildHomeMetadata(locale: Locale): Promise<Metadata> {
  const { title, description, socialDescription } = await getHomeCopy(locale);
  return buildPageMetadata({
    locale,
    href: '/',
    title,
    description,
    socialDescription,
  });
}

/**
 * Site-wide defaults (metadataBase, home title/description, favicons) for a
 * whole document: app/[locale]/layout.tsx and app/global-not-found.tsx. No
 * canonical here, or pages that forget theirs would point at the home page.
 */
export async function buildSiteMetadata(locale: Locale): Promise<Metadata> {
  const { title, description } = await getHomeCopy(locale);

  return {
    metadataBase: new URL(SITE_URL),
    title,
    description,
    icons: {
      icon: [
        { url: '/assets/icons/favicon.svg', type: 'image/svg+xml' },
        { url: '/assets/icons/favicon-32x32.png', sizes: '32x32', type: 'image/png' },
        { url: '/assets/icons/favicon-16x16.png', sizes: '16x16', type: 'image/png' },
      ],
      shortcut: '/assets/icons/favicon-32x32.png',
    },
  };
}

/** Bump when the artwork or copy changes so social previews fetch a new URL. */
export const OG_IMAGE_ID = 'tasks-and-notes-v2';
export const OG_IMAGE_SIZE = { width: 1200, height: 630 };

/**
 * The per-locale OG image. Next only attaches the file-based image to the page
 * of its own segment, so nested pages (manifesto, legal) reference it here.
 */
async function ogImage(locale: Locale) {
  const { imageAlt } = await getHomeCopy(locale);
  return {
    url: `/${locale}/opengraph-image/${OG_IMAGE_ID}`,
    ...OG_IMAGE_SIZE,
    type: 'image/png',
    alt: imageAlt,
  };
}

type PageMetadataInput = {
  locale: Locale;
  href: AppPathname;
  title: string;
  description: string;
  /** Description for Open Graph / Twitter when it differs from the meta one. */
  socialDescription?: string;
  type?: 'website' | 'article';
};

/**
 * Per-page metadata: own canonical (never inherited from the layout), hreflang
 * alternates and Open Graph locale. Page-level openGraph/twitter replace the
 * layout ones wholesale, so every shared field is repeated here.
 */
export async function buildPageMetadata({
  locale,
  href,
  title,
  description,
  socialDescription,
  type = 'website',
}: PageMetadataInput): Promise<Metadata> {
  const url = localizedUrl(locale, href);
  const social = socialDescription ?? description;
  const image = await ogImage(locale);

  return {
    title,
    description,
    alternates: {
      canonical: url,
      languages: languageAlternates(href),
    },
    openGraph: {
      type,
      locale: OG_LOCALES[locale],
      alternateLocale: SUPPORTED_LOCALES.filter((l) => l !== locale).map((l) => OG_LOCALES[l]),
      url,
      siteName: 'Jarvi',
      title,
      description: social,
      images: [image],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description: social,
      images: [image],
    },
  };
}
