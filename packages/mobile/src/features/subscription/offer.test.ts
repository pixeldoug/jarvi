import type { SubscriptionInfo } from '@/types/models';
import { canCancelTrial, offerGate } from './offer';

const base: SubscriptionInfo = {
  status: 'none', trialEndsAt: null, currentPeriodEnd: null, isActive: false,
};

describe('authenticated Pro offer on another device', () => {
  it('preserves off, legacy and A including free and blocks unknown enrolled accounts', () => {
    expect(offerGate(false)).toBeNull();
    expect(offerGate(true, { ...base, plan: 'free', offerVariant: 'A' })).toBeNull();
    expect(offerGate(true, base)).toBe('unavailable');
    expect(offerGate(true)).toBe('unavailable');
  });

  it.each(['B', 'C'] as const)('uses server access for %s before onboarding', (offerVariant) => {
    const info = { ...base, offerVariant };
    expect(offerGate(true, { ...info, offerState: 'pending' })).toBe(offerVariant === 'C' ? 'beforeTrial' : 'afterTrial');
    const trial = { ...info, status: 'trialing', offerState: 'current', isActive: true } as const;
    expect(offerGate(true, trial)).toBeNull();
    expect(canCancelTrial(trial)).toBe(offerVariant === 'C');
    expect(offerGate(true, { ...trial, status: 'active' })).toBeNull();
    expect(canCancelTrial({ ...trial, status: 'active' })).toBe(false);
    expect(offerGate(true, { ...trial, offerState: 'inactive' })).toBe('inactive');
    expect(offerGate(true, { ...trial, isActive: false })).toBe('inactive');
  });
});

