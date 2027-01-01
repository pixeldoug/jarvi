import { accountOffer, offerChanged, signupOffer, recordSignup, registrationOffer } from '../services/chatgptOffer';
import { Request, Response } from 'express';
import { OAuth2Client } from 'google-auth-library';
import crypto from 'crypto';
import { onboardingCompletedAtIso } from '../utils/onboardingTimestamp';
import { getDatabase, getPool, isPostgreSQL } from '../database';
import { generateToken } from '../middleware/auth';
import { v4 as uuidv4 } from 'uuid';
import bcrypt from 'bcryptjs';
import { sendVerificationEmail, sendPasswordResetEmail, sendGoogleAccountNoticeEmail } from '../services/emailService';
import { validatePasswordStrength } from '../utils/passwordValidator';
import { generateOtpFromToken } from '../utils/otp';
import { sendMetaEvent, getClientIp } from '../services/metaCapiService';
import {
  persistOpenAiClickIds,
  readOpenAiClickIdsFromBody,
  sendOpenAiRegistrationCompleted,
} from '../services/openaiCapiService';
import { campaignProperties, signupAttributionJson } from '../services/onboardingAttribution';
import { identifyServer, captureServer } from '../services/posthogService';
import { allowsAdConversionEvents, clientPlatformProperties } from '../utils/clientPlatform';
import { notifyNewAccountCreated, persistOnboardingLead } from './earlyAccessController';
import { triggerMemoryReconciliation } from '../services/agent/core/memory';
import { allowLocalOtpBypass } from '../config/environment';
import { normalizeLocale } from '../i18n/userLocale';
import { DEFAULT_LOCALE, type Locale } from '../i18n/locale';
import { getRequestLocale, peekUserLocale } from '../middleware/locale';
import { sendError } from '../i18n/http';
import { AppleTokenError, verifyAppleIdentityToken } from '../services/appleAuth';
import { t } from '../i18n';
import { WHATSAPP_PLACEHOLDER_NAME, firstNameForMatching } from '../utils/placeholderName';

/**
 * Language stored on a new account: the locale the client detected and sent
 * in the body (`locale`), else the request locale (X-Jarvi-Locale /
 * Accept-Language, middleware/locale.ts), else pt-BR.
 */
export const signupLocale = (req: Request): Locale =>
  normalizeLocale((req.body as { locale?: unknown } | undefined)?.locale) ??
  req.locale ??
  DEFAULT_LOCALE;

/**
 * Fires the deep-funnel Meta conversion (account verified/active) server-side.
 * Uses a deterministic event id (`cr_<userId>`) so repeated verify calls dedup.
 */
export const fireMetaCompleteRegistration = (
  req: Request,
  user: { id: string; email: string; name?: string | null; meta_fbc?: string | null; meta_fbp?: string | null }
): void => {
  if (!allowsAdConversionEvents(req.headers['user-agent'])) return;
  void sendMetaEvent({
    eventName: 'CompleteRegistration',
    eventId: `cr_${user.id}`,
    actionSource: 'website',
    userData: {
      email: user.email,
      externalId: user.id,
      firstName: firstNameForMatching(user.name),
      clientIpAddress: getClientIp(req.ip, req.headers['x-forwarded-for']),
      clientUserAgent: req.headers['user-agent'] || undefined,
      fbc: user.meta_fbc ?? undefined,
      fbp: user.meta_fbp ?? undefined,
    },
  });
};

const fireOpenAiCompleteRegistration = (
  req: Request,
  user: {
    id: string;
    email?: string | null;
    name?: string | null;
    whatsapp_phone?: string | null;
    openai_oppref?: string | null;
    openai_obref?: string | null;
  }
): void => {
  if (!allowsAdConversionEvents(req.headers['user-agent'])) return;
  const clickIds = readOpenAiClickIdsFromBody(req.body);
  void sendOpenAiRegistrationCompleted({
    eventId: `cr_${user.id}`,
    sourceUrl: clickIds.sourceUrl,
    oppref: clickIds.oppref || user.openai_oppref,
    user: {
      email: user.email,
      phone: user.whatsapp_phone,
      externalId: user.id,
      firstName: firstNameForMatching(user.name),
      obref: clickIds.obref || user.openai_obref,
      ip: getClientIp(req.ip, req.headers['x-forwarded-for']),
      userAgent: req.headers['user-agent'] || undefined,
    },
  });
};

const INTERNAL_TRIAL_DAYS = 7;

// Helper to generate secure token
const generateSecureToken = (): string => {
  return crypto.randomBytes(32).toString('hex');
};

// Helper to get token expiration (24 hours for verification, 1 hour for password reset)
const getTokenExpiration = (hours: number): string => {
  const date = new Date();
  date.setHours(date.getHours() + hours);
  return date.toISOString();
};

export const getInternalTrialEndsAtIso = (): string => {
  const trialEnd = new Date();
  trialEnd.setDate(trialEnd.getDate() + INTERNAL_TRIAL_DAYS);
  return trialEnd.toISOString();
};

const normalizeEmail = (value: string): string => value.trim().toLowerCase();

const parseDbBoolean = (value: unknown): boolean =>
  value === true || value === 1 || value === '1';

export const WHATSAPP_PLACEHOLDER_EMAIL_SUFFIX = '@users.jarvi.internal';

export const isPlaceholderWhatsappEmail = (email?: string | null): boolean =>
  typeof email === 'string' && email.endsWith(WHATSAPP_PLACEHOLDER_EMAIL_SUFFIX);

export const hasRealUserEmail = (email?: string | null): boolean =>
  typeof email === 'string' && email.trim().length > 0 && !isPlaceholderWhatsappEmail(email);

const WHATSAPP_AUTH_PASSWORD = 'whatsapp-auth';

const placeholderEmailForPhone = (phone: string): string =>
  `wa.${phone.replace(/\D/g, '')}${WHATSAPP_PLACEHOLDER_EMAIL_SUFFIX}`;

/** Sign-ins proven by another company: the account has no password of its own. */
type SignInProvider = 'google' | 'apple';

/** Stored in `users.password` for accounts with no password (never a valid bcrypt hash). */
const PROVIDER_PASSWORD: Record<SignInProvider, string> = { google: 'google-auth', apple: 'apple-auth' };

/** One SQL text (with `?`) for SQLite and PostgreSQL. */
const dbGet = async (sql: string, params: unknown[]): Promise<any> => {
  if (!isPostgreSQL()) return getDatabase().get(sql, params);
  let i = 0;
  return (await getPool().query(sql.replace(/\?/g, () => `$${++i}`), params)).rows[0];
};
const dbRun = async (sql: string, params: unknown[]): Promise<void> => {
  if (!isPostgreSQL()) {
    await getDatabase().run(sql, params);
    return;
  }
  let i = 0;
  await getPool().query(sql.replace(/\?/g, () => `$${++i}`), params);
};

/**
 * Google or Apple has just proven ownership of `email`. A row holding that email
 * unverified was claimed by someone who never proved it (anyone can register,
 * or add an email to a WhatsApp account, without verifying). Merging the
 * provider sign-in into it as-is would leave the claimant's password or WhatsApp
 * login working on the real owner's account, so first:
 * - WhatsApp account with a pending email: give the email up (back to its
 *   placeholder), so the provider gets a separate account.
 * - Unverified email signup: keep the row but drop the claimant's password
 *   and any unverified WhatsApp number, so only the provider can sign in to it.
 */
const releaseUnverifiedEmailClaim = async (email: string, provider: SignInProvider): Promise<void> => {
  const now = new Date().toISOString();
  const findSql = 'SELECT * FROM users WHERE LOWER(email) = LOWER(?)';
  const pg = isPostgreSQL();
  const pool = pg ? getPool() : null;
  const db = pg ? null : getDatabase();
  const run = async (sql: string, params: unknown[]): Promise<void> => {
    if (pool) {
      let i = 0;
      await pool.query(sql.replace(/\?/g, () => `$${++i}`), params);
    } else {
      await db!.run(sql, params);
    }
  };

  const claimed = pool
    ? (await pool.query(findSql.replace('?', '$1'), [email])).rows[0]
    : await db!.get(findSql, [email]);
  if (!claimed || parseDbBoolean(claimed.email_verified)) return;

  if (claimed.whatsapp_phone && parseDbBoolean(claimed.whatsapp_verified)) {
    await run(
      `UPDATE users
       SET email = ?, password = ?, has_password = ?, auth_provider = ?, email_verified = ?,
           email_verification_token = NULL, email_verification_expires = NULL, updated_at = ?
       WHERE id = ?`,
      [placeholderEmailForPhone(claimed.whatsapp_phone), WHATSAPP_AUTH_PASSWORD, false, 'whatsapp', true, now, claimed.id]
    );
    return;
  }

  await run(
    `UPDATE users
     SET password = ?, has_password = ?, auth_provider = ?,
         email_verification_token = NULL, email_verification_expires = NULL,
         password_reset_token = NULL, password_reset_expires = NULL,
         whatsapp_phone = NULL, updated_at = ?
     WHERE id = ?`,
    [PROVIDER_PASSWORD[provider], false, provider, now, claimed.id]
  );
};

