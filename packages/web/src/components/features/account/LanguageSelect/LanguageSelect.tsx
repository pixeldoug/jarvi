/**
 * LanguageSelect — pick the UI language.
 *
 * Each language is written in itself ("Português (Brasil)", "English (US)"),
 * so it can be found whatever language is on screen.
 *
 * - `variant="field"` (default): the `Select` field, with the "Idioma" /
 *   "Language" label. Settings › Meu perfil.
 * - `variant="menu"`: a quiet ghost button with a globe that opens a
 *   `Dropdown` of `ListItem`s. Top right corner of the sign-in and sign-up
 *   screens.
 *
 * Changing it calls `changeLocale` (UI right away, then saved for the
 * logged-in user). A failed save shows a toast; the UI keeps the language.
 */

import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GlobeSimple } from '@phosphor-icons/react';
import { SUPPORTED_LOCALES, isLocale, type Locale } from '@jarvi/shared';
import { Button, Dropdown, ListItem, Select, toast } from '../../../ui';
import { LOCALE_NATIVE_NAMES, changeLocale, useLocale } from '../../../../i18n';
import styles from './LanguageSelect.module.css';

export interface LanguageSelectProps {
  variant?: 'field' | 'menu';
  /** Field variant: element id (label `htmlFor`). */
  id?: string;
  /** Field variant: hide the visible label (keep an accessible name elsewhere). */
  hideLabel?: boolean;
  /** Force the dropdown token theme (e.g. `light` on the always-light Login). */
  dropdownTheme?: 'light' | 'dark';
  className?: string;
}

const OPTIONS = SUPPORTED_LOCALES.map((locale) => ({
  value: locale,
  label: LOCALE_NATIVE_NAMES[locale],
}));

export function LanguageSelect({
  variant = 'field',
  id = 'language-select',
  hideLabel = false,
  dropdownTheme,
  className,
}: LanguageSelectProps) {
  const { t } = useTranslation();
  const locale = useLocale();
  const [isOpen, setIsOpen] = useState(false);
  const anchorRef = useRef<HTMLSpanElement>(null);

  const select = (next: Locale) => {
    setIsOpen(false);
    if (next === locale) return;
    changeLocale(next).catch(() => {
      toast.error(t('language.changeError'));
    });
  };

  if (variant === 'menu') {
    return (
      <span ref={anchorRef} className={[styles.menu, className].filter(Boolean).join(' ')}>
        <Button
          variant="ghost"
          size="small"
          icon={GlobeSimple}
          iconPosition="left"
          title={t('language.label')}
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          onClick={() => setIsOpen((open) => !open)}
        >
          {LOCALE_NATIVE_NAMES[locale]}
        </Button>
        <Dropdown
          isOpen={isOpen}
          onClose={() => setIsOpen(false)}
          anchorRef={anchorRef}
          align="right"
          position="auto"
          width={220}
          forceTheme={dropdownTheme}
        >
          <div role="listbox" aria-label={t('language.label')} className={styles.options}>
            {OPTIONS.map((option) => (
              <ListItem
                key={option.value}
                label={option.label}
                active={option.value === locale}
                onClick={() => select(option.value)}
                buttonProps={{
                  role: 'option',
                  'aria-selected': option.value === locale,
                  lang: option.value,
                }}
              />
            ))}
          </div>
        </Dropdown>
      </span>
    );
  }

  return (
    <div className={className}>
      <Select
        id={id}
        label={hideLabel ? undefined : t('language.label')}
        options={OPTIONS}
        value={locale}
        dropdownTheme={dropdownTheme}
        onChange={(event) => {
          const next = event.target.value;
          if (isLocale(next)) select(next);
        }}
      />
    </div>
  );
}
