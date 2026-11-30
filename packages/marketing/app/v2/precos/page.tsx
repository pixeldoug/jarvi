import type { Metadata } from 'next';
import PricingPage from './PricingPage';
import { APP_URL, withAttributionFromSearch } from '../../lib/appLinks';

type SearchParams = Record<string, string | string[] | undefined>;

const title = 'Preços – Jarvi';
const description =
  'Organize tarefas e notas sem pagar nada. Assine o Pro quando quiser uma mãozinha extra da Jarvi.';

// Preview of the v2 site. Kept out of search until it goes live.
export const metadata: Metadata = {
  title,
  description,
  robots: { index: false, follow: true },
};

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  return (
    <PricingPage
      initialLoginHref={withAttributionFromSearch(`${APP_URL}/`, params)}
      initialSignupHref={withAttributionFromSearch(`${APP_URL}/criar-conta`, params)}
    />
  );
}
