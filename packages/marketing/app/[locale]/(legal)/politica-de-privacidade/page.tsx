import type { Metadata } from 'next';
import { hasLocale } from 'next-intl';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { notFound } from 'next/navigation';

import { legalContent } from '../../../../content/legal';
import { routing } from '../../../../i18n/routing';
import { buildPageMetadata } from '../../../lib/seo';

type PageProps = {
  params: Promise<{ locale: string }>;
};

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  const t = await getTranslations({ locale, namespace: 'metadata.privacy' });

  return buildPageMetadata({
    locale,
    href: '/politica-de-privacidade',
    title: t('title'),
    description: t('description'),
  });
}

export default async function PrivacyPage({ params }: PageProps) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);

  const Content = legalContent.privacy[locale];
  return <Content />;
}
