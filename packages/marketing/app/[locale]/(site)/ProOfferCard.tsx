import type { ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '../../components/Button/Button';
import { withPlan } from '../../lib/appLinks';
import type { OfferPrices } from '../../lib/chatgptOffer';
import type { GoAttributed } from './SiteChrome';
import { defaultBilling, formatMoney, type Billing } from './precos/pricingData';
import chrome from './HomeV2.module.css';
import styles from './ProOfferCard.module.css';

type Props = {
  offer: OfferPrices;
  /** The home section presents both rates. Pricing has its own interval selector. */
  billing?: Billing;
  signupHref: string;
  goAttributed: GoAttributed;
  children?: ReactNode;
};

export function ProOfferLead({ offer, billing }: Pick<Props, 'offer' | 'billing'>) {
  const t = useTranslations('v2.plans');
  // This comparison was reviewed only for BRL 24.90/month billed annually.
  // It never sets the price. A different quote gets the standard description.
  if ((billing ?? defaultBilling(offer)) === 'monthly' || offer.currency !== 'BRL' || offer.annual !== 2490 * 12) {
    return t('proLead');
  }
  return (
    <>
      {t('annualLead')}
      <span className={styles.comparisonNote}>{t('comparisonNote')}</span>
    </>
  );
}

export function ProOfferCard({ offer, billing, signupHref, goAttributed, children }: Props) {
  const t = useTranslations('v2');
  const locale = useLocale();
  const withoutCard = offer.variant === 'B';
  const monthly = (billing ?? defaultBilling(offer)) === 'monthly';
  const money = (minor: number, months = 1) => formatMoney(minor / (100 * months), offer.currency, locale);
  const Title = billing ? 'h2' : 'h3';
  // Only when the person picked the interval here.
  const href = billing ? withPlan(signupHref, billing) : signupHref;

  return (
    <article className={styles.card}>
      <div className={styles.summary}>
        <div className={styles.quote}>
          <div className={styles.intro}>
            <div className={chrome.planNameRow}>
              <Title className={chrome.planName}>{t('plans.pro')}</Title>
              <span className={chrome.planChip}>{t(withoutCard ? 'plans.noCardBadge' : 'plans.cardBadge')}</span>
            </div>
            <span>{t(withoutCard ? 'plans.noCardLead' : 'plans.cardLead')}</span>
          </div>
          <div className={styles.price} aria-live="polite" aria-atomic="true">
            <div className={chrome.planValueRow}>
              <span className={chrome.planValue}>{monthly ? money(offer.monthly) : money(offer.annual, 12)}</span>
              <span className={chrome.planPeriod}>{t('plans.perMonth')}</span>
            </div>
            <span>{monthly ? t('pricing.billedMonthly') : t('pricing.billedYearly', { amount: money(offer.annual) })}</span>
            {!billing && <span>{monthly
              ? t('plans.cardAnnual', { amount: money(offer.annual, 12), total: money(offer.annual) })
              : t('plans.cardMonthly', { amount: money(offer.monthly) })}</span>}
          </div>
        </div>
        <div className={styles.terms}>
          <p>{t(withoutCard ? 'plans.noCardTerms' : 'plans.cardTerms')}</p>
          <p>
            {withoutCard ? t('plans.noCardCancel') : t.rich('plans.cardCancel', {
              strong: (text) => <strong>{text}</strong>,
            })}
          </p>
          <Button className={chrome.poppinsButton} href={href} size="lg" onClick={(e) => goAttributed(e, 'plan_pro')}>
            {t('plans.tryPro')}
          </Button>
        </div>
      </div>
      {children}
    </article>
  );
}