// The billing gate is for B/C only. The control keeps its normal startup even
// when the subscription endpoint is unavailable. The JWT still tags all arms.
export async function sessionUser(user: Parameters<typeof toPublicUser>[0]) {
  const profile = toPublicUser(user);
  if (!user.offer_v2_visit_id) return profile;
  const offer = await accountOffer(user.id);
  if (!offer) throw new Error('Missing account offer');
  return offer.variant === 'A' ? profile : { ...profile, hasOffer: true };
}

export const toPublicUser = (user: {
  id: string;
  email: string;
  name: string;
  avatar?: string | null;
  preferred_name?: string | null;
  auth_provider?: string | null;
  has_password?: boolean | number | null;
  onboarding_completed_at?: string | Date | null;
  whatsapp_verified?: boolean | number | null;
  whatsapp_phone?: string | null;
  email_verified?: boolean | number | null;
  subscription_status?: string | null;
  offer_v2_visit_id?: string | null;
  overdue_recap_enabled?: boolean | number | null;
  locale?: string | null;
}) => {
  const authProvider =
    user.auth_provider === 'google' || user.auth_provider === 'whatsapp' || user.auth_provider === 'apple'
      ? user.auth_provider
      : 'email';
  const rawEmail = user.email || '';
  const email = rawEmail.endsWith(WHATSAPP_PLACEHOLDER_EMAIL_SUFFIX) ? '' : rawEmail;
  const whatsappPhone =
    typeof user.whatsapp_phone === 'string' && user.whatsapp_phone.trim()
      ? user.whatsapp_phone.trim()
      : undefined;
  return {
    id: user.id,
    email,
    name: user.name,
    avatar: user.avatar,
    preferred_name: user.preferred_name ?? undefined,
    authProvider,
    hasPassword: Boolean(user.has_password),
    onboardingCompletedAt: user.onboarding_completed_at ? onboardingCompletedAtIso(user.onboarding_completed_at) : null,
    whatsappVerified: parseDbBoolean(user.whatsapp_verified),
    whatsappPhone: parseDbBoolean(user.whatsapp_verified) ? whatsappPhone : undefined,
    emailVerified: Boolean(email) && parseDbBoolean(user.email_verified),
    subscription_status: user.subscription_status ?? undefined,
    // Opt-in: NULL (no value yet) counts as off
    overdueRecapEnabled:
      user.overdue_recap_enabled == null ? false : parseDbBoolean(user.overdue_recap_enabled),
    // Stored language (docs/decisions/0005-i18n.md); old rows read as pt-BR.
    locale: normalizeLocale(user.locale) ?? DEFAULT_LOCALE,
  };
};

/**
 * Links the onboarding lead for `email` to the user and seeds their AI memory
 * from it. Leads can be written by the public early-access endpoint for any
 * email, with no proof of ownership, so by default a lead only seeds a user
 * who has no memory yet; it never replaces an existing profile. Pass
 * `replaceMemory` only when the signed-in user just wrote this lead themselves.
 */
