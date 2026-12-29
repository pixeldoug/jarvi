import { headers } from 'next/headers';
import { OFFER_HEADER } from '../../lib/chatgptOffer';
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
  const offer = (await headers()).get(OFFER_HEADER);
  return (
    <HomeV2
      offer={offer ? JSON.parse(offer) : undefined}
      initialLoginHref={withAttributionFromSearch(`${APP_URL}${APP_LOGIN_PATH}`, query, locale)}
      initialSignupHref={withAttributionFromSearch(`${APP_URL}${APP_SIGNUP_PATH}`, query, locale)}
    />
  );
}
