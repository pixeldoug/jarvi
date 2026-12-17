import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowRight, Check } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import styles from './CriarConta.module.css';

/** Catalog keys (onboarding namespace), resolved with `t()` at render. */
const WORK_STEPS = [
  'preparing.steps.understanding',
  'preparing.steps.firstTask',
  'preparing.steps.agent',
  'preparing.steps.nextSteps',
] as const;

const SETUP_STEPS = ['preparing.steps.agent'] as const;

const STEP_DELAY_MS = 1200;
const READY_HOLD_MS = 900;

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function delay(ms: number, signal: { cancelled: boolean }): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(() => {
      if (!signal.cancelled) resolve();
    }, ms);
  });
}

export interface OnboardingPreparingProps {
  hasTasks: boolean;
  isBackendReady: boolean;
  onReady: () => void;
}

export function OnboardingPreparing({ hasTasks, isBackendReady, onReady }: OnboardingPreparingProps) {
  const { t } = useTranslation('onboarding');
  const steps = hasTasks ? WORK_STEPS : SETUP_STEPS;
  const [visibleCount, setVisibleCount] = useState(0);
  const [showReady, setShowReady] = useState(false);
  const backendReadyRef = useRef(isBackendReady);
  const onReadyRef = useRef(onReady);

  backendReadyRef.current = isBackendReady;
  onReadyRef.current = onReady;

  useEffect(() => {
    const signal = { cancelled: false };

    const run = async () => {
      const reduced = prefersReducedMotion();

      if (reduced) {
        setVisibleCount(steps.length);
        while (!backendReadyRef.current && !signal.cancelled) {
          await delay(80, signal);
        }
        if (signal.cancelled) return;
        setShowReady(true);
        await delay(280, signal);
        if (!signal.cancelled) onReadyRef.current();
        return;
      }

      for (let i = 0; i < steps.length; i += 1) {
        if (signal.cancelled) return;
        setVisibleCount(i + 1);
        await delay(STEP_DELAY_MS, signal);
        if (signal.cancelled) return;
        if (backendReadyRef.current) break;
      }

      while (!backendReadyRef.current && !signal.cancelled) {
        await delay(80, signal);
      }
      if (signal.cancelled) return;

      setShowReady(true);
      await delay(READY_HOLD_MS, signal);
      if (!signal.cancelled) onReadyRef.current();
    };

    void run();
    return () => {
      signal.cancelled = true;
    };
  }, [steps]);

  const titleKey = showReady ? 'preparing.readyTitle' : 'preparing.title';

  return (
    <div
      className={styles.preparing}
      role="status"
      aria-live="polite"
      aria-busy={!showReady}
    >
      <div className={styles.questionBlock}>
        <AnimatePresence mode="wait" initial={false}>
          <motion.h1
            key={titleKey}
            className={styles.preparingTitle}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.4, ease: [0.4, 0, 0.2, 1] }}
          >
            {t(titleKey)}
          </motion.h1>
        </AnimatePresence>
      </div>

      <ul className={styles.preparingList}>
        <AnimatePresence initial={false}>
          {steps.slice(0, visibleCount).map((step, index) => {
            const isCurrent = !showReady && index === visibleCount - 1;
            return (
              <motion.li
                key={step}
                className={styles.preparingItem}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: isCurrent ? 1 : 0.55, y: 0 }}
                transition={{ duration: 0.4, ease: [0.4, 0, 0.2, 1] }}
              >
                <span className={styles.preparingPill}>
                  <ArrowRight size={14} weight="bold" aria-hidden="true" />
                  <span>{t(step)}</span>
                </span>
              </motion.li>
            );
          })}
          {showReady ? (
            <motion.li
              key="ready"
              className={styles.preparingItem}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4, ease: [0.4, 0, 0.2, 1] }}
            >
              <span className={styles.preparingPillReady}>
                <ArrowRight size={14} weight="bold" aria-hidden="true" />
                <span>{t('preparing.readyLabel')}</span>
                <Check size={14} weight="bold" aria-hidden="true" />
              </span>
            </motion.li>
          ) : null}
        </AnimatePresence>
      </ul>
    </div>
  );
}
