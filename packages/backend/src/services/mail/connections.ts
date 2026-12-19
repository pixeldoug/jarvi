import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { authorizationUrl, mailConfig, providers, requestTokens, type MailConfig, type ProviderId } from './providers';
import { digest, fingerprint, nonce, open, seal } from './secrets';
import { aiConfigured } from './analysis';
import { connection, rows, type Connection } from './store';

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
  // Surface a legacy link for management without loading its credentials,
  // using them for previews or treating a Google sign-in as mail consent.
  const legacy = provider === 'gmail' && (await rows(
    'SELECT id FROM users WHERE id = $1 AND gmail_connected_at IS NOT NULL AND google_refresh_token IS NOT NULL',
    [user],
  )).length > 0;
  return {
    legacy,
    configured: Boolean(config),
    aiConfigured: Boolean(config) && aiConfigured(),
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
    const [saved] = await rows(
      'INSERT INTO mail_connections (id, account_key, sealed, user_id, provider) ' +
      'SELECT $1,$2,$3,u.id,f.provider FROM mail_oauth f JOIN users u ON u.id = f.user_id ' +
      'WHERE u.id = $4 AND f.provider = $5 AND f.handoff_hash = $6 AND f.expires_at > $7 ' +
      'ON CONFLICT (user_id, provider, account_key) DO UPDATE SET id = excluded.id, sealed = excluded.sealed RETURNING id',
      [id, key, sealed, user, config.provider, hash, Date.now()],
    );
    return Boolean(saved);
  } finally {
    await rows('DELETE FROM mail_oauth WHERE handoff_hash = $1', [hash]);
  }
}

// No access token at rest. Persist a rotated refresh token before reading the
// inbox, with a compare-and-swap that also fences concurrent disconnects.
export async function refreshAccess(config: MailConfig, user: string, row: Connection) {
  const old = readGrant(config, user, row);
  const { access, refresh } = await requestTokens(config, { refresh: old.refresh }, old.bodyAccess);
  const sealed = seal(config, ['grant', user, row.id, row.account_key], { ...old, refresh });
  const [updated] = await rows(
    'UPDATE mail_connections SET sealed = $1 WHERE id = $2 AND user_id = $3 AND provider = $4 AND sealed = $5 RETURNING id',
    [sealed, row.id, user, config.provider, row.sealed],
  );
  if (!updated) throw new Error('Mail connection changed');
  return access;
}