export const syncOnboardingLeadWithUser = async (
  email: string,
  userId: string,
  options: { replaceMemory?: boolean } = {}
): Promise<void> => {
  const normalizedEmail = normalizeEmail(email);
  const now = new Date().toISOString();

  if (isPostgreSQL()) {
    const pool = getPool();
    const client = await pool.connect();
    try {
      const leadResult = await client.query(
        'SELECT id, memory_seed_text FROM onboarding_leads WHERE email = $1',
        [normalizedEmail]
      );
      const lead = leadResult.rows[0] as { id: string; memory_seed_text?: string | null } | undefined;
      if (!lead) return;

      const memoryText = (lead.memory_seed_text || '').trim();
      if (memoryText) {
        const existingMemoryResult = await client.query(
          'SELECT id FROM user_memory_profiles WHERE user_id = $1',
          [userId]
        );

        if (existingMemoryResult.rows.length > 0) {
          if (options.replaceMemory) {
            await client.query(
              `UPDATE user_memory_profiles
               SET memory_text = $1,
                   source = $2,
                   source_ref = $3,
                   consent_ai_memory = $4,
                   updated_at = $5
               WHERE user_id = $6`,
              [memoryText, 'marketing-onboarding', lead.id, true, now, userId]
            );
          }
        } else {
          await client.query(
            `INSERT INTO user_memory_profiles (
              id, user_id, memory_text, source, source_ref, consent_ai_memory, created_at, updated_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [uuidv4(), userId, memoryText, 'marketing-onboarding', lead.id, true, now, now]
          );
        }
      }

      await client.query(
        `UPDATE onboarding_leads
         SET converted_user_id = $1, converted_at = $2, updated_at = $3
         WHERE id = $4`,
        [userId, now, now, lead.id]
      );
    } finally {
      client.release();
    }

    return;
  }

  const db = getDatabase();
  const lead = (await db.get(
    'SELECT id, memory_seed_text FROM onboarding_leads WHERE email = ?',
    [normalizedEmail]
  )) as { id: string; memory_seed_text?: string | null } | undefined;
  if (!lead) return;

  const memoryText = (lead.memory_seed_text || '').trim();
  if (memoryText) {
    const existingMemory = await db.get('SELECT id FROM user_memory_profiles WHERE user_id = ?', [userId]);
    if (existingMemory) {
      if (options.replaceMemory) {
        await db.run(
          `UPDATE user_memory_profiles
           SET memory_text = ?, source = ?, source_ref = ?, consent_ai_memory = ?, updated_at = ?
           WHERE user_id = ?`,
          [memoryText, 'marketing-onboarding', lead.id, true, now, userId]
        );
      }
    } else {
      await db.run(
        `INSERT INTO user_memory_profiles (
          id, user_id, memory_text, source, source_ref, consent_ai_memory, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [uuidv4(), userId, memoryText, 'marketing-onboarding', lead.id, true, now, now]
      );
    }
  }

  await db.run(
    `UPDATE onboarding_leads
     SET converted_user_id = ?, converted_at = ?, updated_at = ?
     WHERE id = ?`,
    [userId, now, now, lead.id]
  );
};

// Support multiple Google Client IDs (web and mobile)
const webClientId = process.env.GOOGLE_CLIENT_ID; // Web project
const mobileClientId = process.env.GOOGLE_MOBILE_CLIENT_ID; // iOS project
const supportedClientIds = [webClientId, mobileClientId].filter(Boolean);

interface ProviderProfile {
  provider: SignInProvider;
  /** Verified by the provider; null only for an Apple sign-in that left it out. */
  email: string | null;
  name?: string | null;
  picture?: string | null;
  /** Apple's stable account id (`sub`). */
  appleUserId?: string;
}

/**
 * Signs in (or signs up) someone whose identity Google or Apple just proved,
 * and answers with the session. Apple accounts are found by Apple's id first,
 * since the person may hide or change their e-mail; then everyone by e-mail.
 * Returns false (after answering 400) when there is no account and no e-mail.
 */
const completeProviderSignIn = async (req: Request, res: Response, profile: ProviderProfile): Promise<boolean> => {
  const { provider, email, name, picture, appleUserId } = profile;
  const body = (req.body ?? {}) as { fbc?: string; fbp?: string; onboarding?: unknown };
  const onboardingPayload =
    typeof body.onboarding === 'object' && body.onboarding !== null
      ? (body.onboarding as Record<string, unknown>)
      : null;
  const now = new Date().toISOString();

  let user = appleUserId ? await dbGet('SELECT * FROM users WHERE apple_user_id = ?', [appleUserId]) : undefined;
  const foundByAppleId = Boolean(user);

  if (!user && email) {
    await releaseUnverifiedEmailClaim(email, provider);
    user = await dbGet('SELECT * FROM users WHERE LOWER(email) = LOWER(?)', [email]);
  }

  let isNewUser = false;
  if (!user) {
    if (!email) {
      sendError(res, req, 400, 'APPLE_EMAIL_MISSING', 'errors.auth.appleEmailMissing');
      return false;
    }
    // New account, verified by the provider.
    isNewUser = true;
    const userId = uuidv4();
    const offer = await signupOffer(req.body?.offerVisit, getInternalTrialEndsAtIso(), req.body, req.headers['user-agent']);
    await dbRun(
      `INSERT INTO users (id, email, name, password, avatar, auth_provider, has_password, email_verified, subscription_status, trial_ends_at, meta_fbc, meta_fbp, created_at, updated_at, overdue_recap_enabled, locale, apple_user_id, signup_attribution_json, offer_v2_visit_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, FALSE, ?, ?, ?, ?)`,
      [
        userId,
        email,
        name || 'User',
        PROVIDER_PASSWORD[provider],
        picture || null,
        provider,
        false,
        true,
        offer.status,
        offer.trialEndsAt,
        body.fbc || null,
        body.fbp || null,
        now,
        now,
        signupLocale(req),
        appleUserId ?? null,
        signupAttributionJson(req.body),
        offer.id,
      ]
    );
    await recordSignup(offer, now);
    user = await dbGet('SELECT * FROM users WHERE id = ?', [userId]);
  } else {
    // Existing account: keep the name and avatar the person chose. Only fill
    // the avatar when there is none and it was never removed on purpose.
    const sets: string[] = [];
    const params: unknown[] = [];
    if (picture && !user.avatar && !parseDbBoolean(user.avatar_explicitly_removed)) {
      sets.push('avatar = ?');
      params.push(picture);
    }
    if (user.password === PROVIDER_PASSWORD[provider]) {
      sets.push('auth_provider = ?');
      params.push(provider);
    }
    // Found by e-mail: the provider just proved it.
    if (!foundByAppleId) {
      sets.push('email_verified = ?');
      params.push(true);
    }
    if (appleUserId && user.apple_user_id !== appleUserId) {
      sets.push('apple_user_id = ?');
      params.push(appleUserId);
    }
    sets.push('updated_at = ?');
    params.push(now, user.id);
    await dbRun(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, params);
    user = await dbGet('SELECT * FROM users WHERE id = ?', [user.id]);
  }

  const accountEmail: string = user.email;

  // New accounts from the onboarding flow: save the lead with the e-mail the
  // provider verified BEFORE seeding the memory. Only new accounts, so an
  // existing user's lead and memory are never overwritten.
  if (isNewUser && onboardingPayload) {
    try {
      await persistOnboardingLead(onboardingPayload, { emailOverride: accountEmail });
    } catch (leadError) {
      console.error(`Failed to persist onboarding lead during ${provider} auth:`, leadError);
    }
  }

  try {
    await syncOnboardingLeadWithUser(accountEmail, user.id);
  } catch (syncError) {
    console.error(`Failed to sync onboarding lead during ${provider} auth:`, syncError);
  }

  // Tell the team on Slack that a new account was created (best-effort).
  if (isNewUser) {
    const clickIds = readOpenAiClickIdsFromBody(req.body);
    try {
      await persistOpenAiClickIds(user.id, clickIds);
    } catch (clickIdError) {
      console.error(`Failed to persist OpenAI click ids during ${provider} auth:`, clickIdError);
    }
    void notifyNewAccountCreated(accountEmail, user.id, { oppref: clickIds.oppref || null });
  }

  // PostHog server-side: identify on every sign-in; capture registration only
  // for brand-new accounts.
  identifyServer(user.id, {
    email: user.email,
    name: user.name,
    user_id: user.id,
  });
  if (isNewUser) {
    captureServer(user.id, 'user_registered', {
      ...await registrationOffer(user),
      method: provider,
      source: 'backend',
      ...campaignProperties(req.body),
      ...clientPlatformProperties(req.headers['user-agent']),
    }, user.email);
  }

  // Meta CAPI: a provider account is created already verified, so it counts
  // as the CompleteRegistration conversion in a single step.
  if (isNewUser) {
    fireMetaCompleteRegistration(req, user);
    fireOpenAiCompleteRegistration(req, user);
  }

  const token = generateToken(user);

  res.json({
    token,
    isNewUser,
    user: await sessionUser(user),
  });

  // Fire-and-forget: the user just entered the platform, so this is a good
  // moment to lazily catch up on daily memory reconciliation without
  // making any request (chat included) pay for it later.
  triggerMemoryReconciliation(user.id);
  return true;
};

/**
 * Sign in with Apple (iPhone app). Body: `identityToken` from Apple, plus the
 * person's name, which Apple gives the app only on the very first sign-in.
 */
export const appleAuth = async (req: Request, res: Response): Promise<void> => {
  try {
    const { identityToken, fullName } = req.body as { identityToken?: string; fullName?: string };

    if (!identityToken) {
      sendError(res, req, 400, 'IDENTITY_TOKEN_REQUIRED', 'errors.auth.appleTokenRequired');
      return;
    }

    let identity;
    try {
      identity = await verifyAppleIdentityToken(identityToken);
    } catch (error) {
      if (error instanceof AppleTokenError) {
        sendError(res, req, 400, 'INVALID_IDENTITY_TOKEN', 'errors.auth.appleTokenInvalid');
        return;
      }
      throw error;
    }

    // Apple's e-mails are verified (also the private relay ones); refuse one that is not.
    const email = identity.email && identity.emailVerified ? identity.email : null;
    const name = typeof fullName === 'string' && fullName.trim() ? fullName.trim().slice(0, 120) : null;

    await completeProviderSignIn(req, res, { provider: 'apple', email, name, appleUserId: identity.sub });
  } catch (error) {
    if (offerChanged(error)) return sendError(res, req, 409, 'OFFER_CHANGED', 'errors.subscription.offerChanged');
    console.error('Apple auth error:', {
      message: error instanceof Error ? error.message : 'Unknown error',
      timestamp: new Date().toISOString(),
      ip: req.ip,
    });
    sendError(res, req, 500, 'APPLE_AUTH_FAILED', 'errors.auth.appleAuthFailed');
  }
};

export const googleAuth = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const { idToken } = req.body as { idToken?: string };

    if (!idToken) {
      sendError(res, req, 400, 'ID_TOKEN_REQUIRED', 'errors.auth.googleTokenRequired');
      return;
    }

    // Verify the Google ID token with multiple supported client IDs
    let ticket;
    let verifiedClientId;
    
    for (const clientId of supportedClientIds) {
      try {
        const googleClient = new OAuth2Client(clientId);
        ticket = await googleClient.verifyIdToken({
          idToken,
          audience: clientId,
        });
        verifiedClientId = clientId;
        break;
      } catch (error) {
        // Try next client ID
        continue;
      }
    }
    
    if (!ticket) {
      sendError(res, req, 400, 'INVALID_ID_TOKEN', 'errors.auth.googleTokenInvalid');
      return;
    }

    const payload = ticket.getPayload();

    if (!payload) {
      sendError(res, req, 400, 'INVALID_ID_TOKEN', 'errors.auth.googleTokenInvalid');
      return;
    }

    const { email, name, picture } = payload;

    if (!email) {
      sendError(res, req, 400, 'GOOGLE_EMAIL_MISSING', 'errors.auth.googleEmailMissing');
      return;
    }

    if (payload.email_verified !== true) {
      sendError(res, req, 400, 'GOOGLE_EMAIL_NOT_VERIFIED', 'errors.auth.googleEmailNotVerified');
      return;
    }

    await completeProviderSignIn(req, res, { provider: 'google', email, name, picture });
  } catch (error) {
    if (offerChanged(error)) return sendError(res, req, 409, 'OFFER_CHANGED', 'errors.subscription.offerChanged');
    // Log error without exposing sensitive details
    console.error('Google auth error:', {
      message: error instanceof Error ? error.message : 'Unknown error',
      timestamp: new Date().toISOString(),
      ip: req.ip
    });
    sendError(res, req, 500, 'GOOGLE_AUTH_FAILED', 'errors.auth.googleAuthFailed');
  }
};

export const register = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const { email, name: rawName, password, fbc, fbp, eventId, eventSourceUrl } = req.body as {
      email?: string;
      name?: string;
      password?: string;
      fbc?: string;
      fbp?: string;
      eventId?: string;
      eventSourceUrl?: string;
    };

    if (!email || !password) {
      sendError(res, req, 400, 'FIELDS_REQUIRED', 'errors.auth.registerFieldsRequired');
      return;
    }

    // The web sign-up asks only for email and password; the name comes in the
    // onboarding. Until then the account carries the same placeholder a
    // WhatsApp sign-up does.
    const givenName = typeof rawName === 'string' ? rawName.trim() : '';
    const hasName = Boolean(givenName) && givenName !== WHATSAPP_PLACEHOLDER_NAME;
    const name = hasName ? givenName : WHATSAPP_PLACEHOLDER_NAME;

    const normalizedEmail = normalizeEmail(email);
    const metaFbc = fbc || null;
    const metaFbp = fbp || null;
    const metaEventId = eventId || null;
    const newUserLocale = signupLocale(req);

    // Validate password strength
    const passwordValidation = validatePasswordStrength(
      password,
      hasName ? [normalizedEmail, name] : [normalizedEmail],
      2,
      req.locale,
    );
    if (!passwordValidation.isValid) {
      res.status(400).json({ 
        error: passwordValidation.message,
        code: passwordValidation.code,
        feedback: passwordValidation.feedback,
      });
      return;
    }

    const now = new Date().toISOString();
    const offer = await signupOffer(req.body.offerVisit, getInternalTrialEndsAtIso(), req.body, req.headers['user-agent']);
    const hashedPassword = await bcrypt.hash(password, 10);
    const userId = uuidv4();
    const verificationToken = generateSecureToken();
    const tokenExpires = getTokenExpiration(24); // 24 hours
    let newUser;

    if (isPostgreSQL()) {
      // PostgreSQL
      const pool = getPool();
      const client = await pool.connect();
      try {
        // Check if user already exists
        const existingResult = await client.query('SELECT * FROM users WHERE LOWER(email) = LOWER($1)', [normalizedEmail]);
        if (existingResult.rows.length > 0) {
          sendError(res, req, 400, 'USER_EXISTS', 'errors.auth.userExists');
          return;
        }

        // Create new user with email_verified = false
        await client.query(
          `INSERT INTO users (id, email, name, password, auth_provider, has_password, email_verified, email_verification_token, email_verification_expires, subscription_status, trial_ends_at, meta_fbc, meta_fbp, meta_event_id, created_at, updated_at, overdue_recap_enabled, locale, signup_attribution_json, offer_v2_visit_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, FALSE, $17, $18, $19)`,
          [userId, normalizedEmail, name, hashedPassword, 'email', true, false, verificationToken, tokenExpires, offer.status, offer.trialEndsAt, metaFbc, metaFbp, metaEventId, now, now, newUserLocale, signupAttributionJson(req.body), offer.id]
        );

        const result = await client.query('SELECT * FROM users WHERE id = $1', [userId]);
        newUser = result.rows[0];
      } finally {
        client.release();
      }
    } else {
      // SQLite
      const db = getDatabase();

      // Check if user already exists
      const existingUser = await db.get('SELECT * FROM users WHERE LOWER(email) = LOWER(?)', [normalizedEmail]);
      if (existingUser) {
        sendError(res, req, 400, 'USER_EXISTS', 'errors.auth.userExists');
        return;
      }

      // Create new user with email_verified = false
      await db.run(
        `INSERT INTO users (id, email, name, password, auth_provider, has_password, email_verified, email_verification_token, email_verification_expires, subscription_status, trial_ends_at, meta_fbc, meta_fbp, meta_event_id, created_at, updated_at, overdue_recap_enabled, locale, signup_attribution_json, offer_v2_visit_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, FALSE, ?, ?, ?)`,
        [userId, normalizedEmail, name, hashedPassword, 'email', true, false, verificationToken, tokenExpires, offer.status, offer.trialEndsAt, metaFbc, metaFbp, metaEventId, now, now, newUserLocale, signupAttributionJson(req.body), offer.id]
      );

      newUser = await db.get('SELECT * FROM users WHERE id = ?', [userId]);
    }

    await recordSignup(offer, now);
    try {
      await syncOnboardingLeadWithUser(normalizedEmail, newUser.id);
    } catch (syncError) {
      console.error('Failed to sync onboarding lead during register:', syncError);
    }

    const clickIds = readOpenAiClickIdsFromBody(req.body);
    try {
      await persistOpenAiClickIds(newUser.id, clickIds);
    } catch (clickIdError) {
      console.error('Failed to persist OpenAI click ids during register:', clickIdError);
    }

    // Notifica o time no Slack que uma nova conta foi criada (best-effort).
    void notifyNewAccountCreated(normalizedEmail, newUser.id, {
      name: hasName ? name : null,
      oppref: clickIds.oppref || null,
    });

    // PostHog server-side: garante que o cadastro apareça mesmo se o SDK do
    // navegador estiver bloqueado (ad blocker) ou não carregar.
    identifyServer(newUser.id, {
      email: normalizedEmail,
      ...(hasName ? { name } : {}),
      user_id: newUser.id,
      subscription_status: offer.status,
    });
    captureServer(newUser.id, 'user_registered', {
      ...await registrationOffer(newUser),
      method: 'email',
      pending_verification: true,
      source: 'backend',
      ...campaignProperties(req.body),
      ...clientPlatformProperties(req.headers['user-agent']),
    }, normalizedEmail);

    // Meta CAPI: account submitted (pending verification). Mirrors the browser
    // Pixel "RegistrationSubmitted" event via the shared eventId for dedup.
    if (allowsAdConversionEvents(req.headers['user-agent'])) {
      void sendMetaEvent({
        eventName: 'RegistrationSubmitted',
        eventId: metaEventId || `rs_${userId}`,
        actionSource: 'website',
        eventSourceUrl: eventSourceUrl || undefined,
        userData: {
          email: normalizedEmail,
          externalId: userId,
          firstName: firstNameForMatching(name),
          clientIpAddress: getClientIp(req.ip, req.headers['x-forwarded-for']),
          clientUserAgent: req.headers['user-agent'] || undefined,
          fbc: metaFbc ?? undefined,
          fbp: metaFbp ?? undefined,
        },
      });
    }

    // Send verification email
    try {
      await sendVerificationEmail(normalizedEmail, name, verificationToken, newUserLocale);
    } catch (emailError) {
      console.error('Failed to send verification email:', emailError);
      // Don't fail registration if email fails, user can resend
    }

    res.status(201).json({
      pendingVerification: true,
      email: newUser.email,
      message: t(req.locale, 'common.messages.auth.accountCreated'),
    });
  } catch (error) {
    if (offerChanged(error)) return sendError(res, req, 409, 'OFFER_CHANGED', 'errors.subscription.offerChanged');
    // Log error without exposing sensitive details
    console.error('Registration error:', {
      message: error instanceof Error ? error.message : 'Unknown error',
      timestamp: new Date().toISOString(),
      ip: req.ip
    });
    sendError(res, req, 500, 'REGISTRATION_FAILED', 'errors.auth.registrationFailed');
  }
};

