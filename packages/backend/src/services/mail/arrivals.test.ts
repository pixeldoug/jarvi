import assert from 'node:assert/strict';
import test from 'node:test';
import { ArrivalMonitor, gmailChanges, inboxDelta, outlookChanges, ReadBudget, ReadFailure, type Reader } from './arrivals';

const hour = 3_600_000;
const link = (n: string) => inboxDelta + '?$deltatoken=' + n;
const subject = { id: 'new', subject: 'Revisar ata' };

function clock(cursor: string, read: Reader, limit = 288, interval = hour) {
  let now = 0;
  const monitor = new ArrivalMonitor(cursor, read, new ReadBudget(limit), () => now, interval);
  return {
    monitor,
    advance(ms: number) { now += ms; return monitor.run(); },
    signal() { monitor.notify(); now += 1_000; return monitor.run(); },
  };
}

test('Gmail keeps 64-bit history IDs, filters non-Inbox changes and coalesces duplicate events', async () => {
  const initial = '9007199254740993';
  const history: string[] = [];
  const details: string[] = [];
  const message = { id: 'new', labelIds: ['INBOX'] };
  const reader = gmailChanges(async (cursor, page) => {
    history.push(cursor);
    if (page) return { historyId: '9007199254740995', history: [{ messagesAdded: [
      { message }, { message: { id: 'archived' } }, { message: { id: 'gone' } },
    ] }] };
    return { historyId: '9007199254740995', nextPageToken: 'page', history: [
      { messagesAdded: [{ message }, { message: { id: 'out', labelIds: ['SENT'] } }] },
    ] };
  }, async id => {
    details.push(id);
    return id === 'gone' ? null : { inbox: id === 'new', subject: subject.subject };
  });
  const { monitor, advance, signal } = clock(initial, reader);
  await advance(hour - 1);
  assert.deepEqual(history, []);
  monitor.notify();
  monitor.notify();
  await signal();
  assert.deepEqual(history, [initial, initial]);
  assert.deepEqual(details, ['new', 'archived', 'gone']);
  assert.deepEqual(monitor.messages, [subject]);
  await advance(hour); // Replay after a missed event must not duplicate the suggestion.
  assert.deepEqual(history.slice(2), ['9007199254740995', '9007199254740995']);
  assert.deepEqual(monitor.messages, [subject]);
});

test('Graph follows opaque Inbox pages, ignores removals and resumes at deltaLink after a lost notification', async () => {
  const calls: string[] = [];
  const next = inboxDelta + '?$skiptoken=a%2Bb%2Fc';
  const { monitor, advance } = clock(link('a'), outlookChanges(async cursor => {
    calls.push(cursor);
    if (cursor === link('a')) return { value: [subject, { id: 'old', subject: 'Removed' }], '@odata.nextLink': next };
    if (cursor === next) return { value: [{ id: 'old', '@removed': {} }, subject], '@odata.deltaLink': link('b') };
    return { value: [], '@odata.deltaLink': link('c') };
  }));
  await advance(hour);
  assert.deepEqual(monitor.messages, [subject]);
  await advance(hour);
  assert.deepEqual(calls, [link('a'), next, link('b')]);
});

test('partial pages, retries and provider Retry-After cannot advance cursor or be bypassed by new hints', async () => {
  const calls: string[] = [];
  const { monitor, advance, signal } = clock(link('a'), outlookChanges(async cursor => {
    calls.push(cursor);
    if (cursor === link('a')) return { value: [subject], '@odata.nextLink': link('b') };
    if (calls.length === 2) throw new ReadFailure('transient', 90_000);
    return { value: [], '@odata.deltaLink': link('c') };
  }));
  await signal();
  assert.deepEqual(monitor.messages, []);
  await signal();
  await advance(88_999);
  assert.equal(calls.length, 2);
  await advance(1);
  assert.deepEqual(calls, [link('a'), link('b'), link('a'), link('b')]);
  assert.deepEqual(monitor.messages, [subject]);
});

test('foreign continuation, expired history/delta or revoked grant pauses instead of reimporting old mail', async () => {
  for (const kind of ['foreign', 'gap', 'revoked'] as const) {
    let calls = 0;
    const { monitor, signal, advance } = clock(link('a'), outlookChanges(async () => {
      calls++;
      if (kind === 'foreign') return { value: [subject], '@odata.nextLink': 'https://untrusted.invalid/' };
      throw new ReadFailure(kind);
    }));
    await signal();
    await advance(hour * 24);
    await signal();
    assert.equal(calls, 1);
    assert.equal(monitor.paused, kind === 'revoked' ? 'revoked' : 'gap');
    assert.deepEqual(monitor.messages, []);
  }
});

test('an event during a read is coalesced and a late result after disconnect is discarded', async () => {
  let release!: () => void;
  let reads = 0;
  const { monitor, advance, signal } = clock('10', gmailChanges(async () => {
    reads++;
    if (reads === 1) await new Promise<void>(done => { release = done; });
    return { historyId: '20', history: [{ messagesAdded: [{ message: { id: '1' } }] }] };
  }, async () => ({ ...subject, inbox: true })));
  const running = signal();
  await signal();
  assert.equal(reads, 1);
  release();
  await running;
  await advance(5_000);
  assert.equal(reads, 2);
  assert.equal(monitor.messages.length, 1);
  const late = advance(hour);
  monitor.stop();
  await late;
  await signal();
  assert.equal(reads, 3);
  assert.deepEqual(monitor.messages, []);
});

test('rolling budget includes detail reads and failed calls and blocks further attempts for 24 hours', async () => {
  let calls = 0;
  const { monitor, advance, signal } = clock('1', gmailChanges(async () => {
    calls++;
    return { historyId: '2', history: [{ messagesAdded: [{ message: { id: 'a' } }] }] };
  }, async () => {
    calls++;
    if (calls === 2) throw new Error('unavailable');
    return { subject: 'test', inbox: true };
  }), 2);
  await signal();
  await advance(30_000);
  await signal();
  assert.equal(calls, 2);
  assert.deepEqual(monitor.messages, []);
  await advance(24 * hour - 31_000);
  assert.equal(calls, 4);
  assert.equal(monitor.messages.length, 1);
});

test('page/capacity overflow is visible and never commits a truncated round', async () => {
  const { monitor, signal } = clock(link('a'), outlookChanges(async () => ({
    value: Array.from({ length: 101 }, (_, i) => ({ id: String(i), subject: 'test' })),
    '@odata.deltaLink': link('b'),
  })));
  await signal();
  assert.equal(monitor.paused, 'capacity');
  assert.deepEqual(monitor.messages, []);
});

test('one idle day: 24 hourly reconciliations vs 288 five-minute or 1440 one-minute polls per mailbox', async () => {
  for (const [minutes, expected] of [[60, 24], [5, 288], [1, 1440]]) {
    let reads = 0;
    const { advance } = clock('1', gmailChanges(async () => {
      reads++;
      return { historyId: '1' };
    }, async () => { throw new Error('no metadata expected'); }), 2000, minutes * 60_000);
    for (let i = 0; i < 1440; i++) await advance(60_000);
    assert.equal(reads, expected);
  }
});
