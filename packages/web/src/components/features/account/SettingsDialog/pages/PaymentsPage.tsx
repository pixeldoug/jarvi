/**
 * PaymentsPage - SettingsDialog
 *
 * "Pagamentos" tab: current plan info + upgrade cards.
 *
 * States:
 *  - Trial (Pro for 7 days) / Grátis / Canceled: plan name, this month's
 *    Grátis usage, annual + monthly cards with "Assinar" CTA (useCheckout)
 *  - Active: shows current plan name + "Gerenciar Plano" button (Stripe portal).
 *            Plan changes are handled entirely via the Stripe Billing Portal
 *            to avoid creating duplicate subscriptions.
 *  - Past due: the same button, no cards: paying the open invoice in the
 *            portal fixes it, a new checkout would add a second subscription.
 *
 * Figma: https://figma.com/design/TM2wS5y3DkyW9bvfP7xzHK/JarviDS-App
 * Node: 40001319-31767 (active/paid state)
 */

import { useState } from 'react';
import { Lightning } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useSubscription } from '../../../../../contexts/SubscriptionContext';
import { Button, Chip, Divider, SkeletonText } from '../../../../ui';
import { BillingTerms } from '../../../subscription/BillingTerms/BillingTerms';
import styles from '../SettingsDialog.module.css';
import { useCheckout } from '../../../../../hooks/useCheckout';
import { usePlanOptions } from '../../../subscription/usePlanOptions';
import { billingPortalUrl } from '../../../../../lib/billingPortal';
import type { UsageKind } from '../../../../../lib/plans';
import { useFormat } from '../../../../../i18n';

const USAGE_ORDER: UsageKind[] = ['task', 'note', 'recording', 'conversation'];

// ============================================================================
// COMPONENT
// ============================================================================

export interface PaymentsPageProps {
  onClose: () => void;
}

