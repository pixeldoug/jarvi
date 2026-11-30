import {
  createContext,
  useContext,
  useEffect,
  useCallback,
  useRef,
  type ReactNode,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../lib/apiClient';
import { PLAN_EVENT, type UsageKind } from '../lib/plans';
import { i18n } from '../i18n';

export type PlanType = 'monthly' | 'annual' | 'lifetime' | null;
export type Plan = 'free' | 'pro';

export type PlanUsage = Record<UsageKind, { used: number; limit: number | null }>;

interface SubscriptionStatus {
  status: 'none' | 'trialing' | 'active' | 'past_due' | 'canceled';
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

  const hasToken = !!localStorage.getItem('jarvi_token');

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
  const trialEnded = plan === 'free' && subscription?.status !== 'canceled' && subscription?.status !== 'past_due';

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
