import { open as openSqlite } from 'sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { getDatabase, getPool, isPostgreSQL } from '../../database';
import type { ProviderId } from './providers';

// Statements use each positional parameter once, in order, on both drivers.
export async function rows<T>(sql: string, args: unknown[]): Promise<T[]> {
  if (isPostgreSQL()) return (await getPool().query(sql, args)).rows;
  // Never borrow the app's shared handle: another request may have an open
  // transaction there and could roll this statement back after it succeeded.
  return retrySqlite(async () => {
    const db = await openSqlite(getDatabase().config);
    try {
      return await db.all<T[]>(sql.replace(/\$\d+/g, '?'), args);
    } finally {
      await db.close();
    }
  });
}

async function retrySqlite<T>(work: () => Promise<T>): Promise<T> {
  const until = Date.now() + 2_000;
  while (true) {
    try {
      return await work();
    } catch (error) {
      // SQLite shared-cache :memory: returns LOCKED immediately rather than
      // honoring busy_timeout. Retry only after releasing our private handle.
      if (!['SQLITE_LOCKED', 'SQLITE_BUSY'].includes((error as { code?: string }).code ?? '') ||
          Date.now() >= until) throw error;
      await delay(10);
    }
  }
}

export type MailQuery = <T>(sql: string, args: unknown[]) => Promise<T[]>;

export async function transaction<T>(work: (query: MailQuery) => Promise<T>): Promise<T> {
  if (isPostgreSQL()) {
    const client = await getPool().connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      const result = await work(async (sql, args) => (await client.query(sql, args)).rows);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => { discard = true; });
      throw error;
    } finally {
      client.release(discard);
    }
  }

  return retrySqlite(async () => {
    const db = await openSqlite(getDatabase().config);
    try {
      await db.exec('BEGIN IMMEDIATE');
      const result = await work((sql, args) => db.all(sql.replace(/\$\d+/g, '?'), args));
      await db.exec('COMMIT');
      return result;
    } catch (error) {
      await db.exec('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      await db.close();
    }
  });
}

export interface Connection {
  id: string;
  account_key: string;
  sealed: string;
}

export async function connection(user: string, provider: ProviderId, id: string) {
  const [row] = await rows<Connection>(
    'SELECT id, account_key, sealed FROM mail_connections WHERE user_id = $1 AND provider = $2 AND id = $3',
    [user, provider, id],
  );
  return row;
}

// A local disconnect can also cancel HTTP work already in flight. The
// database remains authoritative for revocations on other replicas.
const previews = new Map<string, Set<AbortController>>();

export async function withPreview<T>(id: string, work: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
  const controller = new AbortController();
  const group = previews.get(id) ?? new Set<AbortController>();
  group.add(controller);
  previews.set(id, group);
  try {
    const result = await work(controller.signal);
    return controller.signal.aborted ? null : result;
  } catch (error) {
    if (controller.signal.aborted) return null;
    // Promise.all rejects on the first failed detail. Cancel its siblings
    // before unregistering the controller, preserving the original error.
    controller.abort();
    throw error;
  } finally {
    group.delete(controller);
    if (!group.size) previews.delete(id);
  }
}

export async function disconnect(user: string, provider: ProviderId, id: string) {
  // Cancel an unfinished authorization for this user/provider first. Its
  // actual mailbox identity may still be unknown until token exchange ends.
  await rows(
    'DELETE FROM mail_oauth WHERE user_id = $1 AND provider = $2 AND EXISTS (' +
    'SELECT 1 FROM mail_connections WHERE user_id = $3 AND provider = $4 AND id = $5)',
    [user, provider, user, provider, id],
  );
  const [deleted] = await rows(
    'DELETE FROM mail_connections WHERE user_id = $1 AND provider = $2 AND id = $3 RETURNING id',
    [user, provider, id],
  );
  if (deleted) for (const controller of previews.get(id) ?? []) controller.abort();
  return Boolean(deleted);
}
