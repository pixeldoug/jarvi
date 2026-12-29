import { headers } from 'next/headers';
import { OFFER_HEADER, type PlanOffer } from '../../lib/chatgptOffer';
import type { Metadata } from 'next';
import { hasLocale } from 'next-intl';
import { setRequestLocale } from 'next-intl/server';
import { notFound } from 'next/navigation';

import { routing } from '../../../i18n/routing';
import {
  APP_LOGIN_PATH,
  APP_SIGNUP_PATH,
  APP_URL,
  withAttributionFromSearch,
} from '../../lib/appLinks';
import { buildHomeMetadata } from '../../lib/seo';
import HomeV2 from './HomeV2';
import HomeV3 from '../v3/HomeV3';

type SearchParams = Record<string, string | string[] | undefined>;

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<SearchParams>;
};

export async function generateMetadata({ params }: Pick<PageProps, 'params'>): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  return buildHomeMetadata(locale);
}

export default async function Page({ params, searchParams }: PageProps) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);

  const query = await searchParams;
  const header = (await headers()).get(OFFER_HEADER);
  const offer: PlanOffer | undefined = header ? JSON.parse(header) : undefined;
  const links = {
    initialLoginHref: withAttributionFromSearch(`${APP_URL}${APP_LOGIN_PATH}`, query, locale),
    initialSignupHref: withAttributionFromSearch(`${APP_URL}${APP_SIGNUP_PATH}`, query, locale),
  };

  // HomeV3 says that the trial takes a card, so it is the home page only while
  // that is the offer sign-up gives everyone (JARVI_OFFICIAL_OFFER=C, confirmed
  // by the API). With any other offer the previous home page tells the truth.
  if (offer?.variant === 'C' && offer.official) return <HomeV3 offer={offer} {...links} />;
  return <HomeV2 offer={offer} {...links} />;
}
