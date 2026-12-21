// Only imported by the socket-blocked --arrivals lab. The feed provides
// fixtures, never addresses, webhooks, user input, tokens or live clients.
'use strict';
const assert = require('node:assert/strict');
const { z } = require('zod');
const { ArrivalMonitor, ReadBudget, gmailChanges, outlookChanges, inboxDelta } = require('../src/services/mail/arrivals');
const { connection } = require('../src/services/mail/store');
const { digest, open } = require('../src/services/mail/secrets');
const { mailConfig } = require('../src/services/mail/providers');
const { suggestionsFromSubjects } = require('../src/services/mail/tasks');
const messages = require('./mail-fixtures.cjs');

const choice = z.union([
  z.strictObject({ enabled: z.literal(true), consent: z.literal(true) }),
  z.strictObject({ enabled: z.literal(false) }),
]);
const now = () => performance.now() * 600;
const link = n => inboxDelta + '?$deltatoken=fixture-' + n;

// Fixture 2 predates opt-in. Only 0 and 1 arrive in this run. Replaying
// the exercise uses the same message IDs so saved tasks remain deduplicated.
function fixture(provider, budget) {
  let count = 0;
  const items = messages[provider];
  const ids = start => Array.from({ length: count - start }, (_, i) => String(start + i));
  const google = provider === 'gmail';
  const reader = google ? gmailChanges(async start => ({
    historyId: String(count + 100),
    history: [{ messagesAdded: ids(Number(start) - 100).map(id => ({ message: { id, labelIds: ['INBOX'] } })) }],
  }), async id => ({ subject: items[id][0], inbox: true })) :
    outlookChanges(async cursor => ({
      value: ids([0, 1, 2].find(i => link(i) === cursor)).map(id => ({ id, subject: items[id][0] })),
      '@odata.deltaLink': link(count),
    }));
  const monitor = new ArrivalMonitor(google ? '100' : link(0), reader, budget, now);
  return { monitor, arrive: () => ++count };
}

