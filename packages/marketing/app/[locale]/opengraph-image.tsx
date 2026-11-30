import { ImageResponse } from 'next/og';
import { hasLocale } from 'next-intl';
import { getTranslations } from 'next-intl/server';

import { routing } from '../../i18n/routing';
import { OG_IMAGE_ID, OG_IMAGE_SIZE } from '../lib/seo';

export const size = OG_IMAGE_SIZE;
export const contentType = 'image/png';

type ImageProps = {
  params: Promise<{ locale: string }>;
};

/** Per-locale alt text (the image itself is drawn per locale below). */
export async function generateImageMetadata({ params }: { params: { locale: string } }) {
  const locale = hasLocale(routing.locales, params.locale) ? params.locale : routing.defaultLocale;
  const t = await getTranslations({ locale, namespace: 'metadata.ogImage' });
  return [{ id: OG_IMAGE_ID, alt: t('alt'), size, contentType }];
}

export default async function OpengraphImage({ params }: ImageProps) {
  const { locale: requested } = await params;
  const locale = hasLocale(routing.locales, requested) ? requested : routing.defaultLocale;
  const t = await getTranslations({ locale, namespace: 'metadata.ogImage' });

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          padding: '96px',
          background: 'linear-gradient(135deg, #4a1ef5 0%, #6137f3 100%)',
          color: '#ffffff',
          fontFamily: 'sans-serif',
        }}
      >
        <div
          style={{
            fontSize: 40,
            fontWeight: 700,
            letterSpacing: '-0.02em',
            opacity: 0.9,
            marginBottom: 24,
          }}
        >
          Jarvi
        </div>
        <div
          style={{
            fontSize: 72,
            fontWeight: 700,
            lineHeight: 1.1,
            letterSpacing: '-0.03em',
            maxWidth: 900,
          }}
        >
          {t('headline')}
        </div>
        <div
          style={{
            fontSize: 32,
            fontWeight: 400,
            opacity: 0.85,
            marginTop: 32,
            maxWidth: 820,
          }}
        >
          {t('subline')}
        </div>
      </div>
    ),
    { ...size }
  );
}
