import type { ComponentType } from 'react';

import type { Locale } from '../../i18n/locale';
import PrivacyEnUS from './en-US/privacy.mdx';
import TermsEnUS from './en-US/terms.mdx';
import PrivacyPtBR from './pt-BR/privacy.mdx';
import TermsPtBR from './pt-BR/terms.mdx';

/**
 * Legal pages are long-form content, one MDX file per locale (body only: the
 * page title/description for SEO live in messages/<locale>.json under
 * `metadata.terms` / `metadata.privacy`).
 *
 * The en-US texts are drafts until legal review (docs/decisions/0005-i18n.md).
 */
export type LegalDocument = 'terms' | 'privacy';

export const legalContent: Record<LegalDocument, Record<Locale, ComponentType>> = {
  terms: {
    'pt-BR': TermsPtBR,
    'en-US': TermsEnUS,
  },
  privacy: {
    'pt-BR': PrivacyPtBR,
    'en-US': PrivacyEnUS,
  },
};
