import type { Metadata } from 'next';
import { hasLocale } from 'next-intl';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { notFound } from 'next/navigation';

import { routing } from '../../../i18n/routing';
import { APP_URL, withAttributionFromSearch } from '../../lib/appLinks';
import { buildPageMetadata } from '../../lib/seo';
import HomeV2 from './HomeV2';

type SearchParams = Record<string, string | string[] | undefined>;

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<SearchParams>;
};

// Preview of the next home page. Kept out of search until it replaces `/`, so
// it takes the home page's title and points its canonical at the home page.
export async function generateMetadata({ params }: Pick<PageProps, 'params'>): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  const t = await getTranslations({ locale, namespace: 'metadata.home' });

  const metadata = await buildPageMetadata({
    locale,
    href: '/',
    title: t('title'),
    description: t('description'),
    socialDescription: t('socialDescription'),
  });
  return { ...metadata, robots: { index: false, follow: true } };
}

export default async function Page({ params, searchParams }: PageProps) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);

  const query = await searchParams;
  return (
    <HomeV2
      initialLoginHref={withAttributionFromSearch(`${APP_URL}/`, query)}
      initialSignupHref={withAttributionFromSearch(`${APP_URL}/criar-conta`, query)}
    />
  );
}
