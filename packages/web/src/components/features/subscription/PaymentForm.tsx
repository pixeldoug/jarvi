import { useState } from 'react';
import {
  CardElement,
  useStripe,
  useElements,
} from '@stripe/react-stripe-js';
import type { StripeCardElementChangeEvent } from '@stripe/stripe-js';
import { Button } from '../../ui/Button/Button';
import { Lock } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useSubscription } from '../../../contexts/SubscriptionContext';
import { useFormat } from '../../../i18n';
import styles from './PaymentForm.module.css';

interface PaymentFormProps {
  onSuccess: (subscriptionId: string) => void;
  onError?: (error: string) => void;
}

const CARD_ELEMENT_OPTIONS = {
  style: {
    base: {
      fontSize: '16px',
      fontFamily: 'Inter, system-ui, sans-serif',
      color: 'var(--semantic-control-content)',
      '::placeholder': {
        color: 'var(--semantic-control-content-placeholder)',
      },
    },
    invalid: {
      color: 'var(--semantic-content-negative)',
    },
  },
  hidePostalCode: true,
};

export function PaymentForm({ onSuccess, onError }: PaymentFormProps) {
  const { t } = useTranslation('subscription');
  const { formatDate } = useFormat();
  const stripe = useStripe();
  const elements = useElements();
  const { subscription, daysLeftInTrial, refreshSubscription } = useSubscription();

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cardFocused, setCardFocused] = useState(false);
  const [cardError, setCardError] = useState(false);
  const [promotionCode, setPromotionCode] = useState('');

  const isInTrial = subscription?.status === 'trialing' && !!subscription.trialEndsAt;
  const formattedTrialEnd = subscription?.trialEndsAt
    ? formatDate(subscription.trialEndsAt, 'numeric') || null
    : null;

  const handleCardChange = (event: StripeCardElementChangeEvent) => {
    setCardError(!!event.error);
    if (event.error) {
      setError(event.error.message);
    } else {
      setError(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!stripe || !elements) {
      setError(t('paymentForm.errors.stripeNotLoaded'));
      return;
    }

    const cardElement = elements.getElement(CardElement);
    if (!cardElement) {
      setError(t('paymentForm.errors.cardNotFound'));
      return;
    }

    setIsLoading(true);
    setError(null);

    try {
      // Create payment method
      const { paymentMethod, error: stripeError } = await stripe.createPaymentMethod({
        type: 'card',
        card: cardElement,
      });

      if (stripeError) {
        throw new Error(stripeError.message);
      }

      if (!paymentMethod) {
        throw new Error(t('paymentForm.errors.paymentMethodFailed'));
      }

      // Send to backend to create subscription
      const token = localStorage.getItem('jarvi_token');
      const response = await fetch(
        `${import.meta.env.VITE_API_URL ?? 'http://localhost:3001'}/api/subscriptions/create`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            paymentMethodId: paymentMethod.id,
            ...(promotionCode.trim() ? { promotionCode: promotionCode.trim() } : {}),
          }),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message || data.error || t('paymentForm.errors.subscriptionFailed'));
      }

      // If the backend returned a client secret, we need to confirm the payment (SCA/on-session).
      if (data.clientSecret) {
        const { error: confirmError } = await stripe.confirmCardPayment(data.clientSecret, {
          payment_method: paymentMethod.id,
        });

        if (confirmError) {
          throw new Error(confirmError.message || t('paymentForm.errors.confirmFailed'));
        }
      }

      // Refresh subscription to sync DB status (backend will reconcile with Stripe)
      await refreshSubscription();
      onSuccess(data.subscription.id);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : t('paymentForm.errors.unknown');
      setError(errorMessage);
      onError?.(errorMessage);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <form className={styles.form} onSubmit={handleSubmit}>
      <div className={styles.trialInfo}>
        <p className={styles.trialText}>
          {isInTrial ? (
            <>
              {typeof daysLeftInTrial === 'number'
                ? t('paymentForm.trialIntroDays', { count: daysLeftInTrial })
                : t('paymentForm.trialIntro')}{' '}
              {formattedTrialEnd
                ? t('paymentForm.addCardBy', { date: formattedTrialEnd })
                : t('paymentForm.addCardAtTrialEnd')}
            </>
          ) : (
            t('paymentForm.addCard')
          )}
        </p>
      </div>

      <div className={styles.couponWrapper}>
        <label className={styles.label} htmlFor="promotion-code">
          {t('paymentForm.couponLabel')}
        </label>
        <input
          id="promotion-code"
          className={styles.couponInput}
          type="text"
          value={promotionCode}
          onChange={(event) => setPromotionCode(event.target.value)}
          placeholder={t('paymentForm.couponPlaceholder')}
          autoComplete="off"
          disabled={isLoading}
        />
        <p className={styles.couponHelp}>
          {t('paymentForm.couponHelp')}
        </p>
      </div>

      <div className={styles.cardWrapper}>
        <label className={styles.label}>{t('paymentForm.cardLabel')}</label>
        <div
          className={`${styles.cardContainer} ${cardFocused ? styles.focused : ''} ${cardError ? styles.error : ''}`}
        >
          <CardElement
            className={styles.cardElement}
            options={CARD_ELEMENT_OPTIONS}
            onChange={handleCardChange}
            onFocus={() => setCardFocused(true)}
            onBlur={() => setCardFocused(false)}
          />
        </div>
      </div>

      {error && (
        <div className={styles.errorMessage}>
          {error}
        </div>
      )}

      <Button
        type="submit"
        variant="primary"
        size="medium"
        fullWidth
        disabled={!stripe || isLoading}
        loading={isLoading}
        className={styles.submitButton}
      >
        {isLoading
          ? t('paymentForm.processing')
          : isInTrial
            ? t('paymentForm.submitTrial')
            : t('paymentForm.submit')}
      </Button>

      <div className={styles.secureInfo}>
        <Lock className={styles.lockIcon} weight="fill" />
        <span>{t('paymentForm.secure')}</span>
      </div>
    </form>
  );
}
