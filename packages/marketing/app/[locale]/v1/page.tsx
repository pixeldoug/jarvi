import type { Metadata } from 'next';
import { hasLocale } from 'next-intl';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { notFound } from 'next/navigation';

import { routing } from '../../../i18n/routing';
import LandingPage from '../../landing/LandingPage';
import {
  APP_LOGIN_PATH,
  APP_SIGNUP_PATH,
  APP_URL,
  withAttributionFromSearch,
} from '../../lib/appLinks';
import { buildPageMetadata } from '../../lib/seo';

type SearchParams = Record<string, string | string[] | undefined>;

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<SearchParams>;
};

// Archived first home page, kept for internal reference: out of search and
// the sitemap, canonical pointing at the current home page.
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
  return { ...metadata, robots: { index: false, follow: false } };
}

export default async function Page({ params, searchParams }: PageProps) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);

  const query = await searchParams;
  return (
    <LandingPage
      initialLoginHref={withAttributionFromSearch(`${APP_URL}${APP_LOGIN_PATH}`, query, locale)}
      initialSignupHref={withAttributionFromSearch(`${APP_URL}${APP_SIGNUP_PATH}`, query, locale)}
    />
  );
}
