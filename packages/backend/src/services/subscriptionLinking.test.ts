import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { invoiceSubscriptionId, isLinkedSubscription, subscriptionEventApplies } from './subscriptionLinking';

describe('subscriptionEventApplies', () => {
  it('always syncs the subscription the row holds', () => {
    for (const status of ['active', 'past_due', 'canceled', 'incomplete', 'incomplete_expired', 'unpaid']) {
      assert.equal(subscriptionEventApplies('sub_a', { id: 'sub_a', status }), true, status);
    }
  });

  it('lets a paid or trialing subscription replace another one, or be the first', () => {
    assert.equal(subscriptionEventApplies('sub_a', { id: 'sub_b', status: 'active' }), true);
    assert.equal(subscriptionEventApplies('sub_a', { id: 'sub_b', status: 'trialing' }), true);
    assert.equal(subscriptionEventApplies(null, { id: 'sub_b', status: 'active' }), true);
  });

  it('ignores an unpaid or dead attempt that is not the one linked', () => {
    // A boleto never paid expires while the card subscription bought after it is active.
    assert.equal(subscriptionEventApplies('sub_card', { id: 'sub_boleto', status: 'incomplete_expired' }), false);
    assert.equal(subscriptionEventApplies('sub_card', { id: 'sub_boleto', status: 'incomplete' }), false);
    assert.equal(subscriptionEventApplies('sub_card', { id: 'sub_old', status: 'canceled' }), false);
    assert.equal(subscriptionEventApplies('sub_card', { id: 'sub_old', status: 'past_due' }), false);
  });

  it('does not let a declined card end the app trial (no subscription linked yet)', () => {
    assert.equal(subscriptionEventApplies(null, { id: 'sub_try', status: 'incomplete' }), false);
    assert.equal(subscriptionEventApplies(undefined, { id: 'sub_try', status: 'incomplete_expired' }), false);
  });
});

describe('isLinkedSubscription', () => {
  it('is true only for the subscription the row holds', () => {
    assert.equal(isLinkedSubscription('sub_a', 'sub_a'), true);
    assert.equal(isLinkedSubscription('sub_a', 'sub_b'), false);
    assert.equal(isLinkedSubscription(null, 'sub_b'), false);
  });

  it('counts an event that names no subscription', () => {
    assert.equal(isLinkedSubscription('sub_a', null), true);
    assert.equal(isLinkedSubscription(null, null), true);
  });
});

describe('invoiceSubscriptionId', () => {
  it('reads the older and the newer invoice shapes', () => {
    assert.equal(invoiceSubscriptionId({ subscription: 'sub_1' }), 'sub_1');
    assert.equal(invoiceSubscriptionId({ subscription: { id: 'sub_2' } }), 'sub_2');
    assert.equal(
      invoiceSubscriptionId({ parent: { subscription_details: { subscription: 'sub_3' } } }),
      'sub_3',
    );
  });

  it('is null for an invoice without a subscription', () => {
    assert.equal(invoiceSubscriptionId({}), null);
    assert.equal(invoiceSubscriptionId({ subscription: null, parent: null }), null);
    assert.equal(invoiceSubscriptionId(null), null);
  });
});
