import type { Metadata } from 'next';
import { hasLocale } from 'next-intl';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { notFound } from 'next/navigation';

import { routing } from '../../../../i18n/routing';
import { APP_URL, withAttributionFromSearch } from '../../../lib/appLinks';
import { buildPageMetadata } from '../../../lib/seo';
import PricingPage from './PricingPage';

type SearchParams = Record<string, string | string[] | undefined>;

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<SearchParams>;
};

// Preview of the v2 site. Kept out of search until it goes live.
export async function generateMetadata({ params }: Pick<PageProps, 'params'>): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  const t = await getTranslations({ locale, namespace: 'v2.metadata.pricing' });

  const metadata = await buildPageMetadata({
    locale,
    href: '/v2/precos',
    title: t('title'),
    description: t('description'),
  });
  return { ...metadata, robots: { index: false, follow: true } };
}

export default async function Page({ params, searchParams }: PageProps) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);

  const query = await searchParams;
  return (
    <PricingPage
      initialLoginHref={withAttributionFromSearch(`${APP_URL}/`, query)}
      initialSignupHref={withAttributionFromSearch(`${APP_URL}/criar-conta`, query)}
    />
  );
}
