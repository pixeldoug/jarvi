/**
 * PaymentsPage - SettingsDialog
 *
 * "Pagamentos" tab: current plan info + upgrade cards.
 *
 * States:
 *  - Trial (Pro for 7 days) / Grátis / Canceled: plan name, this month's
 *    Grátis usage, annual + monthly cards with "Assinar" CTA
 *  - Active: shows current plan name + "Gerenciar Plano" button (Stripe portal).
 *            Plan changes are handled entirely via the Stripe Billing Portal
 *            to avoid creating duplicate subscriptions.
 *
 * Figma: https://figma.com/design/TM2wS5y3DkyW9bvfP7xzHK/JarviDS-App
 * Node: 40001319-31767 (active/paid state)
 */

import { Lightning } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useSubscription } from '../../../../../contexts/SubscriptionContext';
import { Button, Chip, Divider } from '../../../../ui';
import styles from '../SettingsDialog.module.css';
import { useCheckoutReference } from '../../../../../hooks/useCheckoutReference';
import { usePlanOptions } from '../../../subscription/usePlanOptions';
import type { UsageKind } from '../../../../../lib/plans';
import { useFormat } from '../../../../../i18n';
import type { Locale } from '@jarvi/shared';

const BILLING_PORTAL_URL =
  import.meta.env.VITE_STRIPE_BILLING_PORTAL_URL ||
  'https://billing.stripe.com/p/login/4gw8xg46U6RdaRO288?locale=pt-br';

/** Stripe portal in the UI language (pt-BR keeps the URL exactly as configured). */
function billingPortalUrl(locale: Locale): string {
  if (locale === 'pt-BR') return BILLING_PORTAL_URL;
  try {
    const url = new URL(BILLING_PORTAL_URL);
    url.searchParams.set('locale', 'en');
    return url.toString();
  } catch {
    return BILLING_PORTAL_URL;
  }
}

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
  const { subscription, hasActiveSubscription, plan, usage, usageResetsAt } = useSubscription();
  const isActive = hasActiveSubscription && subscription?.status === 'active';
  const plans = usePlanOptions(Boolean(user?.id) && !isActive);

  const {
    reference: checkoutReference,
    status: checkoutStatus,
    retry: retryCheckoutReference,
  } = useCheckoutReference(Boolean(user?.id));

  const buildPaymentUrl = (baseUrl: string) => {
    if (!baseUrl) return baseUrl;
    const url = new URL(baseUrl);
    if (checkoutReference) url.searchParams.set('client_reference_id', checkoutReference);
    if (user?.email) url.searchParams.set('prefilled_email', user.email);
    return url.toString();
  };
  const formatBillingDate = (dateString: string | null | undefined) => {
    if (!dateString) return null;
    return formatDate(dateString, 'longDate') || null;
  };

  const planType = subscription?.planType ?? null;
  const planDisplayName = planType ? t(`plans.names.${planType}`) : null;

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
          <Button
            variant="secondary"
            size="small"
            onClick={() => window.open(billingPortalUrl(locale), '_blank', 'noopener,noreferrer')}
          >
            {t('payments.managePlan')}
          </Button>
        </div>
      </div>
    );
  }

  // ── Trial / None / Past Due / Canceled ─────────────────────────────────────
  const getPlanInfo = () => {
    if (plan === 'pro' && subscription?.status === 'trialing') {
      const trialEnd = formatBillingDate(subscription.trialEndsAt);
      return {
        name: t('payments.status.proTrial'),
        description: trialEnd ? t('payments.status.proTrialEnds', { date: trialEnd }) : null,
      };
    }
    if (subscription?.status === 'past_due') {
      return { name: t('payments.status.pastDue'), description: t('payments.status.pastDueDescription') };
    }
    // Grátis: the month's limits come back on the 1st (UTC, so read it in UTC).
    const resets = usageResetsAt ? formatDate(usageResetsAt, { day: 'numeric', month: 'long', timeZone: 'UTC' }) : null;
    return {
      name: t('payments.status.free'),
      description: resets ? t('payments.limitsReset', { date: resets }) : null,
    };
  };

  const planInfo = getPlanInfo();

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
              // No Payment Link configured: nothing to open.
              disabled={checkoutStatus === 'loading' || !plan.paymentUrl}
              onClick={() =>
                checkoutStatus === 'error'
                  ? retryCheckoutReference()
                  : window.open(buildPaymentUrl(plan.paymentUrl), '_blank', 'noopener,noreferrer')
              }
            >
              {checkoutStatus === 'error' ? t('actions.retry', { ns: 'common' }) : t('plans.subscribe')}
            </Button>
          </div>
        ))}
      </div>
    </>
  );
}
