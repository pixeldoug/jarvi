import { getDatabase, getPool, isPostgreSQL } from '../../database';
import type { ProviderId } from './providers';

// Statements use each positional parameter once, in order, on both drivers.
export async function rows<T>(sql: string, args: unknown[]): Promise<T[]> {
  if (isPostgreSQL()) return (await getPool().query(sql, args)).rows;
  return getDatabase().all<T[]>(sql.replace(/\$\d+/g, '?'), args);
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

export async function disconnect(user: string, provider: ProviderId, id: string) {
  const [deleted] = await rows(
    'DELETE FROM mail_connections WHERE user_id = $1 AND provider = $2 AND id = $3 RETURNING id',
    [user, provider, id],
  );
  return Boolean(deleted);
}
