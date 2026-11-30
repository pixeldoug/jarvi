'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Sparkle } from '@phosphor-icons/react';
import styles from './PricingPage.module.css';
import { Button } from '../../components/Button/Button';
import { CtaFooter, SiteNav, pageClassName, useAttributedLinks } from '../SiteChrome';
import chrome from '../HomeV2.module.css';
import {
  COMPARISON,
  FAQ,
  FREE_FEATURES,
  PRO_FEATURES,
  PRICES,
  detectCurrency,
  type Currency,
  type Billing,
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

function CellValue({ value }: { value: PlanValue }) {
  if (value === true) {
    return (
      <span className={styles.cellCenter}>
        <Check />
        <span className={styles.srOnly}>Incluído</span>
      </span>
    );
  }
  if (value === false) {
    return (
      <span className={`${styles.cellCenter} ${styles.notIncluded}`}>
        <span aria-hidden="true">—</span>
        <span className={styles.srOnly}>Não incluído</span>
      </span>
    );
  }
  return <span className={styles.cellCenter}>{value}</span>;
}

type PricingPageProps = {
  initialLoginHref?: string;
  initialSignupHref?: string;
};

export default function PricingPage({ initialLoginHref, initialSignupHref }: PricingPageProps) {
  const { loginHref, signupHref, goAttributed } = useAttributedLinks(
    'pricing_v2',
    initialLoginHref,
    initialSignupHref,
  );
  const [billing, setBilling] = useState<Billing>('annual');
  // Reais on the server render; the visitor's currency once the page runs.
  const [currency, setCurrency] = useState<Currency>('BRL');
  useEffect(() => setCurrency(detectCurrency()), []);
  const prices = PRICES[currency];
  const pro = prices.pro[billing];

  return (
    <main className={pageClassName}>
      <SiteNav
        loginHref={loginHref}
        signupHref={signupHref}
        goAttributed={goAttributed}
        showPricing={false}
      />

      <header className={styles.hero}>
        <div className={styles.heroBg} aria-hidden="true">
          <div className={styles.heroClip}>
            <img src="/assets/v2/hero.jpg" alt="" className={styles.heroImage} />
            <div className={styles.heroOverlay} />
          </div>
          <img src="/assets/v2/hero-curve.svg" alt="" className={styles.heroCurve} />
        </div>
        <div className={styles.heroContent}>
          <span className={chrome.betaTag}>
            <Sparkle size={16} weight="fill" aria-hidden="true" />
            Preços
          </span>
          <h1 className={styles.heroTitle}>Seu ritmo, seu plano.</h1>
          <p className={styles.heroLead}>
            Organize tarefas e notas sem pagar nada. Assine o Pro quando quiser uma mãozinha extra da
            Jarvi.
          </p>
        </div>

        <section className={styles.plans} aria-label="Planos">
          <div className={styles.billing} role="radiogroup" aria-label="Forma de cobrança">
            <button
              type="button"
              role="radio"
              aria-checked={billing === 'annual'}
              className={`${styles.billingOption} ${billing === 'annual' ? styles.billingActive : ''}`}
              onClick={() => setBilling('annual')}
            >
              Anual
              <span className={styles.billingSaving}>{prices.annualDiscount}</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={billing === 'monthly'}
              className={`${styles.billingOption} ${billing === 'monthly' ? styles.billingActive : ''}`}
              onClick={() => setBilling('monthly')}
            >
              Mensal
            </button>
          </div>

          <div className={styles.cards}>
            <article className={styles.card}>
              <h2 className={styles.planName}>Grátis</h2>
              <div className={styles.price}>
                <span className={styles.priceValue}>{prices.free}</span>
                <span className={styles.priceNote}>Para sempre</span>
              </div>
              <p className={styles.planDescription}>
                Para quem quer um jeito simples de organizar suas tarefas do dia a dia.
              </p>
              <Button
                className={`${chrome.poppinsButton} ${styles.darkCta}`}
                href={signupHref}
                size="lg"
                onClick={(e) => goAttributed(e, 'plan_free')}
              >
                Começar grátis
              </Button>
              <hr className={styles.divider} />
              <ul className={styles.features}>
                {FREE_FEATURES.map((feature) => (
                  <li key={feature}>
                    <Check />
                    {feature}
                  </li>
                ))}
              </ul>
            </article>

            <article className={`${styles.card} ${styles.cardPro}`}>
              <h2 className={styles.planName}>Pro</h2>
              <div className={styles.price}>
                <span className={styles.priceRow}>
                  <span className={styles.priceValue}>{pro.perMonth}</span>
                  <span className={styles.pricePeriod}>/mês</span>
                </span>
                <span className={styles.priceNote}>{pro.note}</span>
              </div>
              <p className={styles.planDescription}>
                A Jarvi tira as coisas da sua cabeça: por voz, WhatsApp ou conversa.
              </p>
              <Button
                className={chrome.poppinsButton}
                href={signupHref}
                size="lg"
                onClick={(e) => goAttributed(e, 'plan_pro')}
              >
                Testar 7 dias grátis
              </Button>
              <hr className={styles.divider} />
              <ul className={styles.features}>
                {PRO_FEATURES.map((feature) => (
                  <li key={feature}>
                    <Check light />
                    {feature}
                  </li>
                ))}
              </ul>
            </article>
          </div>
          <button
            type="button"
            className={styles.currencySwitch}
            onClick={() => setCurrency((current) => (current === 'BRL' ? 'USD' : 'BRL'))}
          >
            {currency === 'BRL' ? 'Ver preços em dólar (US$)' : 'Ver preços em reais (R$)'}
          </button>
        </section>
      </header>

      <div className={styles.content}>
        <section className={styles.compare} aria-labelledby="compare-title">
          <div className={styles.compareHead}>
            <h2 id="compare-title" className={styles.sectionTitle}>
              Compare os planos
            </h2>
            <p className={styles.compareSubtitle}>Grátis e Pro lado a lado, cada um na sua coluna.</p>
          </div>
          <div className={styles.tableWrap}>
            {/* Outline + badge drawn over the Pro column. */}
            <div className={styles.proOutline} aria-hidden="true">
              <span className={styles.proBadge}>7 dias grátis</span>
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
                  <th scope="col">Grátis</th>
                  <th scope="col">Pro</th>
                </tr>
              </thead>
              {COMPARISON.map((group) => (
                <tbody key={group.title}>
                  <tr className={styles.groupRow}>
                    <th scope="colgroup" colSpan={3}>
                      {group.title}
                    </th>
                  </tr>
                  {group.rows.map((row) => (
                    <tr key={row.label}>
                      <th scope="row">
                        <span className={styles.rowLabel}>
                          {row.label}
                          <InfoTip label={row.label} text={row.tooltip} />
                        </span>
                      </th>
                      <td>
                        <CellValue value={row.free} />
                      </td>
                      <td>
                        <CellValue value={row.pro} />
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
                        Começar grátis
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
                        Testar 7 dias grátis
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
            Perguntas frequentes
          </h2>
          <div className={styles.faqList}>
            {FAQ.map((item) => (
              <div key={item.question} className={styles.faqItem}>
                <h3>{item.question}</h3>
                <p>{item.answer}</p>
              </div>
            ))}
          </div>
        </section>
      </div>

      <CtaFooter signupHref={signupHref} goAttributed={goAttributed} />
    </main>
  );
}

/** Info icon that shows a tooltip on hover, focus or tap. */
function InfoTip({ label, text }: { label: string; text: string }) {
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
        aria-label={`Sobre: ${label}`}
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
