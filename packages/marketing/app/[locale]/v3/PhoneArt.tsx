import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import {
  CaretDown,
  CaretRight,
  DotsThree,
  DotsThreeVertical,
  Fire,
  List,
  PaperPlaneRight,
  WifiHigh,
} from '@phosphor-icons/react';

import styles from './PhoneArt.module.css';

function Group({ label, count, children }: { label: string; count?: number; children?: ReactNode }) {
  const Caret = children ? CaretDown : CaretRight;
  return (
    <div>
      <div className={styles.group}>
        <Caret weight="bold" />
        <span>
          {label}
          {count ? <small> ({count})</small> : null}
        </span>
      </div>
      {children}
    </div>
  );
}

function Task({ title, urgent = false }: { title: string; urgent?: boolean }) {
  return (
    <div className={styles.task}>
      <i />
      {urgent ? <Fire weight="fill" className={styles.fire} /> : null}
      <span>{title}</span>
      <DotsThreeVertical weight="bold" />
    </div>
  );
}

/**
 * The iPhone app on its Tarefas screen, in the app's dark theme (colors from
 * `packages/mobile/src/theme/tokens.ts`). The first row of "Amanhã" is an empty
 * slot: the caller floats that task over it. Drawn in units of --f, one pixel
 * of the 324 × 684 phone. Decorative.
 */
export function PhoneArt({ className = '', time }: { className?: string; time: string }) {
  const t = useTranslations('v2.illustrations.devices');
  return (
    <div className={`${styles.phone} ${className}`} aria-hidden="true">
      <div className={styles.screen}>
        <div className={styles.status}>
          <span>{time}</span>
          <b />
          <span>
            <WifiHigh weight="bold" />
            <i />
          </span>
        </div>
        <div className={styles.top}>
          <span className={styles.round}>
            <List weight="bold" />
          </span>
          <span className={styles.profile}>
            <img src="/assets/v3/marina.webp" alt="" loading="lazy" />
            <small>Marina</small>
          </span>
          <span className={styles.round}>
            <DotsThree weight="bold" />
          </span>
        </div>
        <div className={styles.title}>{t('screenTitle')}</div>
        <div className={styles.chips}>
          {(['all', 'inbox', 'overdue', 'recurring'] as const).map((filter) => (
            <span key={filter}>{t(`filters.${filter}`)}</span>
          ))}
        </div>
        <Group label={t('groups.overdue')} count={2} />
        <Group label={t('groups.today')} count={3} />
        <Group label={t('groups.tomorrow')}>
          <div className={styles.slot} />
          <Task title={t('tasks.planning')} urgent />
          <Task title={t('tasks.gift')} />
        </Group>
        <Group label={t('groups.thisWeek')} count={4} />
        <Group label={t('groups.later')} count={6} />
        <div className={styles.prompt}>
          <span>{t('promptPlaceholder')}</span>
          <i>
            <PaperPlaneRight weight="fill" />
          </i>
        </div>
      </div>
    </div>
  );
}
