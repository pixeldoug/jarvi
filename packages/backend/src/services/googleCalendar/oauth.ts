/**
 * Google Calendar OAuth: configuration, the consent URL, and the three secrets
 * the flow handles.
 *
 * - `state`: HMAC-signed, so the callback can't be pointed at another user.
 * - `handoff`: the tokens from the callback, AES-256-GCM sealed, so the web
 *   app finishes the link with the user's JWT (same shape as the Gmail flow in
 *   controllers/gmailController.ts; the purposes differ, so a Gmail state or
 *   handoff is useless here and vice versa).
 * - stored tokens: encrypted at rest. The scope lets Jarvi write to the
 *   user's calendar, so a database leak alone must not be enough to use them.
 *
 * Env: GOOGLE_CLIENT_ID_OAUTH + GOOGLE_CLIENT_SECRET (the OAuth client Gmail
 * already uses) and GOOGLE_CALENDAR_REDIRECT_URI. Optional
 * GOOGLE_CALENDAR_TOKEN_KEY encrypts the stored tokens; JWT_SECRET otherwise.
 */
import crypto from 'crypto';
import { google } from 'googleapis';
import { OAuth2Client } from 'google-auth-library';

/**
 * `calendar.events`: read and write events (both flows need it).
 * `openid email`: which Google account was connected, shown in the Apps page.
 */
export const GOOGLE_CALENDAR_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/calendar.events',
];

export const CALENDAR_EVENTS_SCOPE = 'https://www.googleapis.com/auth/calendar.events';

/** No call to Google waits longer than this. */
export const GOOGLE_REQUEST_TIMEOUT_MS = 20_000;

interface GoogleCalendarConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

const readConfig = (): GoogleCalendarConfig | null => {
  const clientId = process.env.GOOGLE_CLIENT_ID_OAUTH?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const redirectUri = process.env.GOOGLE_CALENDAR_REDIRECT_URI?.trim();
  if (!clientId || !clientSecret || !redirectUri) return null;
  return { clientId, clientSecret, redirectUri };
};

/** False until the OAuth client and redirect URI are set: the app stays "Em breve". */
export const isGoogleCalendarConfigured = (): boolean => readConfig() !== null && Boolean(process.env.JWT_SECRET);

export const createCalendarOAuthClient = (): OAuth2Client => {
  const config = readConfig();
  if (!config) {
    throw new Error(
      'Missing Google Calendar OAuth env vars: GOOGLE_CLIENT_ID_OAUTH, GOOGLE_CLIENT_SECRET, GOOGLE_CALENDAR_REDIRECT_URI',
    );
  }
  return new google.auth.OAuth2({
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    redirectUri: config.redirectUri,
    // Token exchange, refresh and revoke: a hung call must not hold a sync.
    transporterOptions: { timeout: GOOGLE_REQUEST_TIMEOUT_MS },
  });
};

export const buildCalendarAuthUrl = (state: string): string =>
  createCalendarOAuthClient().generateAuthUrl({
    access_type: 'offline',
    // Always ask: Google only returns a refresh token on a fresh consent.
    prompt: 'select_account consent',
    scope: GOOGLE_CALENDAR_SCOPES,
    state,
  });

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

const baseSecret = (): string => {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET environment variable is required');
  return secret;
};

const deriveKey = (purpose: string, secret: string): Buffer =>
  crypto.createHash('sha256').update(`${purpose}:${secret}`).digest();

/** `context` is authenticated with the text: a value sealed for one context doesn't open in another. */
const seal = (key: Buffer, plaintext: string, context = ''): string => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(context, 'utf8'));
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
};

const open = (key: Buffer, sealed: string, context = ''): string | null => {
  try {
    const raw = Buffer.from(sealed, 'base64url');
    if (raw.length < 29) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(context, 'utf8'));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
};

// ---------------------------------------------------------------------------
// OAuth state
// ---------------------------------------------------------------------------

const STATE_TTL_MS = 10 * 60 * 1000;

// An old, untargeted reconnect is indistinguishable from an explicit addition.
// Keep in-flight consent on its own version, without invalidating stored grants.
const signState = (payload: string): string =>
  crypto.createHmac('sha256', baseSecret()).update(`google-calendar-oauth:v2:${payload}`).digest('base64url');