export const login = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      sendError(res, req, 400, 'FIELDS_REQUIRED', 'errors.auth.emailAndPasswordRequired');
      return;
    }

    const normalizedEmail = normalizeEmail(String(email));
    let user;

    if (isPostgreSQL()) {
      // PostgreSQL
      const pool = getPool();
      const client = await pool.connect();
      try {
        const result = await client.query('SELECT * FROM users WHERE LOWER(email) = LOWER($1)', [normalizedEmail]);
        user = result.rows[0];
      } finally {
        client.release();
      }
    } else {
      // SQLite
      const db = getDatabase();
      user = await db.get('SELECT * FROM users WHERE LOWER(email) = LOWER(?)', [normalizedEmail]);
    }

    if (!user) {
      sendError(res, req, 401, 'INVALID_CREDENTIALS', 'errors.auth.invalidCredentials');
      return;
    }

    // Check if user has a password (not Google-only / WhatsApp-only user)
    if (user.auth_provider === 'google' || user.password === 'google-auth') {
      sendError(res, req, 401, 'USE_GOOGLE_SIGN_IN', 'errors.auth.useGoogleSignIn');
      return;
    }
    const isWhatsappOnly =
      (user.auth_provider === 'whatsapp' || user.password === 'whatsapp-auth') &&
      !parseDbBoolean(user.has_password);
    if (isWhatsappOnly) {
      sendError(res, req, 401, 'USE_WHATSAPP_SIGN_IN', 'errors.auth.useWhatsappSignIn');
      return;
    }

    // Verify password
    const isValidPassword = await bcrypt.compare(password, user.password);
    if (!isValidPassword) {
      sendError(res, req, 401, 'INVALID_CREDENTIALS', 'errors.auth.invalidCredentials');
      return;
    }

    // Check if email is verified
    if (!user.email_verified) {
      // The user is known now, so users.locale counts (no X-Jarvi-Locale case).
      const locale = await getRequestLocale(req, user.id);
      res.status(403).json({
        error: t(locale, 'errors.auth.emailNotVerified'),
        code: 'EMAIL_NOT_VERIFIED',
        pendingVerification: true,
        email: user.email,
        message: t(locale, 'errors.auth.emailNotVerifiedMessage'),
      });
      return;
    }

    // Generate JWT token
    const token = generateToken(user);

    res.json({
      token,
      user: await sessionUser(user),
    });

    // Fire-and-forget: the user just entered the platform, so this is a good
    // moment to lazily catch up on daily memory reconciliation without
    // making any request (chat included) pay for it later.
    triggerMemoryReconciliation(user.id);
  } catch (error) {
    // Log error without exposing sensitive details
    console.error('Login error:', {
      message: error instanceof Error ? error.message : 'Unknown error',
      timestamp: new Date().toISOString(),
      ip: req.ip
    });
    sendError(res, req, 500, 'LOGIN_FAILED', 'errors.auth.loginFailed');
  }
};

