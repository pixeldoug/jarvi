import Script from 'next/script';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';

import type { Locale } from '../../../i18n/locale';
import { CONSENT_GRANTED_CHECK } from '../../lib/consent';
import { plusJakartaSans } from '../../lib/fonts';
import { getMetaPixelBootstrapScript } from '../../lib/metaPixelBootstrap';
import {
  DEFAULT_OPENAI_PIXEL_ID,
  getOpenAiPixelBootstrapScript,
} from '../../lib/openaiPixelBootstrap';
import { MetaPixelProvider } from '../../providers/MetaPixelProvider';
import { PostHogProvider } from '../../providers/PostHogProvider';
import { ConsentBanner } from '../ConsentBanner/ConsentBanner';

const META_PIXEL_ID = process.env.NEXT_PUBLIC_META_PIXEL_ID?.trim();
const metaPixelBootstrap =
  META_PIXEL_ID && /^\d+$/.test(META_PIXEL_ID)
    ? getMetaPixelBootstrapScript(META_PIXEL_ID)
    : '';

const OPENAI_PIXEL_ID =
  process.env.NEXT_PUBLIC_OPENAI_PIXEL_ID?.trim() || DEFAULT_OPENAI_PIXEL_ID;
const openaiPixelBootstrap = getOpenAiPixelBootstrapScript(OPENAI_PIXEL_ID);

/** Runs a bootstrap before hydration only for a visitor who already accepted. */
const onlyWithConsent = (code: string) => `if(${CONSENT_GRANTED_CHECK}){${code}}`;
const pixelBootstraps = [metaPixelBootstrap, openaiPixelBootstrap].filter(Boolean);

type SiteDocumentProps = {
  locale: Locale;
  children: ReactNode;
};

/**
 * The site's `<html>` document: `lang`, font, pixels and providers. Used by
 * app/[locale]/layout.tsx (every page) and app/global-not-found.tsx (404s),
 * which are the only two documents since there is no root app/layout.tsx.
 */
export function SiteDocument({ locale, children }: SiteDocumentProps) {
  return (
    <html lang={locale}>
      <body className={plusJakartaSans.className}>
        {/* Pixels run only after an opt-in (lib/consent): here for a visitor who
            already accepted, otherwise from the ConsentBanner. No <noscript>
            pixel: without JavaScript nobody can accept. */}
        {metaPixelBootstrap ? (
          <Script id="meta-pixel" strategy="beforeInteractive">
            {onlyWithConsent(metaPixelBootstrap)}
          </Script>
        ) : null}
        {openaiPixelBootstrap ? (
          <Script id="openai-pixel" strategy="beforeInteractive">
            {onlyWithConsent(openaiPixelBootstrap)}
          </Script>
        ) : null}
        <NextIntlClientProvider locale={locale}>
          <MetaPixelProvider>
            <PostHogProvider>{children}</PostHogProvider>
          </MetaPixelProvider>
          <ConsentBanner bootstraps={pixelBootstraps} />
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
