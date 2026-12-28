import { headers } from 'next/headers';
import type { Metadata } from 'next';
import { hasLocale } from 'next-intl';
import { setRequestLocale } from 'next-intl/server';
import { notFound } from 'next/navigation';

import { routing } from '../../../i18n/routing';
import HomeV2 from '../(site)/HomeV2';
import {
  APP_LOGIN_PATH,
  APP_SIGNUP_PATH,
  APP_URL,
  withAttributionFromSearch,
} from '../../lib/appLinks';
import { OFFER_HEADER } from '../../lib/chatgptOffer';
import { buildHomeMetadata } from '../../lib/seo';

type SearchParams = Record<string, string | string[] | undefined>;

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<SearchParams>;
};

// The home page used without the card offer, always at this address: `/` chooses
// between it and v3. Never in search (also an X-Robots-Tag header,
// next.config.mjs) nor in the sitemap. No canonical or hreflang: pointing at `/`
// would contradict the noindex.
export async function generateMetadata({ params }: Pick<PageProps, 'params'>): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  const metadata = await buildHomeMetadata(locale);
  return { ...metadata, alternates: undefined, robots: { index: false, follow: false } };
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
