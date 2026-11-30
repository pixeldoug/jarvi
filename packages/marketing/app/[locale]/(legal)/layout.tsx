import { hasLocale } from 'next-intl';
import { setRequestLocale } from 'next-intl/server';
import type { ReactNode } from 'react';

import { routing } from '../../../i18n/routing';
import { LegalLayout } from './_components/LegalLayout/LegalLayout';

type LegalRouteLayoutProps = {
  children: ReactNode;
  params: Promise<{ locale: string }>;
};

export default async function LegalRouteLayout({ children, params }: LegalRouteLayoutProps) {
  const { locale } = await params;
  // Layouts render in parallel with pages: set the locale here too so the
  // legal pages stay statically rendered.
  if (hasLocale(routing.locales, locale)) setRequestLocale(locale);
  return <LegalLayout>{children}</LegalLayout>;
}
