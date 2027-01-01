import { captureProductEvent } from '../../../lib/productAnalytics';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../contexts/AuthContext';
import { useBillingSession, useSubscription } from '../../../contexts/SubscriptionContext';
import { useFormat } from '../../../i18n';
import { apiClient } from '../../../lib/apiClient';
import { DeleteAccountDialog } from '../account/SettingsDialog/DeleteAccountDialog';
import { Button, Logo, toast } from '../../ui';
import { Loading } from '../../ui/Loading';
import { SubscriptionActions } from './SubscriptionActions';
import styles from './UpgradeDialog/UpgradeDialog.module.css';
import { checkoutWasOpened, rememberCheckoutOpened } from '../../../lib/directCheckout';
import { readSignupPlan } from '../../../lib/signupPlan';
import { ManageOfferContext } from './manageOfferContext';
import { SHOW_INTERVIEW } from '../../../lib/signupInterview';
import type { UpsellPlanId } from './usePlanOptions';

type Price = { plan: UpsellPlanId; currency: string; amount: number };

/** How long a confirmed card waits for Stripe's webhook before the plan screen comes back. */
const UNLOCK_MS = 24_000;

function Progress({ text }: { text: string }) {
  return (
    <>
      <Loading size="lg" />
      <p className={styles.description}>{text}</p>
    </>
  );
}

