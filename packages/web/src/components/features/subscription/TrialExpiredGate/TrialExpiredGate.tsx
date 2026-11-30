/**
 * TrialExpiredGate
 *
 * Full-screen persistent gate shown when a user's trial has expired.
 * Cannot be dismissed — the user must upgrade or use the 1-day extension.
 *
 * State 1 (trial_extended = false):
 *   "Seu trial expirou mas você não precisa parar por aqui."
 *   + ghost CTA "Experimentar por mais 1 dia grátis"
 *
 * State 2 (trial_extended = true):
 *   "Agora é hora de continuar de verdade!"
 *   No extension CTA.
 *
 * Figma (state 1): https://www.figma.com/design/TM2wS5y3DkyW9bvfP7xzHK/JarviDS-App?node-id=40001403-109756
 * Figma (state 2): https://www.figma.com/design/TM2wS5y3DkyW9bvfP7xzHK/JarviDS-App?node-id=40001403-109827
 */

import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Lightning } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../../contexts/AuthContext';
import { useSubscription } from '../../../../contexts/SubscriptionContext';
import { apiClient } from '../../../../lib/apiClient';
import { Button, Chip } from '../../../ui';
import styles from './TrialExpiredGate.module.css';
import { useCheckoutReference } from '../../../../hooks/useCheckoutReference';
import { usePlanOptions } from '../usePlanOptions';

// ============================================================================
// COMPONENT
// ============================================================================

export function TrialExpiredGate() {
  const { t } = useTranslation('subscription');
  const { user } = useAuth();
  const { trialExpired, trialExtended, refreshSubscription } = useSubscription();
  const [isExtending, setIsExtending] = useState(false);

  const gateVisible = Boolean(user?.id) && trialExpired && !import.meta.env.DEV;

  // Only fetched once the gate actually shows the payment links.
  const {
    reference: checkoutReference,
    status: checkoutStatus,
    retry: retryCheckoutReference,
  } = useCheckoutReference(gateVisible);
  const plans = usePlanOptions(gateVisible);

  const buildPaymentUrl = (baseUrl: string) => {
    if (!baseUrl) return baseUrl;
    const url = new URL(baseUrl);
    if (checkoutReference) url.searchParams.set('client_reference_id', checkoutReference);
    if (user?.email) url.searchParams.set('prefilled_email', user.email);
    return url.toString();
  };

  // Local Vite dev skips the paywall so UI work can be reviewed on an expired trial.
  if (import.meta.env.DEV || !trialExpired) return null;

  const handleExtendTrial = async () => {
    setIsExtending(true);
    try {
      await apiClient.post('/api/subscriptions/extend-trial');
      await refreshSubscription();
    } catch {
      // If extension already used or error, just refresh — gate will update
      await refreshSubscription();
    } finally {
      setIsExtending(false);
    }
  };

  const heading = trialExtended ? t('trialGate.headingExtended') : t('trialGate.heading');
  const body = trialExtended ? t('trialGate.bodyExtended') : t('trialGate.body');

  return createPortal(
    <div className={styles.overlay} role="dialog" aria-modal="true" aria-label={t('trialGate.ariaLabel')}>
      <div className={styles.card}>
        {/* Header */}
        <div className={styles.header}>
          <h2 className={styles.title}>{heading}</h2>
          <p className={styles.description}>{body}</p>
        </div>

        {/* Plan cards */}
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
                variant="secondary"
                icon={Lightning}
                iconPosition="left"
                fullWidth
                disabled={checkoutStatus === 'loading'}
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

        {/* 1-day extension CTA — only on first expiry */}
        {!trialExtended && (
          <Button
            variant="ghost"
            size="medium"
            iconPosition="none"
            disabled={isExtending}
            onClick={handleExtendTrial}
          >
            {isExtending ? t('trialGate.extending') : t('trialGate.extend')}
          </Button>
        )}
      </div>
    </div>,
    document.body
  );
}
