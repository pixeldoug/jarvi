import { open, type Database } from 'sqlite';
import { getDatabase } from './index';

// Calendar sync and recurrence both write tasks. Queue local writers to avoid
// competing for SQLite's write lock while a transaction needs a worker thread.
let sqliteQueue: Promise<void> = Promise.resolve();
export function serializeSqliteWrite<T>(work: () => Promise<T>): Promise<T> {
  const pending = sqliteQueue.then(work);
  sqliteQueue = pending.then(() => undefined, () => undefined);
  return pending;
}

export function withSqliteTransaction<T>(work: (sqlite: Database) => Promise<T>): Promise<T> {
  // SQLite only has one writer. Use a dedicated handle so other requests
  // cannot accidentally commit/roll back with this transaction.
  return serializeSqliteWrite(async () => {
    const sqlite = await open(getDatabase().config);
    try {
      await sqlite.exec('BEGIN IMMEDIATE');
      const result = await work(sqlite);
      await sqlite.exec('COMMIT');
      return result;
    } catch (error) {
      await sqlite.exec('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      await sqlite.close();
    }
  });
}
