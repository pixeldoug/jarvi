import { useTranslation } from 'react-i18next';
import { useFormat } from '../../../i18n';
import type { OfferVisit } from '../../../lib/attribution';
import { readSignupPlan } from '../../../lib/signupPlan';

/**
 * What a new account takes, in one paragraph, with the price charged after the
 * trial: of the plan chosen on the site, or of both. The full terms are on the
 * plan screen (OfferGate), before Stripe.
 */
export function OfferTerms({ offer }: { offer: OfferVisit }) {
  const { t } = useTranslation('subscription');
  const { formatCurrency } = useFormat();
  if (offer.variant === 'B') return <>{t('noCard.intro')}</>;
  const { prices } = offer;
  if (!prices) return <>{t('card.intro')}</>;
  const monthly = formatCurrency(prices.monthly, prices.currency);
  const annual = formatCurrency(prices.annual, prices.currency);
  return <>{t('card.intro')} {t(`card.afterTrial.${readSignupPlan() ?? 'both'}`, { monthly, annual })}</>;
}
