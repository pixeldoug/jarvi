import { captureProductEvent } from '../../../lib/productAnalytics';
import { useEffect, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../contexts/AuthContext';
import { useBillingSession, useSubscription } from '../../../contexts/SubscriptionContext';
import { useFormat } from '../../../i18n';
import { apiClient } from '../../../lib/apiClient';
import { DeleteAccountDialog } from '../account/SettingsDialog/DeleteAccountDialog';
import { Button, Logo, toast } from '../../ui';
import { SubscriptionActions } from './SubscriptionActions';
import styles from './UpgradeDialog/UpgradeDialog.module.css';
import { readSignupPlan } from '../../../lib/signupPlan';
import type { UpsellPlanId } from './usePlanOptions';

type Price = { plan: UpsellPlanId; currency: string; amount: number };

function OfferCheckout({ variant, again }: { variant: 'B' | 'C'; again: boolean }) {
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

  async function checkout(price: Price) {
    setBusy(true);
    setFailed(false);
    try {
      const { url } = await withSession(() => {
        captureProductEvent('offer_checkout_clicked', { chatgpt_pro_v2: variant, plan: price.plan });
        return apiClient.post<{ url: string }>('/api/subscriptions/checkout', price);
      });
      window.location.assign(url);
    } catch {
      setBusy(false);
      setFailed(true);
      void query.refetch();
    }
  }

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
  useEffect(() => {
    if (!selling || !returning) return;
    // A redirect simply prompts a status refresh. Only the webhook links a subscription.
    const timers = [1500, 4000, 9000].map((ms) => setTimeout(() => void refreshSubscription(), ms));
    return () => timers.forEach(clearTimeout);
  }, [selling, returning, refreshSubscription]);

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
  const gate = (
    <main className={styles.offerScreen}>
      <section className={styles.body}>
        <Logo />
        {!state || !singlePlan ? <p role="status">{error ? t('card.unavailable') : t('status.loading', { ns: 'common' })}</p>
          : selling ? <OfferCheckout variant={variant} again={again} /> : <ManageOffer />}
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
      </section>
    </main>
  );
  return (
    <>
      {/* Hidden, not removed: the sign-up keeps the answers behind the plan screen. */}
      {open && <div className={manage ? styles.pageBehind : styles.page}>{children}</div>}
      {!open || manage ? gate : !user.onboardingCompletedAt && (
        <div className={styles.manageOffer}>
          <Button variant="secondary" size="small" onClick={() => setManage(true)}>{t('payments.managePlan')}</Button>
        </div>
      )}
    </>
  );
}
