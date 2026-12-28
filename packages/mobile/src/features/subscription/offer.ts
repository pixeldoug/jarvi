import type { SubscriptionInfo } from '@/types/models';

// Enrollment comes from the authenticated profile. Never assign a device
// based on its locale, URL or the state of a previous account.
export function offerGate(enrolled: boolean, info?: SubscriptionInfo) {
  if (!enrolled || info?.offerVariant === 'A') return null;
  if (!info?.offerVariant || !info.offerState) return 'unavailable';
  if (info.offerState === 'current' && info.isActive) return null;
  if (info.offerState === 'pending') return info.offerVariant === 'C' ? 'beforeTrial' : 'afterTrial';
  return 'inactive';
}

export function canCancelTrial(info?: SubscriptionInfo) {
  return info?.offerVariant === 'C' && info.offerState === 'current' && info.status === 'trialing' && info.isActive;
}