export const getProfile = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    let user;

    if (isPostgreSQL()) {
      // PostgreSQL
      const pool = getPool();
      const client = await pool.connect();
      try {
        const result = await client.query(
          `SELECT id, email, name, preferred_name, avatar, auth_provider, has_password,
                  created_at, onboarding_completed_at, whatsapp_verified, whatsapp_phone,
                  email_verified, subscription_status, overdue_recap_enabled, locale, offer_v2_visit_id
           FROM users WHERE id = $1`,
          [userId]
        );
        user = result.rows[0];
      } finally {
        client.release();
      }
    } else {
      // SQLite
      const db = getDatabase();
      user = await db.get(
        `SELECT id, email, name, preferred_name, avatar, auth_provider, has_password,
                created_at, onboarding_completed_at, whatsapp_verified, whatsapp_phone,
                email_verified, subscription_status, overdue_recap_enabled, locale, offer_v2_visit_id
         FROM users WHERE id = ?`,
        [userId]
      );
    }

    if (!user) {
      sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
      return;
    }

    res.json(await sessionUser(user));

    // Fire-and-forget: this endpoint is called on every app mount/session
    // restore, so it's a good moment to lazily catch up on daily memory
    // reconciliation without making chat pay for it later.
    triggerMemoryReconciliation(userId);
  } catch (error) {
    // Log error without exposing sensitive details
    console.error('Get profile error:', {
      message: error instanceof Error ? error.message : 'Unknown error',
      timestamp: new Date().toISOString(),
      ip: req.ip
    });
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

export const verifyEmail = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const { token } = req.body;

    if (!token) {
      sendError(res, req, 400, 'TOKEN_REQUIRED', 'errors.auth.tokenRequired');
      return;
    }

    const now = new Date().toISOString();
    let user;

    if (isPostgreSQL()) {
      const pool = getPool();
      const client = await pool.connect();
      try {
        // Find user with this token
        const result = await client.query(
          'SELECT * FROM users WHERE email_verification_token = $1',
          [token]
        );
        user = result.rows[0];

        if (!user) {
          sendError(res, req, 400, 'INVALID_TOKEN', 'errors.auth.tokenInvalid');
          return;
        }

        // Check if token is expired
        if (user.email_verification_expires && new Date(user.email_verification_expires) < new Date()) {
          sendError(res, req, 400, 'TOKEN_EXPIRED', 'errors.auth.verificationTokenExpired');
          return;
        }

        // Update user as verified
        await client.query(
          `UPDATE users 
           SET email_verified = $1, email_verification_token = NULL, email_verification_expires = NULL, updated_at = $2
           WHERE id = $3`,
          [true, now, user.id]
        );
      } finally {
        client.release();
      }
    } else {
      const db = getDatabase();
      
      // Find user with this token
      user = await db.get(
        'SELECT * FROM users WHERE email_verification_token = ?',
        [token]
      );

      if (!user) {
        sendError(res, req, 400, 'INVALID_TOKEN', 'errors.auth.tokenInvalid');
        return;
      }

      // Check if token is expired
      if (user.email_verification_expires && new Date(user.email_verification_expires) < new Date()) {
        sendError(res, req, 400, 'TOKEN_EXPIRED', 'errors.auth.verificationTokenExpired');
        return;
      }

      // Update user as verified
      await db.run(
        `UPDATE users 
         SET email_verified = ?, email_verification_token = NULL, email_verification_expires = NULL, updated_at = ?
         WHERE id = ?`,
        [true, now, user.id]
      );
    }

    // Meta CAPI: account verified/active = the optimization conversion.
    fireMetaCompleteRegistration(req, user);
    fireOpenAiCompleteRegistration(req, user);

    res.json({ 
      success: true, 
      message: t(req.locale, 'common.messages.auth.emailVerified') 
    });
  } catch (error) {
    console.error('Verify email error:', {
      message: error instanceof Error ? error.message : 'Unknown error',
      timestamp: new Date().toISOString(),
      ip: req.ip
    });
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

/**
 * Verificação de e-mail via OTP (código) para evitar dependência de link.
 * Corpo: { email, code }
 */
export const verifyEmailOtp = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const { email, code } = req.body as { email?: string; code?: string };

    if (!email || !code) {
      sendError(res, req, 400, 'FIELDS_REQUIRED', 'errors.auth.emailAndCodeRequired');
      return;
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const normalizedCode = String(code).replace(/\D/g, '').slice(0, 6);

    if (normalizedCode.length !== 6) {
      sendError(res, req, 400, 'INVALID_CODE', 'errors.auth.codeInvalidOrExpired');
      return;
    }

    const now = new Date().toISOString();
    let user: any;

    if (isPostgreSQL()) {
      const pool = getPool();
      const client = await pool.connect();
      try {
        const result = await client.query('SELECT * FROM users WHERE email = $1', [normalizedEmail]);
        user = result.rows[0];

        // Não revelar existência de e-mail: mesma mensagem de erro
        if (!user || user.email_verified || !user.email_verification_token) {
          sendError(res, req, 400, 'INVALID_CODE', 'errors.auth.codeInvalidOrExpired');
          return;
        }

        if (user.email_verification_expires && new Date(user.email_verification_expires) < new Date()) {
          sendError(res, req, 400, 'INVALID_CODE', 'errors.auth.codeInvalidOrExpired');
          return;
        }

        const expected = generateOtpFromToken(user.email_verification_token);
        if (expected !== normalizedCode) {
          sendError(res, req, 400, 'INVALID_CODE', 'errors.auth.codeInvalidOrExpired');
          return;
        }

        await client.query(
          `UPDATE users 
           SET email_verified = $1, email_verification_token = NULL, email_verification_expires = NULL, updated_at = $2
           WHERE id = $3`,
          [true, now, user.id]
        );
        const updated = await client.query('SELECT * FROM users WHERE id = $1', [user.id]);
        user = updated.rows[0];
      } finally {
        client.release();
      }
    } else {
      const db = getDatabase();
      user = await db.get('SELECT * FROM users WHERE email = ?', [normalizedEmail]);

      if (!user || user.email_verified || !user.email_verification_token) {
        sendError(res, req, 400, 'INVALID_CODE', 'errors.auth.codeInvalidOrExpired');
        return;
      }

      if (user.email_verification_expires && new Date(user.email_verification_expires) < new Date()) {
        sendError(res, req, 400, 'INVALID_CODE', 'errors.auth.codeInvalidOrExpired');
        return;
      }

      const expected = generateOtpFromToken(user.email_verification_token);
      if (expected !== normalizedCode) {
        sendError(res, req, 400, 'INVALID_CODE', 'errors.auth.codeInvalidOrExpired');
        return;
      }

      await db.run(
        `UPDATE users 
         SET email_verified = ?, email_verification_token = NULL, email_verification_expires = NULL, updated_at = ?
         WHERE id = ?`,
        [true, now, user.id]
      );
      user = await db.get('SELECT * FROM users WHERE id = ?', [user.id]);
    }

    // Meta CAPI: account verified/active = the optimization conversion.
    fireMetaCompleteRegistration(req, user);
    fireOpenAiCompleteRegistration(req, user);

    // Auto-login após verificação bem-sucedida
    const token = generateToken(user);

    res.json({
      success: true,
      token,
      user: await sessionUser(user),
    });
  } catch (error) {
    console.error('Verify email OTP error:', {
      message: error instanceof Error ? error.message : 'Unknown error',
      timestamp: new Date().toISOString(),
      ip: req.ip,
    });
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

export const resendVerification = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const { email } = req.body;

    if (!email) {
      sendError(res, req, 400, 'EMAIL_REQUIRED', 'errors.auth.emailRequired');
      return;
    }

    const now = new Date().toISOString();
    const newToken = generateSecureToken();
    const tokenExpires = getTokenExpiration(24);
    let user;

    if (isPostgreSQL()) {
      const pool = getPool();
      const client = await pool.connect();
      try {
        const result = await client.query('SELECT * FROM users WHERE email = $1', [email]);
        user = result.rows[0];

        if (!user) {
          // Don't reveal if email exists or not for security
          res.json({ success: true, message: t(req.locale, 'common.messages.auth.verificationCodeIfExists') });
          return;
        }

        if (user.email_verified) {
          sendError(res, req, 400, 'EMAIL_ALREADY_VERIFIED', 'errors.auth.emailAlreadyVerified');
          return;
        }

        // Update token
        await client.query(
          `UPDATE users 
           SET email_verification_token = $1, email_verification_expires = $2, updated_at = $3
           WHERE id = $4`,
          [newToken, tokenExpires, now, user.id]
        );
      } finally {
        client.release();
      }
    } else {
      const db = getDatabase();
      user = await db.get('SELECT * FROM users WHERE email = ?', [email]);

      if (!user) {
        res.json({ success: true, message: t(req.locale, 'common.messages.auth.verificationCodeIfExists') });
        return;
      }

      if (user.email_verified) {
        sendError(res, req, 400, 'EMAIL_ALREADY_VERIFIED', 'errors.auth.emailAlreadyVerified');
        return;
      }

      // Update token
      await db.run(
        `UPDATE users 
         SET email_verification_token = ?, email_verification_expires = ?, updated_at = ?
         WHERE id = ?`,
        [newToken, tokenExpires, now, user.id]
      );
    }

    // Send verification email
    try {
      await sendVerificationEmail(user.email, user.name, newToken, await peekUserLocale(req, user.id));
    } catch (emailError) {
      console.error('Failed to send verification email:', emailError);
      sendError(res, req, 500, 'SEND_EMAIL_FAILED', 'errors.auth.sendVerificationFailed');
      return;
    }

    res.json({ success: true, message: t(req.locale, 'common.messages.auth.verificationCodeSent') });
  } catch (error) {
    console.error('Resend verification error:', {
      message: error instanceof Error ? error.message : 'Unknown error',
      timestamp: new Date().toISOString(),
      ip: req.ip
    });
    sendError(res, req, 500, 'SEND_EMAIL_FAILED', 'errors.auth.sendVerificationFailed');
  }
};