interface ReconnectTarget { id: string; connectedAt: string }
interface CalendarState { uid: string; target?: ReconnectTarget }

export const createCalendarState = (userId: string, target?: ReconnectTarget): string => {
  const payload = Buffer.from(
    JSON.stringify({
      uid: userId, target,
      n: crypto.randomBytes(16).toString('base64url'),
      exp: Date.now() + STATE_TTL_MS,
    }),
  ).toString('base64url');
  return `${payload}.${signState(payload)}`;
};

/** The user id the state was issued to, or null if forged or expired. */
export const readCalendarState = (state: unknown): CalendarState | null => {
  if (typeof state !== 'string') return null;
  const [payload, signature, extra] = state.split('.');
  if (!payload || !signature || extra !== undefined) return null;

  const expected = Buffer.from(signState(payload));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return null;

  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8')) as {
      uid?: unknown;
      target?: ReconnectTarget;
      exp?: unknown;
    };
    if (typeof decoded.uid !== 'string' || typeof decoded.exp !== 'number') return null;
    if (decoded.exp < Date.now()) return null;
    return { uid: decoded.uid, target: decoded.target };
  } catch {
    return null;
  }
};

// ---------------------------------------------------------------------------
// Handoff (callback -> web app -> POST /complete)
// ---------------------------------------------------------------------------

export const verifyCalendarState = (state: unknown) => readCalendarState(state)?.uid ?? null;

export const CALENDAR_HANDOFF_TTL_MS = 5 * 60 * 1000;

export interface CalendarHandoff extends CalendarState {
  /** Set only after the first authenticated attempt encounters legacy history. */
  recoveryVersion?: string;
  sub?: string;
  at: string;
  rt: string;
  /** Google account e-mail, when the id token carried it. */
  em: string | null;
  exp: number;
}

const handoffKey = (): Buffer => deriveKey('google-calendar-handoff', baseSecret());

export const sealCalendarHandoff = (handoff: CalendarHandoff): string =>
  seal(handoffKey(), JSON.stringify(handoff));

export const openCalendarHandoff = (sealed: unknown): CalendarHandoff | null => {
  if (typeof sealed !== 'string' || sealed.length > 8192) return null;
  const json = open(handoffKey(), sealed);
  if (!json) return null;
  try {
    const handoff = JSON.parse(json) as Partial<CalendarHandoff>;
    if (
      typeof handoff.uid !== 'string' ||
      typeof handoff.at !== 'string' ||
      typeof handoff.rt !== 'string' ||
      typeof handoff.exp !== 'number' ||
      handoff.exp < Date.now()
    ) {
      return null;
    }
    return {
      uid: handoff.uid,
      ...(handoff.sub ? { sub: handoff.sub } : {}),
      ...(handoff.target ? { target: handoff.target } : {}),
      ...(handoff.recoveryVersion ? { recoveryVersion: handoff.recoveryVersion } : {}),
      at: handoff.at,
      rt: handoff.rt,
      em: typeof handoff.em === 'string' ? handoff.em : null,
      exp: handoff.exp,
    };
  } catch {
    return null;
  }
};

// ---------------------------------------------------------------------------
// Tokens at rest
// ---------------------------------------------------------------------------

const TOKEN_PREFIX = 'v1.';

const tokenKey = (): Buffer =>
  deriveKey('google-calendar-tokens', process.env.GOOGLE_CALENDAR_TOKEN_KEY?.trim() || baseSecret());

/** Sealed for one user's row: copied into another user's row, it doesn't open. */
export const encryptCalendarToken = (token: string, userId: string): string =>
  `${TOKEN_PREFIX}${seal(tokenKey(), token, userId)}`;

/** Null when the value isn't ours, isn't this user's, or the key changed: the user has to connect again. */
export const decryptCalendarToken = (stored: unknown, userId: string): string | null => {
  if (typeof stored !== 'string' || !stored.startsWith(TOKEN_PREFIX)) return null;
  return open(tokenKey(), stored.slice(TOKEN_PREFIX.length), userId);
};

// ---------------------------------------------------------------------------
// Token response helpers
// ---------------------------------------------------------------------------

/** Google lets the user untick a permission on the consent screen. */
export const grantsCalendarEvents = (scope: unknown): boolean =>
  typeof scope === 'string' && scope.split(/\s+/).includes(CALENDAR_EVENTS_SCOPE);
