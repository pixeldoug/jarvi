import type { Metadata } from 'next';
import HomeV2 from './HomeV2';
import { APP_URL, withAttributionFromSearch } from '../lib/appLinks';

type SearchParams = Record<string, string | string[] | undefined>;

// Preview of the next home page. Kept out of search until it replaces `/`.
export const metadata: Metadata = {
  alternates: { canonical: '/' },
  robots: { index: false, follow: true },
};

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  return (
    <HomeV2
      initialLoginHref={withAttributionFromSearch(`${APP_URL}/`, params)}
      initialSignupHref={withAttributionFromSearch(`${APP_URL}/criar-conta`, params)}
    />
  );
}
