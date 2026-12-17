import {
  createContext,
  useContext,
  useEffect,
  useCallback,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../lib/apiClient';
import { useAuth } from './AuthContext';
import { CHECKOUT_RETURN_PARAM, PLAN_EVENT, type UsageKind } from '../lib/plans';
import { i18n } from '../i18n';
import { toast } from '../components/ui/Sonner';

/** How long to keep asking for the plan after a checkout (the webhook can lag). */
const CHECKOUT_POLL_MS = 2000;
const CHECKOUT_POLL_TRIES = 20;

export type PlanType = 'monthly' | 'annual' | 'lifetime' | null;
export type Plan = 'free' | 'pro';

export type PlanUsage = Record<UsageKind, { used: number; limit: number | null }>;

interface SubscriptionStatus {
  /** `incomplete`: a checkout was finished and its payment is not confirmed yet (a boleto). */
  status: 'none' | 'trialing' | 'active' | 'past_due' | 'canceled' | 'incomplete';
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  isActive: boolean;
  trialExtended: boolean;
  planType: PlanType;
  /** Grátis or Pro (the 7-day trial is Pro). Older APIs omit it. */
  plan?: Plan;
  /** What Grátis used this month; limits are null in Pro. */
  usage?: PlanUsage;
  usageResetsAt?: string;
}

interface SubscriptionContextType {
  subscription: SubscriptionStatus | null;
  isLoading: boolean;
  error: string | null;
  refreshSubscription: () => Promise<void>;
  hasActiveSubscription: boolean;
  needsSubscription: boolean;
  daysLeftInTrial: number | null;
  trialExtended: boolean;
  /** Grátis or Pro, once the server answered (null while loading). */
  plan: Plan | null;
  isPro: boolean;
  usage: PlanUsage | null;
  usageResetsAt: string | null;
  /** The 7-day trial ended and the user is on Grátis (shown once). */
  trialEnded: boolean;
  /** Just back from a paid checkout, before the server shows the plan as Pro. */
  awaitingCheckout: boolean;
}

const defaultSubscription: SubscriptionStatus = {
  status: 'none',
  trialEndsAt: null,
  currentPeriodEnd: null,
  isActive: false,
  trialExtended: false,
  planType: null,
};

const SubscriptionContext = createContext<SubscriptionContextType | null>(null);

interface SubscriptionProviderProps {
  children: ReactNode;
}

export function SubscriptionProvider({ children }: SubscriptionProviderProps) {
  const queryClient = useQueryClient();
  const lastRefreshAt = useRef(0);
  const { token } = useAuth();

  // Follows the session in AuthContext, so signing in without a reload (the
  // login form, Google, WhatsApp) starts the plan query. Reading only
  // localStorage at render missed it: nothing re-rendered this provider, and a
  // paying account read "Plano Grátis" until the page was reloaded (demo
  // account, 2026-12-15). localStorage covers the first render, before
  // AuthContext has read the stored token.
  const hasToken = Boolean(token ?? localStorage.getItem('jarvi_token'));

  // Another account signed in in this tab (no reload): its plan, not the
  // cached one of the previous account.
  const previousToken = useRef(token);
  useEffect(() => {
    if (previousToken.current && token && previousToken.current !== token) {
      void queryClient.resetQueries({ queryKey: ['subscription'] });
    }
    previousToken.current = token;
  }, [token, queryClient]);

  const query = useQuery<SubscriptionStatus>({
    queryKey: ['subscription'],
    queryFn: async () => {
      const token = localStorage.getItem('jarvi_token');
      if (!token) return defaultSubscription;

      try {
        return await apiClient.get<SubscriptionStatus>('/api/subscriptions/status');
      } catch (err: any) {
        if (err?.status === 401) return defaultSubscription;
        throw err;
      }
    },
    enabled: hasToken,
    staleTime: 60_000,
    placeholderData: hasToken ? undefined : defaultSubscription,
  });

  const { data: subscription, isLoading, error: queryError } = query;

  const error = queryError ? (queryError instanceof Error ? queryError.message : i18n.t('subscription:paymentForm.errors.unknown')) : null;

  // Refresh when backend returns 403 subscription_required
  useEffect(() => {
    const handleSubscriptionRequired = () => {
      queryClient.invalidateQueries({ queryKey: ['subscription'] });
    };
    window.addEventListener('jarvi:subscription_required', handleSubscriptionRequired);
    window.addEventListener(PLAN_EVENT, handleSubscriptionRequired);
    return () => {
      window.removeEventListener('jarvi:subscription_required', handleSubscriptionRequired);
      window.removeEventListener(PLAN_EVENT, handleSubscriptionRequired);
    };
  }, [queryClient]);

  // Refresh on tab focus / visibility change (with 5s throttle)
  useEffect(() => {
    const maybeRefresh = () => {
      const now = Date.now();
      if (now - lastRefreshAt.current < 5000) return;
      lastRefreshAt.current = now;
      queryClient.invalidateQueries({ queryKey: ['subscription'] });
    };

    const handleFocus = () => maybeRefresh();
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') maybeRefresh();
    };

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [queryClient]);

  // Back from Stripe Checkout (`?checkout=success`). The webhook that turns
  // the account Pro can land a moment after the redirect, so ask again for a
  // while, and say so when it does. (A boleto is paid later: nothing to say.)
  const checkoutReturnRead = useRef(false);
  const [awaitingCheckout, setAwaitingCheckout] = useState(false);
  useEffect(() => {
    if (checkoutReturnRead.current) return;
    checkoutReturnRead.current = true;
    const params = new URLSearchParams(window.location.search);
    const result = params.get(CHECKOUT_RETURN_PARAM);
    if (result === null) return;
    params.delete(CHECKOUT_RETURN_PARAM);
    const rest = params.toString();
    window.history.replaceState(
      window.history.state,
      '',
      `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`,
    );
    if (result === 'success' && hasToken) setAwaitingCheckout(true);
  }, [hasToken]);

  useEffect(() => {
    if (!awaitingCheckout) return;
    let tries = 0;
    const timer = window.setInterval(() => {
      // Logged out meanwhile: nothing to wait for, nothing to say.
      if (!localStorage.getItem('jarvi_token')) {
        setAwaitingCheckout(false);
        return;
      }
      tries += 1;
      if (tries > CHECKOUT_POLL_TRIES) {
        setAwaitingCheckout(false);
        // Not confirmed yet (a boleto, a slow confirmation): say what happens next.
        toast.info(i18n.t('subscription:payments.checkoutPending'), { duration: 8000 });
        return;
      }
      // Keep a request that is still on its way: a slow answer must not be
      // thrown away by the next tick.
      queryClient.invalidateQueries({ queryKey: ['subscription'] }, { cancelRefetch: false });
    }, CHECKOUT_POLL_MS);
    return () => window.clearInterval(timer);
  }, [awaitingCheckout, queryClient]);

  const paidPlanActive = !query.isPlaceholderData && subscription?.status === 'active';
  useEffect(() => {
    if (!awaitingCheckout || !paidPlanActive) return;
    setAwaitingCheckout(false);
    // Longer than the 2 s default: the user has just landed back on the page.
    toast.success(i18n.t('subscription:payments.checkoutSuccess'), { duration: 6000 });
  }, [awaitingCheckout, paidPlanActive]);

  const refreshSubscription = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ['subscription'] });
  }, [queryClient]);

  const daysLeftInTrial = (() => {
    if (!subscription?.trialEndsAt || subscription.status !== 'trialing') return null;
    const trialEnd = new Date(subscription.trialEndsAt);
    const now = new Date();
    const diffTime = trialEnd.getTime() - now.getTime();
    return Math.max(0, Math.ceil(diffTime / (1000 * 60 * 60 * 24)));
  })();

  const hasActiveSubscription = subscription?.isActive ?? false;
  const needsSubscription = subscription?.status === 'none';
  const trialExtended = subscription?.trialExtended ?? false;

  // Only trust REAL server data: right after an SPA login the context still
  // holds the pre-login placeholder (`status: 'none'`).
  const hasRealData = !query.isPlaceholderData && query.dataUpdatedAt > 0;
  const plan: Plan | null =
    hasToken && hasRealData && subscription
      ? subscription.plan ?? (subscription.isActive ? 'pro' : 'free')
      : null;
  // Every account starts with 7 days of Pro, so Grátis without a canceled
  // plan means the trial ended (the API reports it as 'none' or 'trialing').
  const trialEnded =
    plan === 'free' && !['canceled', 'past_due', 'incomplete'].includes(subscription?.status ?? '');

  const value: SubscriptionContextType = {
    subscription: subscription ?? null,
    isLoading,
    error,
    refreshSubscription,
    hasActiveSubscription,
    needsSubscription,
    daysLeftInTrial,
    trialExtended,
    plan,
    isPro: plan === 'pro',
    usage: subscription?.usage ?? null,
    usageResetsAt: subscription?.usageResetsAt ?? null,
    trialEnded,
    awaitingCheckout,
  };

  return (
    <SubscriptionContext.Provider value={value}>
      {children}
    </SubscriptionContext.Provider>
  );
}

export function useSubscription() {
  const context = useContext(SubscriptionContext);
  if (!context) {
    throw new Error('useSubscription must be used within a SubscriptionProvider');
  }
  return context;
}
