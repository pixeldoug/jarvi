'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Sparkle } from '@phosphor-icons/react';
import { useLocale, useTranslations } from 'next-intl';
import styles from './PricingPage.module.css';
import { ProOfferCard, ProOfferLead } from '../ProOfferCard';
import { withPlan } from '../../../lib/appLinks';
import type { PlanOffer } from '../../../lib/chatgptOffer';
import { Button } from '../../../components/Button/Button';
import { CtaFooter, SiteNav, pageClassName, useAttributedLinks } from '../SiteChrome';
import chrome from '../HomeV2.module.css';
import {
  COMPARISON,
  FAQ,
  FREE_FEATURES,
  PRO_FEATURES,
  PRICES,
  currencyForLocale,
  defaultBilling,
  formatMoney,
  type Billing,
  type ComparisonRowId,
  type Currency,
  type PlanValue,
} from './pricingData';


function Check({ light = false }: { light?: boolean }) {
  return (
    <img
      src={`/assets/v2/pricing/${light ? 'check-light' : 'check'}.svg`}
      alt=""
      width={20}
      height={20}
      className={styles.check}
    />
  );
}

function ProFeatures({ singlePlan = false }: { singlePlan?: boolean }) {
  const t = useTranslations('v2.pricing.features.pro');
  return (
    <ul className={styles.features}>
      {PRO_FEATURES.filter((key) => !singlePlan || key !== 'everythingFree').map((feature) => (
        <li key={feature}>
          <Check light />
          {t(feature)}
        </li>
      ))}
    </ul>
  );
}

function CellValue({
  value,
  rowId,
  plan,
}: {
  value: PlanValue;
  rowId: ComparisonRowId;
  plan: 'free' | 'pro';
}) {
  const t = useTranslations('v2.pricing');
  if (value === true) {
    return (
      <span className={styles.cellCenter}>
        <Check />
        <span className={styles.srOnly}>{t('included')}</span>
      </span>
    );
  }
  if (value === false) {
    return (
      <span className={`${styles.cellCenter} ${styles.notIncluded}`}>
        <span aria-hidden="true">—</span>
        <span className={styles.srOnly}>{t('notIncluded')}</span>
      </span>
    );
  }
  // Only rows marked 'text' in COMPARISON have a `free` / `pro` message.
  const key = `rows.${rowId}.${plan}` as 'rows.newTasks.free';
  return <span className={styles.cellCenter}>{t(key)}</span>;
}

/**
 * A row's name and its (i). On a narrow screen the name may wrap; the icon
 * stays glued to the last word so it never sits alone on a line.
 */
function RowLabel({ label, tooltip }: { label: string; tooltip: string }) {
  const cut = label.lastIndexOf(' ');
  const head = cut > 0 ? label.slice(0, cut + 1) : '';
  const last = cut > 0 ? label.slice(cut + 1) : label;
  return (
    <span className={styles.rowLabel}>
      {head}
      <span className={styles.rowLabelTail}>
        {last}
        <InfoTip label={label} text={tooltip} />
      </span>
    </span>
  );
}

type PricingPageProps = {
  offer?: PlanOffer;
  /** The plan that was on screen on the page that linked here (`?plan=`). */
  initialBilling?: Billing;
  initialLoginHref?: string;
  initialSignupHref?: string;
};

