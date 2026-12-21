// One instance per explicitly opted-in grant. No timer, network transport,
// credentials or process bootstrap here. A notification is only a wake-up:
// the trusted incremental reader owns the cursor and supplies inbox subjects.
export interface Arrival { id: string; subject: string }
export interface Batch { cursor: string; messages: Arrival[] }
export type Reader = (cursor: string, charge: () => void) => Promise<Batch>;
export type Pause = 'revoked' | 'gap' | 'capacity';
export class ReadFailure extends Error {
  constructor(readonly kind: 'transient' | Pause, readonly retryMs = 0) {
    super('Inbox read failed');
  }
}

const hour = 3_600_000;
const day = 24 * hour;

// Counts logical provider reads including failed attempts, not dollars or
// provider-specific quota units. Reuse across opt-outs in the same lab.
export class ReadBudget {
  private spent: number[] = [];
  constructor(private readonly limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Invalid read budget');
  }
  take(now: number) {
    this.spent = this.spent.filter(time => time > now - day);
    if (this.spent.length >= this.limit) throw new ReadFailure('transient', this.spent[0] + day - now);
    this.spent.push(now);
  }
}

export class ArrivalMonitor {
  private running = false;
  private stopped = false;
  private failures = 0;
  private wakeAt = Infinity;
  private nextCheck: number;
  private blockedUntil = 0;
  private accepted = new Map<string, Arrival>();
  private reason?: Pause;

  constructor(
    private cursor: string,
    private readonly read: Reader,
    private readonly budget: ReadBudget,
    private readonly now: () => number,
    private readonly interval = hour,
  ) {
    if (!cursor || !Number.isSafeInteger(interval) || interval < 60_000) throw new Error('Missing baseline or invalid interval');
    this.nextCheck = now() + interval;
  }

  get due() {
    return this.stopped || this.reason || this.running ? Infinity :
      Math.max(this.blockedUntil, Math.min(this.wakeAt, this.nextCheck));
  }

  get paused() { return this.reason; }
  get messages() { return Array.from(this.accepted.values(), item => ({ ...item })); }

  notify() {
    // Coalesce bursts and preserve signals received during a read.
    if (!this.stopped && !this.reason) this.wakeAt = Math.min(this.wakeAt, this.now() + 1_000);
  }

  stop() {
    this.stopped = true;
    this.accepted.clear();
    this.cursor = '';
  }

  async run() {
    if (this.stopped || this.running || this.reason || this.now() < this.due) return;
    this.running = true;
    this.wakeAt = Infinity;
    const charge = () => {
      if (this.stopped) throw new ReadFailure('revoked');
      this.budget.take(this.now());
    };
    try {
      // A reader charges before every page/metadata lookup. Stage the
      // complete round so a broken page cannot advance the checkpoint.
      const batch = await this.read(this.cursor, charge);
      if (this.stopped) return;
      if (!batch.cursor) throw new ReadFailure('gap');
      const next = new Map(this.accepted);
      for (const item of batch.messages) {
        if (!next.has(item.id)) next.set(item.id, { id: item.id, subject: item.subject });
        if (next.size > 100) throw new ReadFailure('capacity');
      }
      this.accepted = next;
      this.cursor = batch.cursor;
      this.nextCheck = this.now() + this.interval;
      this.blockedUntil = this.now() + 5_000;
      this.failures = 0;
    } catch (err) {
      if (this.stopped) return;
      if (err instanceof ReadFailure && err.kind !== 'transient') {
        this.reason = err.kind;
        if (err.kind === 'revoked') this.stop();
        return;
      }
      const retry = err instanceof ReadFailure ? err.retryMs : 0;
      const backoff = Math.min(hour, 30_000 * 2 ** Math.min(this.failures++, 7));
      this.blockedUntil = this.now() + Math.max(backoff, retry);
      this.wakeAt = this.blockedUntil;
    } finally {
      this.running = false;
    }
  }
}

// Protocol adapters accept an injected read-only source. Pagination and
// checkpoints are opaque to the monitor. No fetch implementation is installed.
type HistoryPage = {
  historyId: string;
  nextPageToken?: string;
  history?: { messagesAdded?: { message: { id: string; labelIds?: string[] | null } }[] }[];
};

export function gmailChanges(
  history: (start: string, page?: string) => Promise<HistoryPage>,
  metadata: (id: string) => Promise<{ subject: string; inbox: boolean } | null>,
): Reader {
  return async (cursor, charge) => {
    const ids = new Set<string>();
    let token: string | undefined;
    let last: string;
    let pages = 0;
    do {
      if (++pages > 20) throw new ReadFailure('capacity');
      charge();
      const page = await history(cursor, token);
      last = page.historyId;
      if (!/^\d+$/.test(last) || BigInt(last) < BigInt(cursor)) throw new ReadFailure('gap');
      for (const entry of page.history ?? []) {
        for (const { message } of entry.messagesAdded ?? []) {
          if (message.labelIds && !message.labelIds.includes('INBOX')) continue;
          if (!/^[A-Za-z0-9_-]{1,1024}$/.test(message.id)) throw new ReadFailure('gap');
          ids.add(message.id);
          if (ids.size > 100) throw new ReadFailure('capacity');
        }
      }
      token = page.nextPageToken;
    } while (token);
    const messages: Arrival[] = [];
    for (const id of ids) {
      charge();
      const detail = await metadata(id);
      if (detail?.inbox) messages.push({ id, subject: detail.subject });
    }
    return { messages, cursor: last };
  };
}

type DeltaPage = {
  value: { id: string; subject?: string | null; '@removed'?: unknown }[];
  '@odata.nextLink'?: string;
  '@odata.deltaLink'?: string;
};
export const inboxDelta = 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta';

// Readers must use changeType=created, $select=id,subject and ImmutableId.
// Only the exact Inbox route used by this lab is accepted, never redirects.
export function outlookChanges(delta: (path: string) => Promise<DeltaPage>): Reader {
  return async (cursor, charge) => {
    const messages = new Map<string, Arrival>();
    const valid = (link: string) => link.length <= 8192 && link.startsWith(inboxDelta + '?') &&
      !/[\s#]/.test(link) && link.length > inboxDelta.length + 1;
    for (let page = 0; page < 20; page++) {
      if (!valid(cursor)) throw new ReadFailure('gap');
      charge();
      const result = await delta(cursor);
      for (const item of result.value) {
        if (item['@removed']) messages.delete(item.id);
        else if (item.subject) messages.set(item.id, { id: item.id, subject: item.subject });
        if (messages.size > 100) throw new ReadFailure('capacity');
      }
      const next = result['@odata.nextLink'];
      const last = result['@odata.deltaLink'];
      if (last && !next && valid(last)) return { cursor: last, messages: [...messages.values()] };
      if (!next || last) throw new ReadFailure('gap');
      cursor = next;
    }
    throw new ReadFailure('capacity');
  };
}
