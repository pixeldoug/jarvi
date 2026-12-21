import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { isPostgreSQL } from '../../database';
import { authorizationUrl, mailConfig, providers, requestTokens, type MailConfig, type ProviderId } from './providers';
import { digest, fingerprint, nonce, open, seal } from './secrets';
import { aiConfigured } from './analysis';
import { pushConfig } from './gmailPush/config';
import { connection, rows, transaction, type Connection } from './store';

// Existing metadata-only grants predate the permission flag.
const grant = z.object({ bodyAccess: z.boolean().default(false), email: z.string().nullable(), refresh: z.string().min(1) });
export function readGrant(config: MailConfig, user: string, row: Connection) {
  return grant.parse(open(config, ['grant', user, row.id, row.account_key], row.sealed));
}

export async function status(user: string, provider: ProviderId) {
  const config = mailConfig(provider);
  const accounts = await rows<Connection>(
    'SELECT id, account_key, sealed FROM mail_connections WHERE user_id = $1 AND provider = $2 ORDER BY id',
    [user, provider],
  );
  // Include every pair usable by getGmailTokens, even on records missing
  // the link date. Keep dated refresh-only records removable as well.
  // This management flag never grants access to the new mail reader.
  const legacy = provider === 'gmail' && (await rows(
    "SELECT id FROM users WHERE id = $1 AND google_refresh_token IS NOT NULL AND " +
    "(gmail_connected_at IS NOT NULL OR (google_access_token <> '' AND google_refresh_token <> ''))",
    [user],
  )).length > 0;
  return {
    legacy,
    configured: Boolean(config),
    aiConfigured: Boolean(config) && aiConfigured(),
    watchAvailable: provider === 'gmail' && Boolean(pushConfig()),
    accounts: accounts.map(row => {
      try {
        if (config) {
          const { email, bodyAccess } = readGrant(config, user, row);
          return { id: row.id, email, bodyAccess, available: true };
        }
      } catch {
        // The owner can still remove a connection after key loss.
      }
      return { id: row.id, email: null, available: false };
    }),
  };
}

// Only the initiating tab holds the verifier. A forwarded consent URL, even
// followed by a valid callback, cannot link a mailbox on its own.
export async function start(config: MailConfig, user: string, target?: string) {
  // Only an explicit reauthorization of an existing connection can request
  // body access. Bind the target to the original state, never the return URL.
  if (target) {
    const row = await connection(user, config.provider, target);
    if (!row || !aiConfigured() || readGrant(config, user, row).bodyAccess) throw new Error('Invalid upgrade');
  }
  const state = target ? seal(config, ['upgrade'], { target, nonce: nonce() }) : nonce();
  const verifier = nonce();
  const challenge = digest(verifier);
  await rows('DELETE FROM mail_oauth WHERE expires_at <= $1', [Date.now()]);
  await rows(
    'INSERT INTO mail_oauth (user_id, provider, state_hash, challenge, expires_at) VALUES ($1,$2,$3,$4,$5) ' +
    'ON CONFLICT (user_id, provider) DO UPDATE SET state_hash = excluded.state_hash, challenge = excluded.challenge, ' +
    'expires_at = excluded.expires_at, handoff_hash = NULL, sealed_code = NULL',
    [user, config.provider, digest(state), challenge, Date.now() + 600_000],
  );
  return { url: authorizationUrl(config, state, challenge, Boolean(target)), verifier };
}

export async function callback(config: MailConfig, state: string, code: string | null) {
  const stateHash = digest(state);
  if (!code) {
    await rows('DELETE FROM mail_oauth WHERE provider = $1 AND state_hash = $2 AND handoff_hash IS NULL',
      [config.provider, stateHash]);
    return null;
  }
  const target = state.startsWith('v1.')
    ? z.object({ target: z.uuid() }).parse(open(config, ['upgrade'], state)).target
    : undefined;
  const handoff = nonce();
  const hash = digest(handoff);
  const [changed] = await rows(
    'UPDATE mail_oauth SET handoff_hash = $1, sealed_code = $2, expires_at = $3 ' +
    'WHERE provider = $4 AND state_hash = $5 AND expires_at > $6 AND handoff_hash IS NULL RETURNING user_id',
    [hash, seal(config, ['code', hash], { code, target }), Date.now() + 120_000, config.provider, stateHash, Date.now()],
  );
  return changed ? handoff : null;
}

