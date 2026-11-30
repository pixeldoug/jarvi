import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';

import { subscriptionApi } from '@/api/endpoints';
import { appEvents } from '@/lib/events';
import type { SubscriptionInfo } from '@/types/models';

const subscriptionKey = ['subscription'] as const;

/**
 * A request was refused with `subscription_required`: that server enforces
 * plans, whatever this build is (a dev build can point at staging). Cleared
 * once the status says the plan is active again.
 */
let blockedByServer = false;
const blockedListeners = new Set<() => void>();

function setBlockedByServer(value: boolean) {
  if (blockedByServer === value) return;
  blockedByServer = value;
  blockedListeners.forEach((listener) => listener());
}

appEvents.on('subscription_required', () => setBlockedByServer(true));

function subscribeBlocked(listener: () => void) {
  blockedListeners.add(listener);
  return () => {
    blockedListeners.delete(listener);
  };
}

export function daysLeftInTrial(info: SubscriptionInfo | undefined, now: Date = new Date()): number | null {
  if (!info?.trialEndsAt || info.status !== 'trialing') return null;
  const diff = new Date(info.trialEndsAt).getTime() - now.getTime();
  return Math.max(0, Math.ceil(diff / 86_400_000));
}

/** Grátis or Pro. Servers before the Grátis plan don't send `plan`: their rule was "active or nothing". */
export function planOf(info: SubscriptionInfo | undefined): 'free' | 'pro' | null {
  if (!info) return null;
  return info.plan ?? (info.isActive ? 'pro' : 'free');
}

export function useSubscription() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: subscriptionKey, queryFn: subscriptionApi.status, staleTime: 5 * 60_000 });
  const blocked = useSyncExternalStore(subscribeBlocked, () => blockedByServer);
  const isActive = query.data?.isActive;

  useEffect(() => {
    if (isActive) setBlockedByServer(false);
  }, [isActive]);

  useEffect(
    () => appEvents.on('subscription_required', () => void queryClient.invalidateQueries({ queryKey: subscriptionKey })),
    [queryClient],
  );

  return {
    ...query,
    daysLeft: daysLeftInTrial(query.data),
    plan: planOf(query.data),
    // A server with the Grátis plan never refuses with `subscription_required`
    // (it answers per feature); only an older server still blocks the app.
    trialExpired: blocked && !isActive,
    /** Refetches the status and returns it. */
    refresh: async () => {
      await queryClient.invalidateQueries({ queryKey: subscriptionKey });
      return queryClient.getQueryData<SubscriptionInfo>(subscriptionKey);
    },
  };
}