export const forgotPassword = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const { email } = req.body;

    if (!email) {
      sendError(res, req, 400, 'EMAIL_REQUIRED', 'errors.auth.emailRequired');
      return;
    }

    const now = new Date().toISOString();
    const resetToken = generateSecureToken();
    const tokenExpires = getTokenExpiration(1); // 1 hour
    let user;

    if (isPostgreSQL()) {
      const pool = getPool();
      const client = await pool.connect();
      try {
        const result = await client.query('SELECT * FROM users WHERE email = $1', [email]);
        user = result.rows[0];

        if (!user) {
          // Don't reveal if email exists for security
          res.json({ success: true, message: t(req.locale, 'common.messages.auth.resetLinkIfExists') });
          return;
        }

        // Can't reset password for Google-only users - send notice email
        if (user.auth_provider === 'google' || user.password === 'google-auth') {
          try {
            await sendGoogleAccountNoticeEmail(user.email, user.name, await peekUserLocale(req, user.id));
          } catch (emailError) {
            console.error('Failed to send Google account notice email:', emailError);
            // Don't return error - respond with generic message for security
          }
          res.json({ success: true, message: t(req.locale, 'common.messages.auth.resetLinkIfExists') });
          return;
        }

        // Update reset token
        await client.query(
          `UPDATE users 
           SET password_reset_token = $1, password_reset_expires = $2, updated_at = $3
           WHERE id = $4`,
          [resetToken, tokenExpires, now, user.id]
        );
      } finally {
        client.release();
      }
    } else {
      const db = getDatabase();
      user = await db.get('SELECT * FROM users WHERE email = ?', [email]);

      if (!user) {
        res.json({ success: true, message: t(req.locale, 'common.messages.auth.resetLinkIfExists') });
        return;
      }

      if (user.password === 'google-auth' || user.auth_provider === 'google') {
        try {
          await sendGoogleAccountNoticeEmail(user.email, user.name, await peekUserLocale(req, user.id));
        } catch (emailError) {
          console.error('Failed to send Google account notice email:', emailError);
          // Don't return error - respond with generic message for security
        }
        res.json({ success: true, message: t(req.locale, 'common.messages.auth.resetLinkIfExists') });
        return;
      }

      // Update reset token
      await db.run(
        `UPDATE users 
         SET password_reset_token = ?, password_reset_expires = ?, updated_at = ?
         WHERE id = ?`,
        [resetToken, tokenExpires, now, user.id]
      );
    }

    // Send reset email
    try {
      await sendPasswordResetEmail(user.email, user.name, resetToken, await peekUserLocale(req, user.id));
    } catch (emailError) {
      console.error('Failed to send password reset email:', emailError);
      sendError(res, req, 500, 'SEND_EMAIL_FAILED', 'errors.auth.sendResetFailed');
      return;
    }

    res.json({ success: true, message: t(req.locale, 'common.messages.auth.resetLinkIfExists') });
  } catch (error) {
    console.error('Forgot password error:', {
      message: error instanceof Error ? error.message : 'Unknown error',
      timestamp: new Date().toISOString(),
      ip: req.ip
    });
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

export const resetPassword = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const { token, password } = req.body;

    if (!token || !password) {
      sendError(res, req, 400, 'FIELDS_REQUIRED', 'errors.auth.tokenAndPasswordRequired');
      return;
    }

    // Validate password strength
    const passwordValidation = validatePasswordStrength(password, [], 2, req.locale);
    if (!passwordValidation.isValid) {
      res.status(400).json({ 
        error: passwordValidation.message,
        code: passwordValidation.code,
        feedback: passwordValidation.feedback,
      });
      return;
    }

    const now = new Date().toISOString();
    const hashedPassword = await bcrypt.hash(password, 10);
    let user;

    if (isPostgreSQL()) {
      const pool = getPool();
      const client = await pool.connect();
      try {
        // Find user with this reset token
        const result = await client.query(
          'SELECT * FROM users WHERE password_reset_token = $1',
          [token]
        );
        user = result.rows[0];

        if (!user) {
          sendError(res, req, 400, 'INVALID_TOKEN', 'errors.auth.tokenInvalid');
          return;
        }

        // Check if token is expired
        if (user.password_reset_expires && new Date(user.password_reset_expires) < new Date()) {
          sendError(res, req, 400, 'TOKEN_EXPIRED', 'errors.auth.resetTokenExpired');
          return;
        }

        // Update password and clear reset token
        await client.query(
          `UPDATE users 
           SET password = $1, password_reset_token = NULL, password_reset_expires = NULL, updated_at = $2
           WHERE id = $3`,
          [hashedPassword, now, user.id]
        );
      } finally {
        client.release();
      }
    } else {
      const db = getDatabase();
      
      // Find user with this reset token
      user = await db.get(
        'SELECT * FROM users WHERE password_reset_token = ?',
        [token]
      );

      if (!user) {
        sendError(res, req, 400, 'INVALID_TOKEN', 'errors.auth.tokenInvalid');
        return;
      }

      // Check if token is expired
      if (user.password_reset_expires && new Date(user.password_reset_expires) < new Date()) {
        sendError(res, req, 400, 'TOKEN_EXPIRED', 'errors.auth.resetTokenExpired');
        return;
      }

      // Update password and clear reset token
      await db.run(
        `UPDATE users 
         SET password = ?, password_reset_token = NULL, password_reset_expires = NULL, updated_at = ?
         WHERE id = ?`,
        [hashedPassword, now, user.id]
      );
    }

    res.json({ 
      success: true, 
      message: t(req.locale, 'common.messages.auth.passwordReset') 
    });
  } catch (error) {
    console.error('Reset password error:', {
      message: error instanceof Error ? error.message : 'Unknown error',
      timestamp: new Date().toISOString(),
      ip: req.ip
    });
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

export const addPasswordToGoogleAccount = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const userId = req.user?.id;
    const { password } = req.body;

    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    if (!password) {
      sendError(res, req, 400, 'PASSWORD_REQUIRED', 'errors.auth.passwordRequired');
      return;
    }

    // Validate password strength
    const passwordValidation = validatePasswordStrength(password, [], 2, req.locale);
    if (!passwordValidation.isValid) {
      res.status(400).json({ 
        error: passwordValidation.message,
        code: passwordValidation.code,
        feedback: passwordValidation.feedback,
      });
      return;
    }

    const now = new Date().toISOString();
    const hashedPassword = await bcrypt.hash(password, 10);
    let user;

    if (isPostgreSQL()) {
      const pool = getPool();
      const client = await pool.connect();
      try {
        // Get current user
        const result = await client.query('SELECT * FROM users WHERE id = $1', [userId]);
        user = result.rows[0];

        if (!user) {
          sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
          return;
        }

        // Verify user is Google-authenticated
        if (user.auth_provider !== 'google' && user.password !== 'google-auth') {
          sendError(res, req, 400, 'CANNOT_ADD_PASSWORD', 'errors.auth.cannotAddPassword');
          return;
        }

        // Convert to email/password account
        await client.query(
          `UPDATE users 
           SET password = $1, auth_provider = $2, has_password = $3, updated_at = $4
           WHERE id = $5`,
          [hashedPassword, 'email', true, now, userId]
        );
      } finally {
        client.release();
      }
    } else {
      const db = getDatabase();
      
      // Get current user
      user = await db.get('SELECT * FROM users WHERE id = ?', [userId]);

      if (!user) {
        sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
        return;
      }

      // Verify user is Google-authenticated
      if (user.auth_provider !== 'google' && user.password !== 'google-auth') {
        sendError(res, req, 400, 'CANNOT_ADD_PASSWORD', 'errors.auth.cannotAddPassword');
        return;
      }

      // Convert to email/password account
      await db.run(
        `UPDATE users 
         SET password = ?, auth_provider = ?, has_password = ?, updated_at = ?
         WHERE id = ?`,
        [hashedPassword, 'email', true, now, userId]
      );
    }

    res.json({ 
      success: true, 
      message: t(req.locale, 'common.messages.auth.passwordCreated'),
      authProvider: 'email',
      hasPassword: true
    });
  } catch (error) {
    console.error('Add password to Google account error:', {
      message: error instanceof Error ? error.message : 'Unknown error',
      timestamp: new Date().toISOString(),
      ip: req.ip
    });
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

/**
 * Desvincula o login Google da conta SEM deletar dados.
 *
 * Pré-requisito: o usuário precisa ter senha local (`has_password = true`),
 * caso contrário ficaria sem nenhum método de login. O frontend deve chamar
 * `addPasswordToGoogleAccount` antes de chegar aqui.
 *
 * Resposta:
 *  - 200: vínculo desfeito, `auth_provider = 'email'`.
 *  - 400 `{ code: 'PASSWORD_REQUIRED' }`: user ainda não tem senha.
 *  - 400 `{ code: 'NOT_CONNECTED' }`: conta não está ligada ao Google.
 */
export const disconnectGoogle = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const now = new Date().toISOString();
    let user;

    if (isPostgreSQL()) {
      const pool = getPool();
      const client = await pool.connect();
      try {
        const result = await client.query('SELECT * FROM users WHERE id = $1', [userId]);
        user = result.rows[0];

        if (!user) {
          sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
          return;
        }

        const isGoogleLinked = user.auth_provider === 'google' || user.password === 'google-auth';
        if (!isGoogleLinked) {
          res.status(400).json({
            error: t(req.locale, 'errors.auth.googleNotLinked'),
            code: 'NOT_CONNECTED',
          });
          return;
        }

        const hasRealPassword = !!user.has_password && user.password && user.password !== 'google-auth';
        const hasWhatsapp = parseDbBoolean(user.whatsapp_verified) && Boolean(user.whatsapp_phone);
        if (!hasRealPassword && !hasWhatsapp) {
          res.status(400).json({
            error: t(req.locale, 'errors.auth.passwordBeforeUnlinkGoogle'),
            code: 'PASSWORD_REQUIRED',
          });
          return;
        }

        if (hasRealPassword) {
          await client.query(
            `UPDATE users
             SET auth_provider = $1, updated_at = $2
             WHERE id = $3`,
            ['email', now, userId]
          );
        } else {
          const placeholderEmail = placeholderEmailForPhone(user.whatsapp_phone);
          await client.query(
            `UPDATE users
             SET email = $1, password = $2, has_password = $3, auth_provider = $4,
                 email_verified = $5, email_verification_token = NULL,
                 email_verification_expires = NULL, updated_at = $6
             WHERE id = $7`,
            [placeholderEmail, WHATSAPP_AUTH_PASSWORD, false, 'whatsapp', true, now, userId]
          );
        }
        const updated = await client.query('SELECT * FROM users WHERE id = $1', [userId]);
        user = updated.rows[0];
      } finally {
        client.release();
      }
    } else {
      const db = getDatabase();
      user = await db.get('SELECT * FROM users WHERE id = ?', [userId]);

      if (!user) {
        sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
        return;
      }

      const isGoogleLinked = user.auth_provider === 'google' || user.password === 'google-auth';
      if (!isGoogleLinked) {
        res.status(400).json({
          error: t(req.locale, 'errors.auth.googleNotLinked'),
          code: 'NOT_CONNECTED',
        });
        return;
      }

      const hasRealPassword = !!user.has_password && user.password && user.password !== 'google-auth';
      const hasWhatsapp = parseDbBoolean(user.whatsapp_verified) && Boolean(user.whatsapp_phone);
      if (!hasRealPassword && !hasWhatsapp) {
        res.status(400).json({
          error: t(req.locale, 'errors.auth.passwordBeforeUnlinkGoogle'),
          code: 'PASSWORD_REQUIRED',
        });
        return;
      }

      if (hasRealPassword) {
        await db.run(
          `UPDATE users
           SET auth_provider = ?, updated_at = ?
           WHERE id = ?`,
          ['email', now, userId]
        );
      } else {
        const placeholderEmail = placeholderEmailForPhone(user.whatsapp_phone);
        await db.run(
          `UPDATE users
           SET email = ?, password = ?, has_password = ?, auth_provider = ?,
               email_verified = ?, email_verification_token = NULL,
               email_verification_expires = NULL, updated_at = ?
           WHERE id = ?`,
          [placeholderEmail, WHATSAPP_AUTH_PASSWORD, 0, 'whatsapp', 1, now, userId]
        );
      }
      user = await db.get('SELECT * FROM users WHERE id = ?', [userId]);
    }

    const publicUser = await sessionUser(user);
    res.json({
      success: true,
      message: publicUser.authProvider === 'whatsapp'
        ? t(req.locale, 'common.messages.auth.googleUnlinkedWhatsapp')
        : t(req.locale, 'common.messages.auth.googleUnlinked'),
      authProvider: publicUser.authProvider,
      hasPassword: publicUser.hasPassword,
      user: publicUser,
    });
  } catch (error) {
    console.error('Disconnect Google error:', {
      message: error instanceof Error ? error.message : 'Unknown error',
      timestamp: new Date().toISOString(),
      ip: req.ip
    });
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

/**
 * Vincula o Google a uma conta existente de email/senha.
 *
 * Recebe um `idToken` do Google Identity Services, valida-o e, se o email
 * bater com o usuário autenticado, atualiza `auth_provider = 'google'`.
 *
 * Respostas:
 *  - 200: vinculado.
 *  - 400 `{ code: 'EMAIL_MISMATCH' }`: o idToken pertence a outro email.
 *  - 400 `{ code: 'ALREADY_LINKED' }`: conta já é Google.
 */
export const linkGoogleAccount = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const { idToken } = req.body;
    if (!idToken) {
      sendError(res, req, 400, 'ID_TOKEN_REQUIRED', 'errors.auth.googleTokenRequired');
      return;
    }

    // Verify the Google ID token
    let ticket;
    for (const clientId of supportedClientIds) {
      try {
        const googleClient = new OAuth2Client(clientId);
        ticket = await googleClient.verifyIdToken({ idToken, audience: clientId });
        break;
      } catch {
        continue;
      }
    }

    if (!ticket) {
      sendError(res, req, 400, 'INVALID_ID_TOKEN', 'errors.auth.googleTokenInvalid');
      return;
    }

    const payload = ticket.getPayload();
    if (!payload?.email) {
      sendError(res, req, 400, 'GOOGLE_EMAIL_MISSING', 'errors.auth.googleEmailMissing');
      return;
    }

    // Linking marks the email verified on this account, so Google must have
    // verified it; otherwise a WhatsApp account could adopt someone else's
    // email and later receive that person's Google sign-in.
    if (payload.email_verified !== true) {
      sendError(res, req, 400, 'GOOGLE_EMAIL_NOT_VERIFIED', 'errors.auth.googleEmailNotVerified');
      return;
    }

    const now = new Date().toISOString();
    let user;

    if (isPostgreSQL()) {
      const pool = getPool();
      const client = await pool.connect();
      try {
        const result = await client.query('SELECT * FROM users WHERE id = $1', [userId]);
        user = result.rows[0];

        if (!user) {
          sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
          return;
        }

        if (user.auth_provider === 'google') {
          sendError(res, req, 400, 'ALREADY_LINKED', 'errors.auth.googleAlreadyLinked');
          return;
        }

        const canAdoptGoogleEmail = isPlaceholderWhatsappEmail(user.email);
        if (!canAdoptGoogleEmail && user.email.toLowerCase() !== payload.email.toLowerCase()) {
          res.status(400).json({
            error: t(req.locale, 'errors.auth.googleEmailMismatch', {
              googleEmail: payload.email,
              accountEmail: user.email,
            }),
            code: 'EMAIL_MISMATCH',
          });
          return;
        }

        if (canAdoptGoogleEmail) {
          const taken = await client.query(
            'SELECT id FROM users WHERE LOWER(email) = LOWER($1) AND id != $2',
            [payload.email, userId]
          );
          if (taken.rows.length > 0) {
            res.status(409).json({
              error: t(req.locale, 'errors.auth.googleEmailTaken'),
              code: 'EMAIL_TAKEN',
            });
            return;
          }
          await client.query(
            `UPDATE users SET email = $1, auth_provider = $2, email_verified = $3, updated_at = $4 WHERE id = $5`,
            [payload.email, 'google', true, now, userId]
          );
        } else {
          await client.query(
            `UPDATE users SET auth_provider = $1, email_verified = $2, updated_at = $3 WHERE id = $4`,
            ['google', true, now, userId]
          );
        }

        const updated = await client.query('SELECT * FROM users WHERE id = $1', [userId]);
        user = updated.rows[0];
      } finally {
        client.release();
      }
    } else {
      const db = getDatabase();
      user = await db.get('SELECT * FROM users WHERE id = ?', [userId]);

      if (!user) {
        sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
        return;
      }

      if (user.auth_provider === 'google') {
        sendError(res, req, 400, 'ALREADY_LINKED', 'errors.auth.googleAlreadyLinked');
        return;
      }

      const canAdoptGoogleEmail = isPlaceholderWhatsappEmail(user.email);
      if (!canAdoptGoogleEmail && user.email.toLowerCase() !== payload.email.toLowerCase()) {
        res.status(400).json({
          error: t(req.locale, 'errors.auth.googleEmailMismatch', {
              googleEmail: payload.email,
              accountEmail: user.email,
            }),
          code: 'EMAIL_MISMATCH',
        });
        return;
      }

      if (canAdoptGoogleEmail) {
        const taken = await db.get(
          'SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND id != ?',
          [payload.email, userId]
        );
        if (taken) {
          res.status(409).json({
            error: t(req.locale, 'errors.auth.googleEmailTaken'),
            code: 'EMAIL_TAKEN',
          });
          return;
        }
        await db.run(
          `UPDATE users SET email = ?, auth_provider = ?, email_verified = ?, updated_at = ? WHERE id = ?`,
          [payload.email, 'google', 1, now, userId]
        );
      } else {
        await db.run(
          `UPDATE users SET auth_provider = ?, email_verified = ?, updated_at = ? WHERE id = ?`,
          ['google', 1, now, userId]
        );
      }

      user = await db.get('SELECT * FROM users WHERE id = ?', [userId]);
    }

    res.json({
      success: true,
      message: t(req.locale, 'common.messages.auth.googleLinked'),
      authProvider: 'google',
      user: await sessionUser(user),
    });
  } catch (error) {
    console.error('Link Google error:', {
      message: error instanceof Error ? error.message : 'Unknown error',
      timestamp: new Date().toISOString(),
      ip: req.ip
    });
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

/**
 * Adds a real email + password to a WhatsApp-only account so the user can
 * later disconnect WhatsApp without losing access.
 */
export const addEmailToWhatsappAccount = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!email || !password) {
      sendError(res, req, 400, 'FIELDS_REQUIRED', 'errors.auth.emailAndPasswordRequired');
      return;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      sendError(res, req, 400, 'INVALID_EMAIL', 'errors.auth.invalidEmailFormat');
      return;
    }

    const passwordValidation = validatePasswordStrength(password, [email], 2, req.locale);
    if (!passwordValidation.isValid) {
      res.status(400).json({
        error: passwordValidation.message,
        code: passwordValidation.code,
        feedback: passwordValidation.feedback,
      });
      return;
    }

    const now = new Date().toISOString();
    const hashedPassword = await bcrypt.hash(password, 10);
    const verificationToken = generateSecureToken();
    const tokenExpires = getTokenExpiration(24);
    const devCode = generateOtpFromToken(verificationToken);
    let user;

    if (isPostgreSQL()) {
      const pool = getPool();
      const client = await pool.connect();
      try {
        const result = await client.query('SELECT * FROM users WHERE id = $1', [userId]);
        user = result.rows[0];
        if (!user) {
          sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
          return;
        }
        if (user.auth_provider !== 'whatsapp') {
          sendError(res, req, 400, 'EMAIL_ALREADY_SET', 'errors.auth.accountHasEmail');
          return;
        }
        if (hasRealUserEmail(user.email)) {
          sendError(res, req, 400, 'EMAIL_ALREADY_SET', 'errors.auth.accountHasEmail');
          return;
        }
        const taken = await client.query(
          'SELECT id FROM users WHERE LOWER(email) = LOWER($1) AND id != $2',
          [email, userId]
        );
        if (taken.rows.length > 0) {
          sendError(res, req, 409, 'EMAIL_TAKEN', 'errors.auth.emailInUse');
          return;
        }
        await client.query(
          `UPDATE users
           SET pending_email = $1, password = $2, has_password = $3, email_verified = $4,
               email_verification_token = $5, email_verification_expires = $6, updated_at = $7
           WHERE id = $8`,
          [email, hashedPassword, false, false, verificationToken, tokenExpires, now, userId]
        );
        const updated = await client.query('SELECT * FROM users WHERE id = $1', [userId]);
        user = updated.rows[0];
      } finally {
        client.release();
      }
    } else {
      const db = getDatabase();
      user = await db.get('SELECT * FROM users WHERE id = ?', [userId]);
      if (!user) {
        sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
        return;
      }
      if (user.auth_provider !== 'whatsapp') {
        sendError(res, req, 400, 'EMAIL_ALREADY_SET', 'errors.auth.accountHasEmail');
        return;
      }
      if (hasRealUserEmail(user.email)) {
        sendError(res, req, 400, 'EMAIL_ALREADY_SET', 'errors.auth.accountHasEmail');
        return;
      }
      const taken = await db.get(
        'SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND id != ?',
        [email, userId]
      );
      if (taken) {
        sendError(res, req, 409, 'EMAIL_TAKEN', 'errors.auth.emailInUse');
        return;
      }
      await db.run(
        `UPDATE users
         SET pending_email = ?, password = ?, has_password = ?, email_verified = ?,
             email_verification_token = ?, email_verification_expires = ?, updated_at = ?
         WHERE id = ?`,
        [email, hashedPassword, 0, 0, verificationToken, tokenExpires, now, userId]
      );
      user = await db.get('SELECT * FROM users WHERE id = ?', [userId]);
    }

    try {
      await sendVerificationEmail(email, user.name, verificationToken, req.locale);
    } catch (emailError) {
      console.error('Failed to send add-email verification:', emailError);
    }

    const localOtpBypass = allowLocalOtpBypass();
    if (localOtpBypass) {
      console.warn(`[auth] Local email OTP for ${email}: ${devCode}`);
    }

    res.json({
      success: true,
      pendingVerification: true,
      message: t(req.locale, 'common.messages.auth.emailCodeSent'),
      user: await sessionUser(user),
      ...(localOtpBypass ? { delivery: 'local', devCode } : {}),
    });
  } catch (error) {
    console.error('Add email to WhatsApp account error:', {
      message: error instanceof Error ? error.message : 'Unknown error',
      timestamp: new Date().toISOString(),
    });
    sendError(res, req, 500, 'INTERNAL', 'errors.auth.addEmailFailed');
  }
};

