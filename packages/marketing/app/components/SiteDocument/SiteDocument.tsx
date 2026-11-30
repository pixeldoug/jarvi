import Script from 'next/script';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';

import type { Locale } from '../../../i18n/locale';
import { plusJakartaSans } from '../../lib/fonts';
import { getMetaPixelBootstrapScript } from '../../lib/metaPixelBootstrap';
import {
  DEFAULT_OPENAI_PIXEL_ID,
  getOpenAiPixelBootstrapScript,
} from '../../lib/openaiPixelBootstrap';
import { MetaPixelProvider } from '../../providers/MetaPixelProvider';
import { PostHogProvider } from '../../providers/PostHogProvider';

const META_PIXEL_ID = process.env.NEXT_PUBLIC_META_PIXEL_ID?.trim();
const metaPixelBootstrap =
  META_PIXEL_ID && /^\d+$/.test(META_PIXEL_ID)
    ? getMetaPixelBootstrapScript(META_PIXEL_ID)
    : '';

const OPENAI_PIXEL_ID =
  process.env.NEXT_PUBLIC_OPENAI_PIXEL_ID?.trim() || DEFAULT_OPENAI_PIXEL_ID;
const openaiPixelBootstrap = getOpenAiPixelBootstrapScript(OPENAI_PIXEL_ID);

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
        {metaPixelBootstrap ? (
          <>
            <Script id="meta-pixel" strategy="beforeInteractive">
              {metaPixelBootstrap}
            </Script>
            <noscript>
              <img
                height={1}
                width={1}
                style={{ display: 'none' }}
                src={`https://www.facebook.com/tr?id=${META_PIXEL_ID}&ev=PageView&noscript=1`}
                alt=""
              />
            </noscript>
          </>
        ) : null}
        {openaiPixelBootstrap ? (
          <Script id="openai-pixel" strategy="beforeInteractive">
            {openaiPixelBootstrap}
          </Script>
        ) : null}
        <NextIntlClientProvider locale={locale}>
          <MetaPixelProvider>
            <PostHogProvider>{children}</PostHogProvider>
          </MetaPixelProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
