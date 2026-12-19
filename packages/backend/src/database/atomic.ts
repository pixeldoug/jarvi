import { open } from 'sqlite';
import { getDatabase, getPool, isPostgreSQL } from './index';

// SQL must reference each positional parameter once, in order.
export const sqlite = (sql: string) => sql.replace(/\$\d+/g, '?');

export type Write = (sql: string, params: unknown[]) => Promise<number>;
export type Rows = <Row>(sql: string, params: unknown[]) => Promise<Row[]>;

// A dedicated connection keeps unrelated SQLite writes out of this transaction.
// SQLite's shared in-memory database reports SQLITE_LOCKED instead of waiting
// when two writers use BEGIN IMMEDIATE, so serialize these short transactions.
let sqliteQueue = Promise.resolve();

export async function atomic<T>(work: (write: Write, rows: Rows) => Promise<T>): Promise<T> {
  if (isPostgreSQL()) {
    const db = await getPool().connect();
    try {
      await db.query('BEGIN');
      const result = await work(
        async (sql, args) => (await db.query(sql, args)).rowCount ?? 0,
        async <Row>(sql: string, args: unknown[]) => (await db.query(sql, args)).rows as Row[],
      );
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      db.release();
    }
  }
  const pending = sqliteQueue.then(async () => {
    const db = await open(getDatabase().config);
    try {
      await db.exec('BEGIN IMMEDIATE');
      const result = await work(
        async (sql, args) => (await db.run(sqlite(sql), args)).changes ?? 0,
        <Row>(sql: string, args: unknown[]) => db.all<Row[]>(sqlite(sql), args),
      );
      await db.exec('COMMIT');
      return result;
    } catch (error) {
      await db.exec('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      await db.close();
    }
  });
  sqliteQueue = pending.then(() => undefined, () => undefined);
  return pending;
}