/**
 * Confirms the email a WhatsApp account asked to add. The address waits in
 * `pending_email` until now, and only the account that asked can confirm it:
 * otherwise someone could add a victim's email to their own account and have
 * the victim's "confirm your email" code (entered on the public verify page)
 * attach that email, and the victim, to the attacker's account.
 * Corpo: { code }
 */
export const verifyAddedEmail = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const normalizedCode = String(req.body?.code ?? '').replace(/\D/g, '').slice(0, 6);
    const invalid = () => sendError(res, req, 400, 'INVALID_CODE', 'errors.auth.codeInvalidOrExpired');
    if (normalizedCode.length !== 6) {
      invalid();
      return;
    }

    const pg = isPostgreSQL();
    const get = async (sql: string, params: unknown[]): Promise<any> => {
      if (!pg) return getDatabase().get(sql, params);
      let i = 0;
      return (await getPool().query(sql.replace(/\?/g, () => `$${++i}`), params)).rows[0];
    };
    const run = async (sql: string, params: unknown[]): Promise<void> => {
      if (!pg) {
        await getDatabase().run(sql, params);
        return;
      }
      let i = 0;
      await getPool().query(sql.replace(/\?/g, () => `$${++i}`), params);
    };

    const user = await get('SELECT * FROM users WHERE id = ?', [userId]);
    if (!user?.pending_email || !user.email_verification_token) {
      invalid();
      return;
    }
    if (user.email_verification_expires && new Date(user.email_verification_expires) < new Date()) {
      invalid();
      return;
    }
    if (generateOtpFromToken(user.email_verification_token) !== normalizedCode) {
      invalid();
      return;
    }

    const taken = await get('SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND id != ?', [
      user.pending_email,
      userId,
    ]);
    if (taken) {
      sendError(res, req, 409, 'EMAIL_TAKEN', 'errors.auth.emailInUse');
      return;
    }

    await run(
      `UPDATE users
       SET email = ?, pending_email = NULL, has_password = ?, email_verified = ?,
           email_verification_token = NULL, email_verification_expires = NULL, updated_at = ?
       WHERE id = ?`,
      [user.pending_email, true, true, new Date().toISOString(), userId]
    );
    const updated = await get('SELECT * FROM users WHERE id = ?', [userId]);

    // The session's token carries the email, so hand back a fresh one.
    const token = generateToken(updated);
    res.json({ success: true, token, user: await sessionUser(updated) });
  } catch (error) {
    console.error('Verify added email error:', {
      message: error instanceof Error ? error.message : 'Unknown error',
      timestamp: new Date().toISOString(),
    });
    sendError(res, req, 500, 'INTERNAL', 'errors.auth.confirmEmailFailed');
  }
};

