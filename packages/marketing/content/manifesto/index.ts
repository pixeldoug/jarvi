import type { ComponentType } from 'react';

import type { Locale } from '../../i18n/locale';
import ManifestoEnUS from './en-US';
import ManifestoPtBR from './pt-BR';

/**
 * The manifesto essay is long-form content, one file per locale. Each file
 * default-exports the article body (title, byline and paragraphs); the page
 * chrome (nav, closing CTA, footer) comes from messages.
 */
export const manifestoContent: Record<Locale, ComponentType> = {
  'pt-BR': ManifestoPtBR,
  'en-US': ManifestoEnUS,
};
