import { headers } from 'next/headers';
import { OFFER_HEADER, type PlanOffer } from '../../../lib/chatgptOffer';
import type { Metadata } from 'next';
import { hasLocale } from 'next-intl';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { notFound } from 'next/navigation';

import { routing } from '../../../../i18n/routing';
import {
  APP_LOGIN_PATH,
  APP_SIGNUP_PATH,
  APP_URL,
  withAttributionFromSearch,
} from '../../../lib/appLinks';
import { buildPageMetadata } from '../../../lib/seo';
import PricingPage from './PricingPage';

type SearchParams = Record<string, string | string[] | undefined>;

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<SearchParams>;
};

export async function generateMetadata({ params }: Pick<PageProps, 'params'>): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  const t = await getTranslations({ locale, namespace: 'v2.metadata.pricing' });

  const raw = (await headers()).get(OFFER_HEADER);
  const offer: PlanOffer | undefined = raw ? JSON.parse(raw) : undefined;
  const plans = await getTranslations({ locale, namespace: 'v2.plans' });

  const metadata = await buildPageMetadata({
    locale,
    href: '/precos',
    title: t('title'),
    description: offer && offer.variant !== 'A' ? plans(offer.variant === 'B' ? 'noCardIntro' : 'cardIntro') : t('description'),
  });
  // Out of search: the prices people find are the ones on the home page.
  return { ...metadata, alternates: undefined, robots: { index: false, follow: false } };
}

export default async function Page({ params, searchParams }: PageProps) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);

  const query = await searchParams;
  const offer = (await headers()).get(OFFER_HEADER);
  return (
    <PricingPage
      offer={offer ? JSON.parse(offer) : undefined}
      initialLoginHref={withAttributionFromSearch(`${APP_URL}${APP_LOGIN_PATH}`, query, locale)}
      initialSignupHref={withAttributionFromSearch(`${APP_URL}${APP_SIGNUP_PATH}`, query, locale)}
    />
  );
}