/** `direct` opens Stripe without a click; `onShown` says that the plans are on screen after all. */
function OfferCheckout({ variant, again, direct, onShown }: {
  variant: 'B' | 'C'; again: boolean; direct: boolean; onShown: () => void;
}) {
  // Paid when confirming: B after its trial, and anyone coming back.
  const paysNow = variant === 'B' || again;
  const copy = again ? 'again' : paysNow ? 'noCard' : 'card';
  const { t } = useTranslation('subscription');
  const { user } = useAuth();
  const withSession = useBillingSession();
  const { formatCurrency } = useFormat();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // The ordinary upsell cards use fallback amounts and Payment Links. Neither
  // is valid for this checkout, which needs a current server quote.
  const query = useQuery({
    queryKey: ['offer-prices', user?.id, user?.locale],
    queryFn: () => withSession(() => apiClient.get<{ prices: Price[] }>('/api/subscriptions/prices')),
    retry: false,
  });

  // The plan chosen on the site comes first.
  const [chosen] = useState(readSignupPlan);
  const prices = [...(query.data?.prices ?? [])].sort((a, b) => Number(b.plan === chosen) - Number(a.plan === chosen));

  async function checkout(price: Price, automatic = false) {
    setBusy(true);
    setFailed(false);
    try {
      const { url } = await withSession(() => {
        captureProductEvent('offer_checkout_clicked', { chatgpt_pro_v2: variant, plan: price.plan, automatic });
        return apiClient.post<{ url: string }>('/api/subscriptions/checkout', price);
      });
      rememberCheckoutOpened();
      window.location.assign(url);
    } catch {
      setBusy(false);
      setFailed(true);
      onShown();
      void query.refetch();
    }
  }

  // Monthly unless the site said annual: the Stripe page offers the annual one too.
  const first = prices.find((price) => price.plan === (chosen ?? 'monthly'));
  const started = useRef(false);
  useEffect(() => {
    if (!direct || started.current) return;
    if (first) {
      started.current = true;
      void checkout(first, true);
    } else if (query.isError || query.isSuccess) {
      onShown();
    }
    // Once, as soon as the prices arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [direct, first, query.isError, query.isSuccess]);

  // The browser's back button can bring this page back as it was left, still opening Stripe.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setBusy(false);
      onShown();
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, [onShown]);

  if (direct) return <Progress text={t('card.opening')} />;

  return (
    <>
      <h1 className={styles.title}>{t(`${copy}.title`)}</h1>
      <p className={styles.description}>{t(`${copy}.terms`)}{again && variant === 'C' && ' ' + t('again.credit')}</p>
      {query.isLoading && <p role="status">{t('status.loading', { ns: 'common' })}</p>}
      {(query.isError || failed) && <p role="alert">{t('card.unavailable')}</p>}
      <div className={styles.plansGrid}>
        {prices.map((price) => (
          <div key={price.plan} className={styles.planCard}>
            <div className={styles.planCardInfo}>
              <h2 className={styles.planCardTitle}>{t(`plans.names.${price.plan}`)}</h2>
              <p className={styles.planPriceMain}>
                {t(`card.${price.plan}`, { amount: formatCurrency(price.amount, price.currency) })}
              </p>
              {price.plan === 'annual' && (
                <p className={styles.planCardDescription}>
                  {t('card.annualPerMonth', { amount: formatCurrency(Math.round(price.amount / 12), price.currency) })}
                </p>
              )}
            </div>
            <Button fullWidth variant={chosen && price.plan !== chosen ? 'secondary' : 'primary'} disabled={busy} onClick={() => void checkout(price)}>{t(paysNow ? 'noCard.start' : 'card.start')}</Button>
          </div>
        ))}
      </div>
    </>
  );
}

export function ManageOffer() {
  const { subscription, refreshSubscription } = useSubscription();
  const withSession = useBillingSession();
  const { formatDate } = useFormat();
  const { t } = useTranslation('subscription');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const trial = subscription?.status === 'trialing' && subscription.trialEndsAt;
  const internalTrial = trial && subscription?.offerVariant === 'B';
  const again = subscription?.canResubscribe;
  async function manage() {
    setBusy(true);
    setFailed(false);
    try {
      if (trial) {
        await withSession(() => apiClient.post('/api/subscriptions/cancel', {}));
        await refreshSubscription();
      } else {
        const { url } = await withSession(() => apiClient.post<{ url: string }>('/api/subscriptions/portal', {}));
        window.location.assign(url);
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={styles.body}>
      {!again && <h2 className={styles.title}>{t('plans.proFallback')}</h2>}
      {trial && <p className={styles.description}>{t(internalTrial ? 'noCard.ends' : 'card.ends', {
        date: formatDate(trial, { dateStyle: 'long', timeStyle: 'short' }),
      })}</p>}
      {subscription?.offerState === 'inactive' && !again && <p>{t('card.inactive')}</p>}
      {failed && <p role="alert">{t('errors.generic', { ns: 'common' })}</p>}
      {internalTrial ? null : trial && confirm ? (
        <>
          <p>{t('card.confirm')}</p>
          <Button variant="destructive" disabled={busy} onClick={() => void manage()}>{t('card.cancel')}</Button>
          <Button variant="secondary" onClick={() => setConfirm(false)}>{t('actions.back', { ns: 'common' })}</Button>
        </>
      ) : (
        <Button variant="secondary" disabled={busy} onClick={() => trial ? setConfirm(true) : void manage()}>
          {trial ? t('card.cancel') : t(again ? 'again.portal' : 'payments.managePlan')}
        </Button>
      )}
      {!internalTrial && !again && !confirm && <SubscriptionActions />}
    </div>
  );
}

function DisconnectIntegration({ service }: { service: 'gmail' | 'calendar' }) {
  const { refreshSubscription } = useSubscription();
  const withSession = useBillingSession();
  const { t } = useTranslation('subscription');
  const [phase, setPhase] = useState<'idle' | 'confirm' | 'saving' | 'failed' | 'done'>('idle');
  async function disconnect() {
    setPhase('saving');
    try {
      const path = service === 'gmail' ? '/api/gmail/disconnect' : '/api/google-calendar/disconnect';
      await withSession(() => apiClient.delete(path));
      setPhase('done');
      await refreshSubscription();
    } catch {
      setPhase('failed');
    }
  }
  if (phase === 'done') return null;
  const confirming = phase === 'confirm' || phase === 'saving';
  return (
    <div>
      {confirming && <p role="status">{t(service === 'gmail' ? 'recovery.gmailConfirm' : 'recovery.calendarConfirm')}</p>}
      {phase === 'failed' && <p role="alert">{t('recovery.failed')}</p>}
      <Button disabled={phase === 'saving'} variant={confirming ? 'destructive' : 'secondary'}
        onClick={() => confirming ? void disconnect() : setPhase('confirm')}>
        {t(service === 'gmail' ? 'recovery.gmail' : 'recovery.calendar')}
      </Button>
      {confirming && <Button disabled={phase === 'saving'} variant="ghost" onClick={() => setPhase('idle')}>
        {t('actions.back', { ns: 'common' })}
      </Button>}
    </div>
  );
}

export function OfferGate({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const { subscription, error, refreshSubscription } = useSubscription();
  const { t } = useTranslation('subscription');
  const [deleting, setDeleting] = useState(false);
  const [manage, setManage] = useState(false);
  const state = subscription?.offerState;
  const variant = subscription?.offerVariant;
  const [back] = useState(() => new URLSearchParams(window.location.search).get('checkout'));
  const returning = new URLSearchParams(window.location.search).get('checkout') === 'success';
  const ordinary = !!user && (!user.hasOffer || variant === 'A');
  const again = state === 'inactive' && !!subscription?.canResubscribe;
  const selling = state === 'pending' || again;
  const [direct, setDirect] = useState(() => !back && !checkoutWasOpened());
  const showPlans = useCallback(() => setDirect(false), []);
  const openManage = useCallback(() => setManage(true), []);
  const opening = direct && state === 'pending' && variant === 'C' && !subscription?.checkoutRejected;
  const [late, setLate] = useState(false);
  const unlocking = selling && returning && !late && !subscription?.checkoutRejected;
  useEffect(() => {
    if (!unlocking) return;
    // A redirect simply prompts a status refresh. Only the webhook links a subscription.
    const refresh = setInterval(() => void refreshSubscription(), 1500);
    const giveUp = setTimeout(() => setLate(true), UNLOCK_MS);
    return () => {
      clearInterval(refresh);
      clearTimeout(giveUp);
    };
  }, [unlocking, refreshSubscription]);

  // Back from another Stripe page: say so, and refresh while the webhook arrives.
  const notice = back === 'card' && user ? 'back.card' : back === 'success' && ordinary ? 'back.paid' : null;
  useEffect(() => {
    if (!notice) return;
    toast.success(t(notice));
    const timers = [1500, 4000, 9000].map((ms) => setTimeout(() => void refreshSubscription(), ms));
    return () => timers.forEach(clearTimeout);
    // Once per return, not again when the language or the callbacks change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notice]);

  if (!user?.hasOffer || variant === 'A') return <>{children}</>;
  const singlePlan = variant === 'B' || variant === 'C';
  const open = singlePlan && state === 'current';
  // On the way in or out of Stripe there is nothing to choose: only the progress.
  const passing = opening || unlocking || (!state && !error && (direct || returning));
  const gate = (
    <main className={styles.offerScreen}>
      <section className={styles.body}>
        <Logo />
        {!state || !singlePlan ? <p role="status">{error ? t('card.unavailable') : t('status.loading', { ns: 'common' })}</p>
          : unlocking ? <Progress text={t('card.unlocking')} />
          : selling ? <OfferCheckout variant={variant} again={again} direct={opening} onShown={showPlans} /> : <ManageOffer />}
        {!passing && (
          <>
            {selling && subscription?.checkoutRejected && (
              <p role="alert">{t(variant === 'B' ? 'recovery.rejected' : 'recovery.credit')}</p>
            )}
            {selling && returning && !subscription?.checkoutRejected && <p role="status">{t(variant === 'B' || again ? 'noCard.waiting' : 'card.waiting')}</p>}
            {again && <ManageOffer />}
            {state === 'current'
              ? <Button variant="secondary" onClick={() => setManage(false)}>{t('actions.back', { ns: 'common' })}</Button>
              : <Button variant="secondary" onClick={() => window.location.reload()}>{t('actions.retry', { ns: 'common' })}</Button>}
            {subscription?.integrations?.gmail && <DisconnectIntegration key={user.id + 'gmail'} service="gmail" />}
            {subscription?.integrations?.calendar && <DisconnectIntegration key={user.id + 'calendar'} service="calendar" />}
            <Button variant="ghost" onClick={logout}>{t('actions.logout', { ns: 'common' })}</Button>
            <Button variant="ghost" onClick={() => setDeleting(true)}>{t('profile.deleteAccount.button', { ns: 'account' })}</Button>
            {deleting && <DeleteAccountDialog isOpen onClose={() => setDeleting(false)} onDeleted={logout} />}
          </>
        )}
      </section>
    </main>
  );
  return (
    <>
      {/* Hidden, not removed: the sign-up keeps the answers behind the plan screen. */}
      {open && (
        <ManageOfferContext.Provider value={openManage}>
          <div className={manage ? styles.pageBehind : styles.page}>{children}</div>
        </ManageOfferContext.Provider>
      )}
      {!open || manage ? gate : SHOW_INTERVIEW && !user.onboardingCompletedAt && (
        <div className={styles.manageOffer}>
          <Button variant="secondary" size="small" onClick={openManage}>{t('payments.managePlan')}</Button>
        </div>
      )}
    </>
  );
}