module.exports = function arrivals(serial) {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.DATABASE_URL, 'sqlite::memory:');
  const feeds = new Map();
  const rejectedByConnection = new Map();
  const budgets = new Map();
  const listeners = new Map();
  const pendingListeners = new Map();
  const send = (res, payload) => res.write('data: ' + JSON.stringify(payload) + '\n\n');
  const notifyPending = user => {
    for (const res of pendingListeners.get(user) ?? []) send(res, { changed: true });
  };
  const publish = (id, payload) => {
    for (const res of listeners.get(id) ?? []) send(res, payload);
    const user = feeds.get(id)?.user ?? listeners.get(id)?.user;
    if (user) notifyPending(user);
  };

  function stop(id, close = false) {
    const feed = feeds.get(id);
    if (feed) {
      feed.monitor.stop();
      for (const timer of feed.timers) clearTimeout(timer);
      feeds.delete(id);
    }
    publish(id, { phase: close ? 'closed' : 'off', suggestions: [] });
    if (feed) notifyPending(feed.user);
    if (close) rejectedByConnection.delete(id);
    if (close) {
      for (const res of listeners.get(id) ?? []) res.end();
      listeners.delete(id);
    }
  }

  function invalidate(user, provider) {
    // Include streams opened before opt-in. A replacement grant always
    // starts with no automatic consent, even for the same email address.
    for (const [id, group] of listeners) {
      if (group.user === user && (!provider || group.provider === provider)) stop(id, true);
    }
    for (const [id, feed] of feeds) {
      if (feed.user === user && (!provider || feed.provider === provider)) stop(id, true);
    }
  }

  // Invalidate all tickets on stop, including analysis results already
  // shown in another tab. Retain only bounded fingerprints in the lab.
  function remember(id, suggestions) {
    const tickets = feeds.get(id)?.tickets;
    if (!tickets) return;
    for (const item of suggestions) {
      tickets.add(digest(item.ticket));
      if (item.analysisTicket) tickets.add(digest(item.analysisTicket));
    }
    while (tickets.size > 256) tickets.delete(tickets.values().next().value);
  }

  async function snapshot(user, provider, row, messages) {
    const feed = feeds.get(row.id);
    if (!feed) return { phase: 'off', suggestions: [] };
    const suggestions = await suggestionsFromSubjects(mailConfig(provider), user, row, messages ?? feed.monitor.messages);
    remember(row.id, suggestions);
    return { phase: feed.phase, suggestions };
  }

  function prune(feed) {
    for (const [id, draft] of feed.drafts) {
      if (draft.expires <= Date.now()) feed.drafts.delete(id);
    }
    for (const parent of feed.hidden) {
      if (![...feed.drafts.values()].some(draft => draft.parent === parent)) feed.hidden.delete(parent);
    }
  }

  async function pending(user) {
    const result = [];
    for (const feed of feeds.values()) {
      if (feed.user !== user) continue;
      prune(feed);
      const row = await connection(user, feed.provider, feed.id);
      if (!row) continue;
      const { suggestions } = await snapshot(user, feed.provider, row);
      const config = mailConfig(feed.provider);
      for (const suggestion of suggestions) {
        const { task } = open(config, ['preview', user, feed.id], suggestion.ticket);
        if (!feed.hidden.has(task) && !feed.rejected.has(task)) {
          result.push({ id: task, feed, ...suggestion, canAnalyze: Boolean(suggestion.analysisTicket) });
        }
      }
      for (const draft of feed.drafts.values()) {
        if (!feed.rejected.has(draft.id)) result.push({ ...draft, feed, canAnalyze: false });
      }
    }
    return result;
  }

  const publicPending = async user => (await pending(user)).map(item => ({
    id: item.id, user_id: user, source: item.feed.provider, suggested_title: item.title,
    suggested_due_date: item.dueDate ?? null, suggested_description: null,
    suggested_priority: null, suggested_time: null, suggested_category: null,
    raw_content: null, transcription: null, original_whatsapp_content: null,
    media_attachments: null, whatsapp_message_sid: null, whatsapp_phone: null,
    status: 'awaiting_confirmation', expires_at: null,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    mail: { canAnalyze: item.canAnalyze, simulated: true },
  }));

  function analyzed(item, suggestions) {
    if (!suggestions.length) return;
    const { feed } = item;
    feed.hidden.add(item.id);
    const config = mailConfig(feed.provider);
    let expires = Infinity;
    for (const suggestion of suggestions) {
      const token = open(config, ['preview', feed.user, feed.id], suggestion.ticket);
      expires = Math.min(expires, token.expires);
      feed.drafts.set(token.task, { id: token.task, parent: item.id, expires: token.expires, ...suggestion });
    }
    schedule(feed, Math.max(1, expires - Date.now()), () => {
      prune(feed);
      notifyPending(feed.user);
    });
    notifyPending(feed.user);
  }

  function remove(item) {
    item.feed.rejected.add(item.id);
    item.feed.drafts.delete(item.id);
    notifyPending(item.feed.user);
  }

  function listenPending(user, res, headers) {
    const group = pendingListeners.get(user) ?? new Set();
    pendingListeners.set(user, group);
    group.add(res);
    res.once('close', () => {
      group.delete(res);
      if (!group.size && pendingListeners.get(user) === group) pendingListeners.delete(user);
    });
    res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
    send(res, { changed: true });
  }

  function schedule(feed, ms, fn) {
    const timer = setTimeout(() => {
      feed.timers.delete(timer);
      void serial(async () => {
        if (feeds.get(feed.id) !== feed) return;
        const row = await connection(feed.user, feed.provider, feed.id);
        if (!row) return stop(feed.id, true);
        await fn(row);
      }).catch(() => {
        if (feeds.get(feed.id) === feed) stop(feed.id, true);
      });
    }, ms);
    feed.timers.add(timer);
  }

  function wake(feed) {
    const { monitor } = feed;
    schedule(feed, Math.max(1, Math.ceil((monitor.due - now()) / 600)), async row => {
      const before = monitor.messages.length;
      await monitor.run();
      const added = monitor.messages.slice(before);
      if (monitor.paused) return stop(feed.id, true);
      if (added.length) {
        feed.phase = monitor.messages.length === 2 ? 'recovered' : 'event';
        await snapshot(feed.user, feed.provider, row, added);
        publish(feed.id, { phase: feed.phase });
      }
      // End the accelerated clock after the two scheduled arrivals. Leave
      // the results available for review while the local process is open.
      if (monitor.messages.length < 2) wake(feed);
    });
  }

  async function set(user, provider, id, input) {
    const selection = choice.safeParse(input);
    if (!selection.success) return 400;
    if (!await connection(user, provider, id)) return 404;
    if (!selection.data.enabled) stop(id);
    else if (!feeds.has(id)) {
      const key = user + ':' + provider;
      if (!budgets.has(key)) budgets.set(key, new ReadBudget(288));
      if (!rejectedByConnection.has(id)) rejectedByConnection.set(id, new Set());
      const feed = { user, provider, id, ...fixture(provider, budgets.get(key)), phase: 'waiting',
        timers: new Set(), tickets: new Set(), hidden: new Set(),
        rejected: rejectedByConnection.get(id), drafts: new Map() };
      feeds.set(id, feed);
      publish(id, { phase: 'waiting', suggestions: [] });
      schedule(feed, 1_000, () => {
        feed.arrive();
        feed.monitor.notify();
        feed.monitor.notify(); // duplicated signal
        wake(feed);
      });
      schedule(feed, 2_500, () => { feed.arrive(); }); // deliberately lost notification
    }
    return 200;
  }

  function listen(user, provider, id, res, headers) {
    return serial(async () => {
      const row = await connection(user, provider, id);
      if (!row) return false;
      const data = await snapshot(user, provider, row);
      if (res.destroyed) return true;
      const group = listeners.get(id) ?? Object.assign(new Set(), { user, provider });
      listeners.set(id, group);
      group.add(res);
      res.once('close', () => {
        group.delete(res);
        if (!group.size && listeners.get(id) === group) listeners.delete(id);
      });
      res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
      send(res, { phase: data.phase, initial: true });
      return true;
    });
  }

  return {
    set, listen, invalidate, pending: publicPending, find: async (user, id) =>
      (await pending(user)).find(item => item.id === id),
    analyzed, remove, listenPending,
    authorized: (id, ticket) => feeds.get(id)?.tickets.has(digest(ticket)) === true,
    remember,
  };
};
