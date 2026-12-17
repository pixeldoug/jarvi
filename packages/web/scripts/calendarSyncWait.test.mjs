import assert from 'node:assert/strict';
import { it } from 'node:test';
import { readCalendarSyncWait, refreshCalendarSyncWait } from '../src/components/features/apps/calendarSyncWait.ts';

it('shows the actual quota delay for both the original error and a throttled retry', () => {
  for (const response of [{ code: 'GOOGLE_CALENDAR_SYNC_FAILED' }, { status: 'throttled' }]) {
    const wait = readCalendarSyncWait({ ...response, throttleReason: 'quota', retryAfterSeconds: 300 }, 1000);
    assert.deepEqual(wait, { reason: 'quota', seconds: 300, until: 301000 });
    assert.equal(refreshCalendarSyncWait(wait, 299500).seconds, 2);
    assert.equal(refreshCalendarSyncWait(wait, 301000), null);
    assert.equal(refreshCalendarSyncWait(wait, 500000), null);
  }
});

it('distinguishes retries from recent runs and tolerates busy, invalid and older responses', () => {
  for (const reason of ['recent', 'retry']) {
    assert.equal(readCalendarSyncWait({ throttleReason: reason, retryAfterSeconds: 15 }).reason, reason);
  }
  assert.equal(readCalendarSyncWait({ status: 'throttled' }), null);
  assert.equal(readCalendarSyncWait({ throttleReason: 'busy', retryAfterSeconds: 10 }), null);
  for (const retryAfterSeconds of [null, '10', 0, -1, Infinity]) {
    assert.equal(readCalendarSyncWait({ throttleReason: 'quota', retryAfterSeconds }), null);
  }
});