export default function PricingPage({ offer, initialBilling, initialLoginHref, initialSignupHref }: PricingPageProps) {
  const { loginHref, signupHref, goAttributed } = useAttributedLinks(
    'pricing_v2',
    initialLoginHref,
    initialSignupHref,
  );
  const offerPrices = offer?.variant === 'A' ? undefined : offer;
  const t = useTranslations('v2');
  const locale = useLocale();
  const [billing, setBilling] = useState<Billing>(initialBilling ?? defaultBilling(offerPrices));
  // Reais on the pt-BR page, dollars on the en-US one (same on the server);
  // the switch under the cards shows the other currency.
  const [currency, setCurrency] = useState<Currency>(() => currencyForLocale(locale));
  const prices = PRICES[currency];
  const money = (amount: number) => formatMoney(amount, currency, locale);
  const pro =
    billing === 'annual'
      ? {
          perMonth: money(prices.annualPerMonth),
          note: t('pricing.billedYearly', { amount: money(prices.annual) }),
        }
      : { perMonth: money(prices.monthly), note: t('pricing.billedMonthly') };

  return (
    <main className={pageClassName}>
      <SiteNav
        loginHref={loginHref}
        signupHref={signupHref}
        goAttributed={goAttributed}
        current="pricing"
        likeHome={offerPrices?.official && offerPrices.variant === 'C'}
      />

      <header className={styles.hero} data-offer={offer?.variant}>
        <div className={styles.heroBg} aria-hidden="true">
          <div className={styles.heroClip}>
            <img src="/assets/v2/hero.jpg" alt="" fetchPriority="high" className={styles.heroImage} />
            <div className={styles.heroOverlay} />
          </div>
          <img src="/assets/v2/hero-curve.svg" alt="" className={styles.heroCurve} />
        </div>
        <div className={styles.heroContent}>
          <span className={chrome.betaTag}>
            <Sparkle size={16} weight="fill" aria-hidden="true" />
            {t('pricing.tag')}
          </span>
          <h1 className={styles.heroTitle}>{t(offerPrices ? 'plans.experimentTitle' : 'plans.title')}</h1>
          <p className={styles.heroLead}>
            {offerPrices ? <ProOfferLead offer={offerPrices} billing={billing} /> : t('pricing.lead')}
          </p>
        </div>

        <section className={styles.plans} aria-label={t('pricing.plansAriaLabel')}>
          <div
            className={styles.billing}
            role="radiogroup"
            aria-label={t('pricing.billingAriaLabel')}
          >
            {(offerPrices?.official ? ['monthly', 'annual'] as const : ['annual', 'monthly'] as const).map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={billing === option}
                className={`${styles.billingOption} ${billing === option ? styles.billingActive : ''}`}
                onClick={() => setBilling(option)}
              >
                {t(`pricing.${option}`)}
                {option === 'annual' && !offerPrices && prices.annualDiscount && <span className={styles.billingSaving}>{prices.annualDiscount}</span>}
              </button>
            ))}
          </div>

          {offerPrices ? (
            <ProOfferCard offer={offerPrices} billing={billing} signupHref={signupHref} goAttributed={goAttributed}>
              <ProFeatures singlePlan />
            </ProOfferCard>
          ) : (
            <div className={styles.cards}>
              <article className={styles.card}>
                <h2 className={styles.planName}>{t('plans.free')}</h2>
                <div className={styles.price}>
                  <span className={styles.priceValue}>{money(0)}</span>
                  <span className={styles.priceNote}>{t('pricing.forever')}</span>
                </div>
                <p className={styles.planDescription}>{t('pricing.freeDescription')}</p>
                <Button
                  className={`${chrome.poppinsButton} ${styles.darkCta}`}
                  href={signupHref}
                  size="lg"
                  onClick={(e) => goAttributed(e, 'plan_free')}
                >
                  {t('plans.startFree')}
                </Button>
                <hr className={styles.divider} />
                <ul className={styles.features}>
                  {FREE_FEATURES.map((feature) => (
                    <li key={feature}>
                      <Check />
                      {t(`pricing.features.free.${feature}`)}
                    </li>
                  ))}
                </ul>
              </article>

              <article className={`${styles.card} ${styles.cardPro}`}>
                <h2 className={styles.planName}>{t('plans.pro')}</h2>
                <div className={styles.price}>
                  <span className={styles.priceRow}>
                    <span className={styles.priceValue}>{pro.perMonth}</span>
                    <span className={styles.pricePeriod}>{t('plans.perMonth')}</span>
                  </span>
                  <span className={styles.priceNote}>{pro.note}</span>
                </div>
                <p className={styles.planDescription}>{t('pricing.proDescription')}</p>
                <Button
                  className={chrome.poppinsButton}
                  href={signupHref}
                  size="lg"
                  onClick={(e) => goAttributed(e, 'plan_pro')}
                >
                  {t('plans.tryPro')}
                </Button>
                <hr className={styles.divider} />
                <ProFeatures />
              </article>
            </div>
          )}
          {!offerPrices && <button
            type="button"
            className={styles.currencySwitch}
            onClick={() => setCurrency((current) => (current === 'BRL' ? 'USD' : 'BRL'))}
          >
            {currency === 'BRL' ? t('pricing.showUsd') : t('pricing.showBrl')}
          </button>}
        </section>
      </header>

      {!offerPrices && <div className={styles.content}>
        <section className={styles.compare} aria-labelledby="compare-title">
          <div className={styles.compareHead}>
            <h2 id="compare-title" className={styles.sectionTitle}>
              {t('pricing.compareTitle')}
            </h2>
            <p className={styles.compareSubtitle}>{t('pricing.compareSubtitle')}</p>
          </div>
          <div className={styles.tableWrap}>
            {/* Outline + badge drawn over the Pro column. */}
            <div className={styles.proOutline} aria-hidden="true">
              <span className={styles.proBadge}>{t('plans.trialChip')}</span>
            </div>
            <table className={styles.table}>
              <colgroup>
                <col className={styles.colLabel} />
                <col className={styles.colPlan} />
                <col className={styles.colPlan} />
              </colgroup>
              <thead>
                <tr>
                  <td />
                  <th scope="col">{t('plans.free')}</th>
                  <th scope="col">{t('plans.pro')}</th>
                </tr>
              </thead>
              {COMPARISON.map((group) => (
                <tbody key={group.id}>
                  <tr className={styles.groupRow}>
                    <th scope="colgroup" colSpan={3}>
                      {t(`pricing.groups.${group.id}`)}
                    </th>
                  </tr>
                  {group.rows.map((row) => (
                    <tr key={row.id}>
                      <th scope="row">
                        <RowLabel
                          label={t(`pricing.rows.${row.id}.label`)}
                          tooltip={t(`pricing.rows.${row.id}.tooltip`)}
                        />
                      </th>
                      <td>
                        <CellValue value={row.free} rowId={row.id} plan="free" />
                      </td>
                      <td>
                        <CellValue value={row.pro} rowId={row.id} plan="pro" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              ))}
              <tfoot>
                <tr>
                  <td />
                  <td>
                    <span className={styles.cellCenter}>
                      <Button
                        className={`${chrome.poppinsButton} ${styles.darkCta}`}
                        href={signupHref}
                        size="lg"
                        onClick={(e) => goAttributed(e, 'plan_table_free')}
                      >
                        {t('plans.startFree')}
                      </Button>
                    </span>
                  </td>
                  <td>
                    <span className={styles.cellCenter}>
                      <Button
                        className={chrome.poppinsButton}
                        href={signupHref}
                        size="lg"
                        onClick={(e) => goAttributed(e, 'plan_table_pro')}
                      >
                        {t('plans.tryPro')}
                      </Button>
                    </span>
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>

        <section className={styles.faq} aria-labelledby="faq-title">
          <h2 id="faq-title" className={styles.sectionTitle}>
            {t('pricing.faqTitle')}
          </h2>
          <div className={styles.faqList}>
            {FAQ.map((id) => (
              <div key={id} className={styles.faqItem}>
                <h3>{t(`pricing.faq.${id}.question`)}</h3>
                <p>{t(`pricing.faq.${id}.answer`)}</p>
              </div>
            ))}
          </div>
        </section>
      </div>}

      <CtaFooter
        variant={offerPrices?.variant}
        signupHref={offerPrices ? withPlan(signupHref, billing) : signupHref}
        goAttributed={goAttributed}
      />
    </main>
  );
}

/** Info icon that shows a tooltip on hover, focus or tap. */
function InfoTip({ label, text }: { label: string; text: string }) {
  const t = useTranslations('v2.pricing');
  const id = useId();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  return (
    <span
      ref={rootRef}
      className={styles.infoTip}
      onPointerEnter={(event) => event.pointerType === 'mouse' && setOpen(true)}
      onPointerLeave={(event) => event.pointerType === 'mouse' && setOpen(false)}
    >
      <button
        type="button"
        className={styles.infoButton}
        aria-label={t('infoAbout', { label })}
        aria-describedby={open ? id : undefined}
        aria-expanded={open}
        // Hover and focus already open it, so a click (or tap) only opens.
        // It closes on Esc, a tap outside, blur or the mouse leaving.
        onClick={() => setOpen(true)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
      >
        <img src="/assets/v2/pricing/info.svg" alt="" aria-hidden="true" width={16} height={16} />
      </button>
      <span id={id} role="tooltip" className={`${styles.tooltip} ${open ? styles.tooltipOpen : ''}`}>
        {text}
      </span>
    </span>
  );
}
