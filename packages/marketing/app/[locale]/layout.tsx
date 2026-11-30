import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { hasLocale } from 'next-intl';
import { setRequestLocale } from 'next-intl/server';
import type { ReactNode } from 'react';

import { routing } from '../../i18n/routing';
import { SiteDocument } from '../components/SiteDocument/SiteDocument';
import { buildSiteMetadata } from '../lib/seo';
import '../styles/globals.css';

type LayoutProps = {
  children: ReactNode;
  params: Promise<{ locale: string }>;
};

/**
 * Only the supported locales exist. Any other first segment (`/missing.png`)
 * and any unknown page inside a locale (`/nope`, `/en/nope`) matches no route,
 * so Next serves app/global-not-found.tsx, server-rendered in the URL's
 * language (a `notFound()` thrown while rendering a dynamic page would only
 * send an empty error shell and draw the 404 on the client).
 */
export const dynamicParams = false;

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

/**
 * Site-wide defaults only. Every page sets its own title, canonical and
 * hreflang alternates (app/lib/seo.ts); the layout must not set a canonical,
 * or pages that forget theirs would point at the home page.
 */
export async function generateMetadata({
  params,
}: Omit<LayoutProps, 'children'>): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  return buildSiteMetadata(locale);
}

export default async function LocaleLayout({ children, params }: LayoutProps) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) {
    notFound();
  }
  setRequestLocale(locale);

  return <SiteDocument locale={locale}>{children}</SiteDocument>;
}
