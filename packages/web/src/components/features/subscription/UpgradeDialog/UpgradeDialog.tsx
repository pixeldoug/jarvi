/**
 * UpgradeDialog
 *
 * Asks a Grátis user to go Pro. Opens when:
 *  - the API answers a Grátis limit or a Pro-only feature (PLAN_EVENT, fired
 *    by the API client and the chat stream);
 *  - the 7-day trial just ended (once per user);
 *  - the page opens with `?plano=pro` (link sent by the WhatsApp channel);
 *  - something calls `openUpgrade()`.
 *
 * Closable: on Grátis the app keeps working, so this never blocks it.
 * Prices in reais or dollars (lib/plans), checkout by Stripe Payment Link.
 */

import { useCallback, useEffect, useState } from 'react';
import { Lightning } from '@phosphor-icons/react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useSubscription } from '../../../../contexts/SubscriptionContext';
import { useCheckoutReference } from '../../../../hooks/useCheckoutReference';
import {
  PLAN_EVENT,
  paymentUrl,
  planOptions,
  preferredCurrency,
  upgradeCopy,
  type Currency,
  type UpgradeReason,
} from '../../../../lib/plans';
import { Button, Chip, Dialog } from '../../../ui';
import styles from './UpgradeDialog.module.css';

const trialEndedKey = (userId: string) => `jarvi_trial_ended_seen_${userId}`;

/** Another modal is open (compliance: never two overlays). */
const modalOpen = () => Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'));

export function UpgradeDialog() {
  const { user } = useAuth();
  const { isPro, trialEnded } = useSubscription();
  const [reason, setReason] = useState<UpgradeReason | null>(null);
  // Waits here while another dialog is open, then shows.
  const [pending, setPending] = useState<UpgradeReason | null>(null);
  const [currency, setCurrency] = useState<Currency>(() => preferredCurrency());

  const {
    reference,
    status: checkoutStatus,
    retry,
  } = useCheckoutReference(Boolean(user?.id) && reason !== null);

  // Limits and Pro features reported by the API.
  useEffect(() => {
    const onPlanEvent = (event: Event) => {
      const detail = (event as CustomEvent<UpgradeReason>).detail;
      if (detail) setPending(detail);
    };
    window.addEventListener(PLAN_EVENT, onPlanEvent);
    return () => window.removeEventListener(PLAN_EVENT, onPlanEvent);
  }, []);

  // The trial just ended: say so once (the app keeps working on Grátis).
  useEffect(() => {
    if (!user?.id || !trialEnded) return;
    try {
      if (localStorage.getItem(trialEndedKey(user.id))) return;
    } catch {
      return;
    }
    setPending((current) => current ?? { type: 'trial_ended' });
  }, [user?.id, trialEnded]);

  // `?plano=pro` (the WhatsApp channel's link for Grátis users).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('plano') !== 'pro') return;
    params.delete('plano');
    const query = params.toString();
    window.history.replaceState(
      window.history.state,
      '',
      `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`,
    );
    setPending({ type: 'manual' });
  }, []);

  // Show the waiting reason once no other dialog is open.
  useEffect(() => {
    if (!pending) return;
    if (reason) {
      setReason(pending);
      setPending(null);
      return;
    }
    const show = () => {
      if (modalOpen()) return false;
      // Seen once it is on screen (not when detected: the page may reload first).
      if (pending.type === 'trial_ended' && user?.id) {
        try {
          localStorage.setItem(trialEndedKey(user.id), new Date().toISOString());
        } catch {
          // Shows again next time; harmless.
        }
      }
      setReason(pending);
      setPending(null);
      return true;
    };
    if (show()) return;
    const timer = window.setInterval(show, 400);
    return () => window.clearInterval(timer);
  }, [pending, reason, user?.id]);

  // Became Pro (paid in another tab): nothing left to ask.
  useEffect(() => {
    if (isPro && reason?.type !== 'trial_ended') setReason(null);
  }, [isPro, reason?.type]);

  const close = useCallback(() => setReason(null), []);

  if (!reason) return null;

  const copy = upgradeCopy(reason);
  const plans = planOptions(currency);

  return (
    <Dialog isOpen onClose={close} width="lg">
      <div className={styles.body}>
        <div className={styles.header}>
          <h2 className={styles.title}>{copy.title}</h2>
          <p className={styles.description}>{copy.description}</p>
        </div>

        <div className={styles.plansGrid}>
          {plans.map((plan) => (
            <div key={plan.id} className={styles.planCard}>
              <div className={styles.planCardInfo}>
                <div className={styles.planTitleRow}>
                  <p className={styles.planCardTitle}>{plan.title}</p>
                  {plan.chip && <Chip label={plan.chip} size="small" className={styles.chipAccent} />}
                </div>
                <div className={styles.planPriceBlock}>
                  <p className={styles.planPrice}>
                    <span className={styles.planPriceMain}>{plan.price}</span>
                    <span className={styles.planPriceSuffix}>{plan.suffix}</span>
                  </p>
                  <p className={styles.planCardDescription}>{plan.description}</p>
                </div>
              </div>

              <Button
                variant={plan.id === 'annual' ? 'primary' : 'secondary'}
                icon={Lightning}
                iconPosition="left"
                fullWidth
                disabled={checkoutStatus === 'loading'}
                onClick={() =>
                  checkoutStatus === 'error'
                    ? retry()
                    : window.open(
                        paymentUrl(plan.id, { reference, email: user?.email, currency }),
                        '_blank',
                        'noopener,noreferrer',
                      )
                }
              >
                {checkoutStatus === 'error' ? 'Tentar de novo' : 'Assinar o Pro'}
              </Button>
            </div>
          ))}
        </div>

        <div className={styles.footer}>
          <Button
            variant="ghost"
            size="small"
            onClick={() => setCurrency((current) => (current === 'BRL' ? 'USD' : 'BRL'))}
          >
            {currency === 'BRL' ? 'Ver preços em dólar' : 'Ver preços em reais'}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