export function PaymentsPage({ onClose: _onClose }: PaymentsPageProps) {
  const { t } = useTranslation('subscription');
  const { locale, formatDate } = useFormat();
  const { user } = useAuth();
  const { subscription, hasActiveSubscription, plan, usage, usageResetsAt, error, refreshSubscription } =
    useSubscription();
  const [retrying, setRetrying] = useState(false);
  const isActive = hasActiveSubscription && subscription?.status === 'active';
  const isPastDue = subscription?.status === 'past_due';
  const canBuy = Boolean(user?.id) && !isActive && !isPastDue;
  const plans = usePlanOptions(canBuy);
  const checkout = useCheckout(canBuy);
  const openPortal = () => window.open(billingPortalUrl(locale), '_blank', 'noopener,noreferrer');
  const formatBillingDate = (dateString: string | null | undefined) => {
    if (!dateString) return null;
    return formatDate(dateString, 'longDate') || null;
  };

  const planType = subscription?.planType ?? null;
  const planDisplayName = planType ? t(`plans.names.${planType}`) : null;

  // ── Plan not known yet ─────────────────────────────────────────────────────
  // `plan` is null until the server answers (right after login it still holds
  // the pre-login placeholder). Showing "Grátis" meanwhile made a trial or a
  // paid account look free for a moment (QA report, 2026-12-15).
  // When the server could not answer, say so and offer a retry instead of
  // loading forever.
  if (plan === null && error) {
    const retry = async () => {
      setRetrying(true);
      try {
        await refreshSubscription();
      } finally {
        setRetrying(false);
      }
    };
    return (
      <div className={styles.section} role="alert">
        <div>
          <p className={styles.sectionLabel}>{t('payments.yourPlan')}</p>
          <p className={styles.sectionDescription}>{t('payments.loadFailed')}</p>
        </div>
        <div>
          <Button variant="secondary" size="small" loading={retrying} disabled={retrying} onClick={retry}>
            {t('actions.retry', { ns: 'common' })}
          </Button>
        </div>
      </div>
    );
  }

  if (plan === null) {
    return (
      <div className={styles.section} aria-busy="true">
        <div>
          <p className={styles.sectionLabel}>{t('payments.yourPlan')}</p>
          <SkeletonText variant="heading" lines={1} widths={['30%']} />
        </div>
        <SkeletonText lines={1} widths={['60%']} />
      </div>
    );
  }

  // ── Active subscription ────────────────────────────────────────────────────
  if (isActive) {
    const nextBilling = formatBillingDate(subscription?.currentPeriodEnd);

    return (
      <div className={styles.section}>
        <div>
          <p className={styles.sectionLabel}>{t('payments.yourPlan')}</p>
          <p className={styles.planCurrentName} style={{ color: 'var(--semantic-content-info)' }}>
            {planDisplayName ?? t('plans.proFallback')}
          </p>
        </div>

        {nextBilling && (
          <p className={styles.sectionDescription}>
            {t('payments.nextBilling', { date: nextBilling })}
          </p>
        )}

        <div>
          <Button variant="secondary" size="small" onClick={openPortal}>
            {t('payments.managePlan')}
          </Button>
        </div>
      </div>
    );
  }

  // ── Past due: the subscription exists, its payment is owed ────────────────
  if (isPastDue) {
    return (
      <div className={styles.section}>
        <div>
          <p className={styles.sectionLabel}>{t('payments.yourPlan')}</p>
          <p className={styles.planCurrentName}>{t('payments.status.pastDue')}</p>
        </div>
        <p className={styles.sectionDescription}>{t('payments.status.pastDueDescription')}</p>
        <div>
          <Button variant="primary" size="small" onClick={openPortal}>
            {t('payments.managePlan')}
          </Button>
        </div>
      </div>
    );
  }

  // ── Trial / None / Canceled ────────────────────────────────────────────────
  const getPlanInfo = () => {
    if (plan === 'pro' && subscription?.status === 'trialing') {
      const trialEnd = formatBillingDate(subscription.trialEndsAt);
      return {
        name: t('payments.status.proTrial'),
        description: trialEnd ? t('payments.status.proTrialEnds', { date: trialEnd }) : null,
      };
    }
    // A finished checkout whose payment is not confirmed yet (a boleto).
    if (subscription?.status === 'incomplete') {
      return { name: t('payments.status.free'), description: t('payments.status.paymentPending') };
    }
    // Grátis: the month's limits come back on the 1st (UTC, so read it in UTC).
    const resets = usageResetsAt ? formatDate(usageResetsAt, { day: 'numeric', month: 'long', timeZone: 'UTC' }) : null;
    return {
      name: t('payments.status.free'),
      description: resets ? t('payments.limitsReset', { date: resets }) : null,
    };
  };

  const planInfo = getPlanInfo();
  // Checkout charges at once and has no trial of its own (stripeService
  // buildCheckoutSessionParams): say so to someone still in the 7-day trial.
  const trialEndForCheckout =
    plan === 'pro' && subscription?.status === 'trialing' ? formatBillingDate(subscription.trialEndsAt) : null;

  return (
    <>
      {/* Current plan */}
      <div className={styles.section}>
        <div>
          <p className={styles.sectionLabel}>{t('payments.yourPlan')}</p>
          <p className={styles.planCurrentName}>{planInfo.name}</p>
        </div>
        {planInfo.description && (
          <p className={styles.sectionDescription}>{planInfo.description}</p>
        )}
        {plan === 'free' && usage && (
          <ul className={styles.usageList} aria-label={t('usage.label')}>
            {USAGE_ORDER.map((kind) => {
              const { used, limit } = usage[kind];
              const ratio = limit ? Math.min(used / limit, 1) : 0;
              return (
                <li key={kind} className={styles.usageRow}>
                  <div className={styles.usageText}>
                    <span>{t(`usage.kinds.${kind}`)}</span>
                    <span className={styles.usageCount}>
                      {limit === null ? used : t('usage.count', { used: Math.min(used, limit), limit })}
                    </span>
                  </div>
                  <div className={styles.usageBar} aria-hidden="true">
                    <div
                      className={`${styles.usageFill} ${ratio >= 1 ? styles.usageFull : ''}`}
                      style={{ width: `${ratio * 100}%` }}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {plan === 'free' && usage && <p className={styles.sectionDescription}>{t('usage.hint')}</p>}
      </div>

      <Divider />

      {/* Upgrade section */}
      <p className={styles.upgradeTitle}>{t('payments.upgradeTitle')}</p>
      {trialEndForCheckout && (
        <p className={styles.sectionDescription}>
          {t('payments.subscribeDuringTrial', { date: trialEndForCheckout })}
        </p>
      )}

      <div className={styles.plansGrid}>
        {plans.map((plan) => (
          <div key={plan.id} className={styles.planCard}>
            <div className={styles.planCardInfo}>
              <div className={styles.planTitleRow}>
                <p className={styles.planCardTitle}>{plan.title}</p>
                {plan.chip && (
                  <Chip label={plan.chip} size="small" className={styles.chipAccent} />
                )}
              </div>

              <div className={styles.planPriceBlock}>
                <p className={styles.planPrice}>
                  <span className={styles.planPriceMain}>{plan.price}</span>
                  {plan.suffix && (
                    <span className={styles.planPriceSuffix}>{plan.suffix}</span>
                  )}
                </p>
                <p className={styles.planCardDescription}>{plan.description}</p>
              </div>
            </div>

            <Button
              // The annual plan is the one we put forward, as in UpgradeDialog.
              variant={plan.id === 'annual' ? 'primary' : 'secondary'}
              icon={Lightning}
              iconPosition="left"
              fullWidth
              loading={checkout.pending === plan.id}
              disabled={checkout.pending !== null}
              onClick={() => checkout.start(plan.id, plan.paymentUrl)}
            >
              {checkout.failed === plan.id ? t('actions.retry', { ns: 'common' }) : t('plans.subscribe')}
            </Button>
          </div>
        ))}
      </div>

      <BillingTerms />
    </>
  );
}