/**
 * Removes email/Google login from an account that still has WhatsApp.
 * The user stays on WhatsApp-only login.
 */
export const disconnectEmailLogin = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const now = new Date().toISOString();
    let user;

    if (isPostgreSQL()) {
      const pool = getPool();
      const client = await pool.connect();
      try {
        const result = await client.query('SELECT * FROM users WHERE id = $1', [userId]);
        user = result.rows[0];
        if (!user) {
          sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
          return;
        }
        if (!parseDbBoolean(user.whatsapp_verified) || !user.whatsapp_phone) {
          res.status(400).json({
            error: t(req.locale, 'errors.auth.whatsappRequiredToRemoveEmail'),
            code: 'WHATSAPP_REQUIRED',
          });
          return;
        }
        if (user.auth_provider === 'google' || user.password === 'google-auth') {
          res.status(400).json({
            error: t(req.locale, 'errors.auth.unlinkGoogleBeforeRemovingEmail'),
            code: 'GOOGLE_LINKED',
          });
          return;
        }
        if (!hasRealUserEmail(user.email)) {
          sendError(res, req, 400, 'NO_EMAIL', 'errors.auth.noEmailToDisconnect');
          return;
        }

        const placeholderEmail = placeholderEmailForPhone(user.whatsapp_phone);
        await client.query(
          `UPDATE users
           SET email = $1, password = $2, has_password = $3, auth_provider = $4,
               email_verified = $5, email_verification_token = NULL,
               email_verification_expires = NULL, updated_at = $6
           WHERE id = $7`,
          [placeholderEmail, WHATSAPP_AUTH_PASSWORD, false, 'whatsapp', true, now, userId]
        );
        const updated = await client.query('SELECT * FROM users WHERE id = $1', [userId]);
        user = updated.rows[0];
      } finally {
        client.release();
      }
    } else {
      const db = getDatabase();
      user = await db.get('SELECT * FROM users WHERE id = ?', [userId]);
      if (!user) {
        sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
        return;
      }
      if (!parseDbBoolean(user.whatsapp_verified) || !user.whatsapp_phone) {
        res.status(400).json({
          error: t(req.locale, 'errors.auth.whatsappRequiredToRemoveEmail'),
          code: 'WHATSAPP_REQUIRED',
        });
        return;
      }
      if (user.auth_provider === 'google' || user.password === 'google-auth') {
        res.status(400).json({
          error: t(req.locale, 'errors.auth.unlinkGoogleBeforeRemovingEmail'),
          code: 'GOOGLE_LINKED',
        });
        return;
      }
      if (!hasRealUserEmail(user.email)) {
        sendError(res, req, 400, 'NO_EMAIL', 'errors.auth.noEmailToDisconnect');
        return;
      }

      const placeholderEmail = placeholderEmailForPhone(user.whatsapp_phone);
      await db.run(
        `UPDATE users
         SET email = ?, password = ?, has_password = ?, auth_provider = ?,
             email_verified = ?, email_verification_token = NULL,
             email_verification_expires = NULL, updated_at = ?
         WHERE id = ?`,
        [placeholderEmail, WHATSAPP_AUTH_PASSWORD, 0, 'whatsapp', 1, now, userId]
      );
      user = await db.get('SELECT * FROM users WHERE id = ?', [userId]);
    }

    res.json({
      success: true,
      message: t(req.locale, 'common.messages.auth.emailDisconnected'),
      user: await sessionUser(user),
    });
  } catch (error) {
    console.error('Disconnect email login error:', {
      message: error instanceof Error ? error.message : 'Unknown error',
      timestamp: new Date().toISOString(),
    });
    sendError(res, req, 500, 'INTERNAL', 'errors.auth.disconnectEmailFailed');
  }
};