export async function complete(config: MailConfig, user: string, handoff: string, verifier: string) {
  const hash = digest(handoff);
  // Claim atomically, retaining a cancellation marker during the HTTP calls.
  // No second completion can present an empty SHA-256 challenge.
  const [pending] = await rows<{ sealed_code: string }>(
    "UPDATE mail_oauth SET challenge = '' WHERE user_id = $1 AND provider = $2 AND handoff_hash = $3 " +
    'AND challenge = $4 AND expires_at > $5 RETURNING sealed_code',
    [user, config.provider, hash, digest(verifier), Date.now()],
  );
  if (!pending) return false;
  try {
    const { code, target } = z.object({ code: z.string(), target: z.uuid().optional() }).parse(
      open(config, ['code', hash], pending.sealed_code),
    );
    const original = target && await connection(user, config.provider, target);
    if (target && (!original || !aiConfigured())) return false;
    const bodyAccess = Boolean(target);
    const { access, refresh } = await requestTokens(config, { code, verifier }, bodyAccess);
    const { subject, email } = await providers[config.provider].account(access);
    const key = fingerprint(config, 'account', user, subject);
    if (original && original.account_key !== key) return false;
    const id = randomUUID();
    const sealed = seal(config, ['grant', user, id, key], { email, refresh, bodyAccess });
    // Re-consenting to the same identity rotates its row id. Stale disconnects,
    // read results and refreshes cannot affect the replacement or another account.
    // Serialize this last write with disconnect's DELETE of the same marker.
    // Under READ COMMITTED a plain SELECT can otherwise outlive that DELETE
    // and insert a fresh connection after the old one has been removed.
    // SQLite serializes writers. Neither engine holds a lock during OAuth I/O.
    const lock = isPostgreSQL() ? 'FOR UPDATE OF f ' : '';
    const [saved] = await rows(
      'INSERT INTO mail_connections (id, account_key, sealed, user_id, provider) ' +
      'SELECT $1,$2,$3,u.id,f.provider FROM mail_oauth f JOIN users u ON u.id = f.user_id ' +
      'WHERE u.id = $4 AND f.provider = $5 AND f.handoff_hash = $6 AND f.expires_at > $7 ' + lock +
      'ON CONFLICT (user_id, provider, account_key) DO UPDATE SET id = excluded.id, sealed = excluded.sealed RETURNING id',
      [id, key, sealed, user, config.provider, hash, Date.now()],
    );
    return Boolean(saved);
  } finally {
    await rows('DELETE FROM mail_oauth WHERE handoff_hash = $1', [hash]);
  }
}

// A provider request times out after 10 s. A crashed refresher must not
// block future reads indefinitely. Never hold an SQL transaction over HTTP.
const refreshLeaseMs = 30_000;

async function acquireRefresh(user: string, provider: ProviderId, id: string) {
  const owner = randomUUID();
  const deadline = Date.now() + refreshLeaseMs + 1000;
  let wait = 25;
  while (Date.now() < deadline) {
    const now = Date.now();
    const [lock] = await rows(
      'INSERT INTO mail_refresh_locks (connection_id,owner,expires_at) ' +
      'SELECT id,$1,$2 FROM mail_connections WHERE id=$3 AND user_id=$4 AND provider=$5 ' +
      'ON CONFLICT(connection_id) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at ' +
      'WHERE mail_refresh_locks.expires_at<=$6 RETURNING owner',
      [owner, now + refreshLeaseMs, id, user, provider, now],
    );
    if (lock) return owner;
    if (!await connection(user, provider, id)) throw new Error('Mail connection changed');
    await delay(wait);
    wait = Math.min(wait * 2, 500);
  }
  throw new Error('Mail refresh busy');
}

export async function refreshAccess(
  config: MailConfig, user: string, grant: Connection, beforeRequest?: () => Promise<void>,
) {
  const { id } = grant;
  const owner = await acquireRefresh(user, config.provider, id);
  try {
    // Another reader may have rotated the refresh token while we waited.
    const row = await connection(user, config.provider, id);
    if (!row) throw new Error('Mail connection changed');
    const old = readGrant(config, user, row);
    const now = Date.now();
    const live = await rows(
      'UPDATE mail_refresh_locks SET expires_at=$1 WHERE connection_id=$2 AND owner=$3 AND expires_at>$4 RETURNING owner',
      [now + refreshLeaseMs, id, owner, now],
    );
    if (!live.length) throw new Error('Mail connection changed');
    // A waiting monitor must still own its watch before it spends any quota.
    // No other database wait between quota admission and provider I/O.
    await beforeRequest?.();
    if (Date.now() + 10_000 >= now + refreshLeaseMs) throw new Error('Mail refresh busy');
    const { access, refresh } = await requestTokens(config, { refresh: old.refresh }, old.bodyAccess);
    const sealed = seal(config, ['grant', user, id, row.account_key], { ...old, refresh });
    // Take both locks before checking ownership and the clock. An EXISTS in
    // the UPDATE can read an old snapshot while waiting on the connection row.
    const updated = await transaction(async query => {
      const [current] = await query<{ sealed: string }>(
        'SELECT sealed FROM mail_connections WHERE id=$1 AND user_id=$2 AND provider=$3' +
        (isPostgreSQL() ? ' FOR UPDATE' : ''), [id, user, config.provider]);
      if (!current || current.sealed !== row.sealed) return false;
      const [held] = await query<{ owner: string; expires_at: number | string }>(
        'SELECT owner,expires_at FROM mail_refresh_locks WHERE connection_id=$1' +
        (isPostgreSQL() ? ' FOR UPDATE' : ''), [id]);
      if (!held || held.owner !== owner || Number(held.expires_at) <= Date.now()) return false;
      const [saved] = await query('UPDATE mail_connections SET sealed=$1 WHERE id=$2 AND sealed=$3 RETURNING id',
        [sealed, id, row.sealed]);
      return Boolean(saved);
    });
    if (!updated) throw new Error('Mail connection changed');
    return access;
  } finally {
    // A stale worker must not free a new owner's lease.
    await rows('DELETE FROM mail_refresh_locks WHERE connection_id=$1 AND owner=$2', [id, owner]);
  }
}
