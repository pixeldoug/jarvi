import crypto from 'crypto';
import jwt from 'jsonwebtoken';

/**
 * Sign in with Apple: checks the identity token the app gets from Apple.
 *
 * The token is a JWT signed by Apple (RS256). It is valid when its key is one
 * of Apple's published keys, its issuer is Apple and its audience is one of
 * our app ids (the iOS bundle id). Apple's `sub` is the account's stable id;
 * `email` can be a private relay address (…@privaterelay.appleid.com).
 */

export const APPLE_ISSUER = 'https://appleid.apple.com';
const APPLE_KEYS_URL = 'https://appleid.apple.com/auth/keys';
const KEYS_TTL_MS = 60 * 60 * 1000;

/** App ids accepted as the token's audience. `APPLE_CLIENT_IDS` may list several, comma separated. */
export const appleClientIds = (): string[] =>
  (process.env.APPLE_CLIENT_IDS || 'com.jarvi.app')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);

export type AppleJwk = crypto.JsonWebKey & { kid: string };

export interface AppleIdentity {
  /** Apple's stable id for this person in our team. */
  sub: string;
  email: string | null;
  emailVerified: boolean;
}

export class AppleTokenError extends Error {}

let cachedKeys: { keys: AppleJwk[]; fetchedAt: number } | null = null;
let inFlight: Promise<AppleJwk[]> | null = null;

/** After a fetch, an unknown key id waits this long before fetching again: bad tokens can't force a request each. */
const REFRESH_COOLDOWN_MS = 60 * 1000;

const fetchAppleKeys = async (): Promise<AppleJwk[]> => {
  const response = await fetch(APPLE_KEYS_URL);
  if (!response.ok) throw new Error(`Apple keys request failed: ${response.status}`);
  const body = (await response.json()) as { keys?: AppleJwk[] };
  return body.keys ?? [];
};

/** One fetch at a time; callers that arrive meanwhile share it. */
const refreshKeys = async (loadKeys: () => Promise<AppleJwk[]>): Promise<AppleJwk[]> => {
  inFlight ??= loadKeys()
    .then((keys) => {
      cachedKeys = { keys, fetchedAt: Date.now() };
      return keys;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
};

/**
 * Apple's keys, cached for an hour. A key id we don't have fetches again
 * (Apple rotated its keys), but at most once per cooldown.
 */
const appleKeyFor = async (kid: string, loadKeys: () => Promise<AppleJwk[]>): Promise<AppleJwk | null> => {
  const age = cachedKeys ? Date.now() - cachedKeys.fetchedAt : Infinity;
  if (age < KEYS_TTL_MS) {
    const cached = cachedKeys!.keys.find((k) => k.kid === kid);
    if (cached) return cached;
    if (age < REFRESH_COOLDOWN_MS) return null;
  }
  const keys = await refreshKeys(loadKeys);
  return keys.find((k) => k.kid === kid) ?? null;
};

/** Apple sends booleans as `true` or `"true"`. */
const appleBoolean = (value: unknown): boolean => value === true || value === 'true';

export const verifyAppleIdentityToken = async (
  identityToken: string,
  options: { audiences?: string[]; loadKeys?: () => Promise<AppleJwk[]> } = {},
): Promise<AppleIdentity> => {
  const decoded = jwt.decode(identityToken, { complete: true });
  const kid = decoded && typeof decoded === 'object' ? decoded.header.kid : undefined;
  if (!kid) throw new AppleTokenError('Token has no key id');

  const jwk = await appleKeyFor(kid, options.loadKeys ?? fetchAppleKeys);
  if (!jwk) throw new AppleTokenError('Unknown Apple key');

  const audiences = options.audiences ?? appleClientIds();
  let payload: jwt.JwtPayload;
  try {
    payload = jwt.verify(identityToken, crypto.createPublicKey({ key: jwk, format: 'jwk' }), {
      algorithms: ['RS256'],
      issuer: APPLE_ISSUER,
      audience: audiences as [string, ...string[]],
    }) as jwt.JwtPayload;
  } catch (error) {
    throw new AppleTokenError(error instanceof Error ? error.message : 'Invalid token');
  }

  if (typeof payload.sub !== 'string' || !payload.sub) throw new AppleTokenError('Token has no subject');
  const email = typeof payload.email === 'string' && payload.email ? payload.email.trim().toLowerCase() : null;
  return { sub: payload.sub, email, emailVerified: appleBoolean(payload.email_verified) };
};

/** Tests only: forget the cached keys. */
export const resetAppleKeysCache = (): void => {
  cachedKeys = null;
  inFlight = null;
};
