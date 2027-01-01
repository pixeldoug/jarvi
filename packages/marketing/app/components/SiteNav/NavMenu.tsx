'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import styles from './NavMenu.module.css';

/** Looks of what goes in the panel. */
export const navMenuLink = styles.link;
export const navMenuLanguage = styles.language;

type NavMenuProps = {
  /** The host page shows it on phones only (`display: contents`). */
  className: string;
  children: ReactNode;
};

/**
 * Phones: what does not fit in the bar, in a panel right under it. The panel
 * takes its width from the bar, the closest positioned parent.
 */
export function NavMenu({ className, children }: NavMenuProps) {
  const t = useTranslations('v2.nav');
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    // The bar grew and took its links back.
    const onResize = () => {
      if (!button.current?.offsetWidth) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  return (
    <div className={className}>
      <button
        ref={button}
        type="button"
        className={styles.button}
        aria-expanded={open}
        aria-controls={id}
        aria-label={open ? t('closeMenu') : t('openMenu')}
        onClick={() => setOpen((value) => !value)}
      >
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          {open ? (
            <path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          ) : (
            <path d="M3.5 6h13M3.5 10h13M3.5 14h13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          )}
        </svg>
      </button>
      {open ? (
        <div
          id={id}
          className={styles.panel}
          onClick={(event) => {
            if ((event.target as Element).closest('a')) setOpen(false);
          }}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}
