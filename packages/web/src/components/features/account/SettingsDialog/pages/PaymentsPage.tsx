/**
 * PaymentsPage - SettingsDialog
 *
 * "Pagamentos" tab: current plan info + upgrade cards.
 *
 * States:
 *  - Trial (Pro for 7 days) / Grátis: plan name, this month's Grátis usage,
 *    annual + monthly cards (reais or dollars) with "Assinar" CTA
 *  - Active: shows current plan name + "Gerenciar Plano" button (Stripe portal).
 *            Plan changes are handled entirely via the Stripe Billing Portal
 *            to avoid creating duplicate subscriptions.
 *
 * Figma: https://figma.com/design/TM2wS5y3DkyW9bvfP7xzHK/JarviDS-App
 * Node: 40001319-31767 (active/paid state)
 */

import { useState } from 'react';
import { Lightning } from '@phosphor-icons/react';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useSubscription, type PlanType } from '../../../../../contexts/SubscriptionContext';
import { Button, Chip, Divider } from '../../../../ui';
import styles from '../SettingsDialog.module.css';
import { useCheckoutReference } from '../../../../../hooks/useCheckoutReference';
import {
  USAGE_LABELS,
  formatResetDate,
  paymentUrl,
  planOptions,
  preferredCurrency,
  type Currency,
  type UsageKind,
} from '../../../../../lib/plans';

const BILLING_PORTAL_URL =
  import.meta.env.VITE_STRIPE_BILLING_PORTAL_URL ||
  'https://billing.stripe.com/p/login/4gw8xg46U6RdaRO288?locale=pt-br';

const PLAN_DISPLAY_NAMES: Record<NonNullable<PlanType>, string> = {
  monthly:  'Pro Mensal',
  annual:   'Pro Anual',
  lifetime: 'Pro Vitalício',
};

const USAGE_ORDER: UsageKind[] = ['task', 'note', 'recording', 'conversation'];

// ============================================================================
// COMPONENT
// ============================================================================

export interface PaymentsPageProps {
  onClose: () => void;
}

export function PaymentsPage({ onClose: _onClose }: PaymentsPageProps) {
  const { user } = useAuth();
  const { subscription, hasActiveSubscription, plan, usage, usageResetsAt } = useSubscription();
  const [currency, setCurrency] = useState<Currency>(() => preferredCurrency());

  const {
    reference: checkoutReference,
    status: checkoutStatus,
    retry: retryCheckoutReference,
  } = useCheckoutReference(Boolean(user?.id));

  const formatDate = (dateString: string | null | undefined) => {
    if (!dateString) return null;
    return new Date(dateString).toLocaleDateString('pt-BR', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  };

  const planType = subscription?.planType ?? null;
  const planDisplayName = planType ? PLAN_DISPLAY_NAMES[planType] : null;

  // ── Active subscription ────────────────────────────────────────────────────
  if (hasActiveSubscription && subscription?.status === 'active') {
    const nextBilling = formatDate(subscription.currentPeriodEnd);

    return (
      <div className={styles.section}>
        <div>
          <p className={styles.sectionLabel}>Seu Plano</p>
          <p className={styles.planCurrentName} style={{ color: 'var(--semantic-content-info)' }}>
            {planDisplayName ?? 'Pro'}
          </p>
        </div>

        {nextBilling && (
          <p className={styles.sectionDescription}>
            Sua próxima cobrança acontecerá em {nextBilling}.
          </p>
        )}

        <div>
          <Button
            variant="secondary"
            size="small"
            onClick={() => window.open(BILLING_PORTAL_URL, '_blank', 'noopener,noreferrer')}
          >
            Gerenciar Plano
          </Button>
        </div>
      </div>
    );
  }

  // ── Trial (Pro for 7 days) / Grátis / Past Due ─────────────────────────────
  const getPlanInfo = () => {
    if (plan === 'pro' && subscription?.status === 'trialing') {
      return {
        name: 'Pro (teste grátis)',
        description: subscription.trialEndsAt
          ? `Seu teste do Pro termina em ${formatDate(subscription.trialEndsAt)}. Depois, você continua no Grátis.`
          : null,
      };
    }
    if (subscription?.status === 'past_due') {
      return { name: 'Pagamento pendente', description: 'Atualize seu método de pagamento para continuar no Pro.' };
    }
    return {
      name: 'Grátis',
      description: usageResetsAt
        ? `Os limites do mês voltam em ${formatResetDate(usageResetsAt)}.`
        : null,
    };
  };

  const planInfo = getPlanInfo();
  const showUsage = plan === 'free' && usage;

  return (
    <>
      {/* Current plan */}
      <div className={styles.section}>
        <div>
          <p className={styles.sectionLabel}>Seu Plano</p>
          <p className={styles.planCurrentName}>{planInfo.name}</p>
        </div>
        {planInfo.description && (
          <p className={styles.sectionDescription}>{planInfo.description}</p>
        )}
        {showUsage && (
          <ul className={styles.usageList} aria-label="Uso do mês">
            {USAGE_ORDER.map((kind) => {
              const { used, limit } = usage[kind];
              const ratio = limit ? Math.min(used / limit, 1) : 0;
              return (
                <li key={kind} className={styles.usageRow}>
                  <div className={styles.usageText}>
                    <span>{USAGE_LABELS[kind]}</span>
                    <span className={styles.usageCount}>
                      {limit === null ? used : `${Math.min(used, limit)} de ${limit}`}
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
      </div>

      <Divider />

      {/* Upgrade section */}
      <p className={styles.upgradeTitle}>Mude para o plano Pro</p>

      <div className={styles.plansGrid}>
        {planOptions(currency).map((option) => (
          <div key={option.id} className={styles.planCard}>
            <div className={styles.planCardInfo}>
              <div className={styles.planTitleRow}>
                <p className={styles.planCardTitle}>{option.title}</p>
                {option.chip && (
                  <Chip label={option.chip} size="small" className={styles.chipAccent} />
                )}
              </div>

              <div className={styles.planPriceBlock}>
                <p className={styles.planPrice}>
                  <span className={styles.planPriceMain}>{option.price}</span>
                  <span className={styles.planPriceSuffix}>{option.suffix}</span>
                </p>
                <p className={styles.planCardDescription}>{option.description}</p>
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
                  : window.open(
                      paymentUrl(option.id, { reference: checkoutReference, email: user?.email, currency }),
                      '_blank',
                      'noopener,noreferrer',
                    )
              }
            >
              {checkoutStatus === 'error' ? 'Tentar de novo' : 'Assinar'}
            </Button>
          </div>
        ))}
      </div>

      <div>
        <Button
          variant="ghost"
          size="small"
          onClick={() => setCurrency((current) => (current === 'BRL' ? 'USD' : 'BRL'))}
        >
          {currency === 'BRL' ? 'Ver preços em dólar' : 'Ver preços em reais'}
        </Button>
      </div>
    </>
  );
}
