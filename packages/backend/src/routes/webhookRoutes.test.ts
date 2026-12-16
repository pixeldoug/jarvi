import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { LINKING_RACE_WINDOW_SECONDS, isLinkingRaceStillPossible } from './webhookRoutes';

describe('isLinkingRaceStillPossible', () => {
  const now = Date.UTC(2026, 11, 15, 16, 0, 0);
  const secondsAgo = (s: number) => now / 1000 - s;

  it('keeps retrying a fresh event (checkout.session.completed may be on its way)', () => {
    assert.equal(isLinkingRaceStillPossible(secondsAgo(30), now), true);
    assert.equal(isLinkingRaceStillPossible(secondsAgo(LINKING_RACE_WINDOW_SECONDS - 1), now), true);
  });

  it('stops for an event hours old (production retried one for 19 h on 2026-12-14/15)', () => {
    assert.equal(isLinkingRaceStillPossible(secondsAgo(LINKING_RACE_WINDOW_SECONDS), now), false);
    assert.equal(isLinkingRaceStillPossible(secondsAgo(19 * 3600), now), false);
  });
});
