import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';
import { authenticateToken } from '../middleware/auth';
import { getDatabase, getPool, isPostgreSQL } from '../database';
import { withSqliteTransaction } from '../database/sqliteWrites';
import { sendEmailChangeConfirmation } from '../services/emailService';
import { sendVerificationCode } from '../services/whatsappService';
import { validatePasswordStrength } from '../utils/passwordValidator';
import { cancelSubscriptionForDeletion } from '../services/stripeService';
import { hasRealUserEmail, toPublicUser } from '../controllers/authController';
import {
  getDailySummarySettings,
  parseDailySummaryTime,
  updateDailySummarySettings,
} from '../services/dailySummaryService';
import {
  getWeeklyPlanningSettings,
  parseWeeklyPlanningTime,
  updateWeeklyPlanningSettings,
} from '../services/weeklyPlanningService';
import { isProUser } from '../services/planService';
import { isLocale } from '../i18n/locale';
import { saveUserLocale } from '../i18n/userLocale';
import { sendError } from '../i18n/http';
import { revokeGoogleCalendarAccess } from '../controllers/googleCalendarController';
import { lockCalendarConnection } from '../services/googleCalendar/store';
import { emitTaskEvent } from '../services/taskInsert';
import { t, type TranslationKey, type TranslationVars } from '../i18n';

// Helper to generate secure token
const generateSecureToken = (): string => {
  return crypto.randomBytes(32).toString('hex');
};

const generateWhatsappLinkCode = (): string =>
  Math.floor(100000 + Math.random() * 900000).toString();

const normalizeWhatsappPhone = (input: string): string => {
  const digits = input.replace(/\D/g, '');
  return digits ? `+${digits}` : '';
};

// Helper to get token expiration
const getTokenExpiration = (hours: number): string => {
  const date = new Date();
  date.setHours(date.getHours() + hours);
  return date.toISOString();
};

const router = Router();

// Constants for validation
const MAX_FILE_SIZE = 4 * 1024 * 1024; // 4MB
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_MEMORY_TEXT_LENGTH = 4000;

// Helper to validate base64 image
const validateBase64Image = (
  base64String: string,
): { valid: boolean; code?: string; key?: TranslationKey; vars?: TranslationVars } => {
  // Check if it's a valid data URL
  const matches = base64String.match(/^data:(image\/\w+);base64,(.+)$/);
  
  if (!matches) {
    return { valid: false, code: 'INVALID_IMAGE', key: 'errors.account.invalidImageFormat' };
  }

  const mimeType = matches[1];
  const base64Data = matches[2];

  // Check mime type
  if (!ALLOWED_TYPES.includes(mimeType)) {
    return { valid: false, code: 'INVALID_IMAGE_TYPE', key: 'errors.account.imageTypeNotAllowed' };
  }

  // Check file size (base64 is ~33% larger than binary)
  const estimatedSize = (base64Data.length * 3) / 4;
  if (estimatedSize > MAX_FILE_SIZE) {
    return {
      valid: false,
      code: 'IMAGE_TOO_LARGE',
      key: 'errors.account.imageTooLarge',
      vars: { max: '4MB' },
    };
  }

  return { valid: true };
};

/**
 * POST /api/users/avatar
 * Upload user avatar (base64)
 */
router.post('/avatar', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const { avatar } = req.body;

    if (!avatar) {
      sendError(res, req, 400, 'AVATAR_REQUIRED', 'errors.account.avatarRequired');
      return;
    }

    // Validate the image
    const validation = validateBase64Image(avatar);
    if (!validation.valid) {
      sendError(
        res,
        req,
        400,
        validation.code ?? 'INVALID_IMAGE',
        validation.key ?? 'errors.account.invalidImageFormat',
        validation.vars,
      );
      return;
    }

    const now = new Date().toISOString();

    if (isPostgreSQL()) {
      const pool = getPool();
      await pool.query(
        'UPDATE users SET avatar = $1, avatar_explicitly_removed = FALSE, updated_at = $2 WHERE id = $3',
        [avatar, now, userId]
      );
    } else {
      const db = getDatabase();
      await db.run(
        'UPDATE users SET avatar = ?, avatar_explicitly_removed = 0, updated_at = ? WHERE id = ?',
        [avatar, now, userId]
      );
    }

    res.json({ 
      success: true, 
      message: t(req.locale, 'common.messages.account.avatarUpdated'),
      avatar 
    });
  } catch (error) {
    console.error('Error uploading avatar:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.account.avatarUpdateFailed');
  }
});

/**
 * DELETE /api/users/avatar
 * Remove user avatar
 */
router.delete('/avatar', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const now = new Date().toISOString();

    if (isPostgreSQL()) {
      const pool = getPool();
      await pool.query(
        'UPDATE users SET avatar = NULL, avatar_explicitly_removed = TRUE, updated_at = $1 WHERE id = $2',
        [now, userId]
      );
    } else {
      const db = getDatabase();
      await db.run(
        'UPDATE users SET avatar = NULL, avatar_explicitly_removed = 1, updated_at = ? WHERE id = ?',
        [now, userId]
      );
    }

    res.json({ 
      success: true, 
      message: t(req.locale, 'common.messages.account.avatarRemoved') 
    });
  } catch (error) {
    console.error('Error removing avatar:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.account.avatarRemoveFailed');
  }
});

/**
 * PUT /api/users/profile
 * Update user profile (name, preferred_name)
 */
router.put('/profile', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const { name, preferred_name } = req.body;

    if (name !== undefined && name.trim().length === 0) {
      sendError(res, req, 400, 'NAME_REQUIRED', 'errors.account.nameRequired');
      return;
    }

    const now = new Date().toISOString();
    const updates: Record<string, string> = { updated_at: now };
    if (name !== undefined) updates.name = name.trim();
    if (preferred_name !== undefined) updates.preferred_name = preferred_name.trim() || null as unknown as string;

    if (isPostgreSQL()) {
      const pool = getPool();
      const setClauses = Object.keys(updates)
        .filter((k) => k !== 'updated_at')
        .map((k, i) => `${k} = $${i + 1}`)
        .concat(`updated_at = $${Object.keys(updates).length}`)
        .join(', ');
      const values = [
        ...Object.entries(updates).filter(([k]) => k !== 'updated_at').map(([, v]) => v),
        now,
        userId,
      ];
      await pool.query(
        `UPDATE users SET ${setClauses} WHERE id = $${values.length}`,
        values,
      );
    } else {
      const db = getDatabase();
      const setClauses = Object.keys(updates)
        .filter((k) => k !== 'updated_at')
        .map((k) => `${k} = ?`)
        .concat('updated_at = ?')
        .join(', ');
      const values = [
        ...Object.entries(updates).filter(([k]) => k !== 'updated_at').map(([, v]) => v),
        now,
        userId,
      ];
      await db.run(`UPDATE users SET ${setClauses} WHERE id = ?`, values);
    }

    res.json({ 
      success: true, 
      message: t(req.locale, 'common.messages.account.profileUpdated'),
      ...(name !== undefined && { name: name.trim() }),
      ...(preferred_name !== undefined && { preferred_name: preferred_name.trim() || null }),
    });
  } catch (error) {
    console.error('Error updating profile:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.account.profileUpdateFailed');
  }
});

/**
 * PUT /api/users/email
 * Update user email (requires current password and re-verification)
 */
router.put('/email', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const { newEmail, currentPassword } = req.body;

    if (!newEmail || !currentPassword) {
      sendError(res, req, 400, 'FIELDS_REQUIRED', 'errors.account.newEmailAndPasswordRequired');
      return;
    }

    // Validate email format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(newEmail)) {
      sendError(res, req, 400, 'INVALID_EMAIL', 'errors.auth.invalidEmailFormat');
      return;
    }

    const now = new Date().toISOString();
    const verificationToken = generateSecureToken();
    const tokenExpires = getTokenExpiration(24);
    let user;

    if (isPostgreSQL()) {
      const pool = getPool();
      const client = await pool.connect();
      try {
        // Get current user
        const userResult = await client.query('SELECT * FROM users WHERE id = $1', [userId]);
        user = userResult.rows[0];

        if (!user) {
          sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
          return;
        }

        // Check if user is Google-only
        if (user.auth_provider === 'google' || user.password === 'google-auth') {
          sendError(res, req, 400, 'GOOGLE_ACCOUNT', 'errors.account.googleCannotChangeEmail');
          return;
        }

        // Verify current password
        const isValidPassword = await bcrypt.compare(currentPassword, user.password);
        if (!isValidPassword) {
          sendError(res, req, 401, 'WRONG_PASSWORD', 'errors.account.wrongCurrentPassword');
          return;
        }

        // Check if new email is already in use
        const existingResult = await client.query('SELECT id FROM users WHERE email = $1 AND id != $2', [newEmail, userId]);
        if (existingResult.rows.length > 0) {
          sendError(res, req, 400, 'EMAIL_TAKEN', 'errors.auth.emailInUse');
          return;
        }

        // Store new email pending verification
        // We'll use a temporary approach: store in verification fields
        await client.query(
          `UPDATE users 
           SET email_verification_token = $1, email_verification_expires = $2, updated_at = $3
           WHERE id = $4`,
          [`${verificationToken}:${newEmail}`, tokenExpires, now, userId]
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

      // Check if user is Google-only
      if (user.auth_provider === 'google' || user.password === 'google-auth') {
        sendError(res, req, 400, 'GOOGLE_ACCOUNT', 'errors.account.googleCannotChangeEmail');
        return;
      }

      // Verify current password
      const isValidPassword = await bcrypt.compare(currentPassword, user.password);
      if (!isValidPassword) {
        sendError(res, req, 401, 'WRONG_PASSWORD', 'errors.account.wrongCurrentPassword');
        return;
      }

      // Check if new email is already in use
      const existingUser = await db.get('SELECT id FROM users WHERE email = ? AND id != ?', [newEmail, userId]);
      if (existingUser) {
        sendError(res, req, 400, 'EMAIL_TAKEN', 'errors.auth.emailInUse');
        return;
      }

      // Store new email pending verification
      await db.run(
        `UPDATE users 
         SET email_verification_token = ?, email_verification_expires = ?, updated_at = ?
         WHERE id = ?`,
        [`${verificationToken}:${newEmail}`, tokenExpires, now, userId]
      );
    }

    // Send verification email to new address
    try {
      await sendEmailChangeConfirmation(newEmail, user.name, verificationToken, req.locale);
    } catch (emailError) {
      console.error('Failed to send email change confirmation:', emailError);
      sendError(res, req, 500, 'SEND_EMAIL_FAILED', 'errors.account.confirmationEmailFailed');
      return;
    }

    res.json({ 
      success: true, 
      message: t(req.locale, 'common.messages.account.confirmationEmailSent') 
    });
  } catch (error) {
    console.error('Error updating email:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.account.emailUpdateFailed');
  }
});

/**
 * PUT /api/users/password
 * Update user password (requires current password)
 */
router.put('/password', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
      sendError(res, req, 400, 'FIELDS_REQUIRED', 'errors.account.passwordsRequired');
      return;
    }

    // Validate password strength
    const passwordValidation = validatePasswordStrength(newPassword, [], 2, req.locale);
    if (!passwordValidation.isValid) {
      res.status(400).json({ 
        error: passwordValidation.message,
        code: passwordValidation.code,
        feedback: passwordValidation.feedback,
      });
      return;
    }

    const now = new Date().toISOString();
    let user;

    if (isPostgreSQL()) {
      const pool = getPool();
      const client = await pool.connect();
      try {
        // Get current user
        const userResult = await client.query('SELECT * FROM users WHERE id = $1', [userId]);
        user = userResult.rows[0];

        if (!user) {
          sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
          return;
        }

        // Check if user is Google-only
        if (user.auth_provider === 'google' || user.password === 'google-auth') {
          sendError(res, req, 400, 'GOOGLE_ACCOUNT', 'errors.account.googleCannotChangePassword');
          return;
        }

        // Verify current password
        const isValidPassword = await bcrypt.compare(currentPassword, user.password);
        if (!isValidPassword) {
          sendError(res, req, 401, 'WRONG_PASSWORD', 'errors.account.wrongCurrentPassword');
          return;
        }

        // Hash and update new password
        const hashedPassword = await bcrypt.hash(newPassword, 10);
        await client.query(
          'UPDATE users SET password = $1, updated_at = $2 WHERE id = $3',
          [hashedPassword, now, userId]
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

      // Check if user is Google-only
      if (user.auth_provider === 'google' || user.password === 'google-auth') {
        sendError(res, req, 400, 'GOOGLE_ACCOUNT', 'errors.account.googleCannotChangePassword');
        return;
      }

      // Verify current password
      const isValidPassword = await bcrypt.compare(currentPassword, user.password);
      if (!isValidPassword) {
        sendError(res, req, 401, 'WRONG_PASSWORD', 'errors.account.wrongCurrentPassword');
        return;
      }

      // Hash and update new password
      const hashedPassword = await bcrypt.hash(newPassword, 10);
      await db.run(
        'UPDATE users SET password = ?, updated_at = ? WHERE id = ?',
        [hashedPassword, now, userId]
      );
    }

    res.json({ 
      success: true, 
      message: t(req.locale, 'common.messages.account.passwordUpdated') 
    });
  } catch (error) {
    console.error('Error updating password:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.account.passwordUpdateFailed');
  }
});

/**
 * GET /api/users/whatsapp-link
 * Returns WhatsApp link status for authenticated user.
 */
router.get('/whatsapp-link', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    let user:
      | {
          whatsapp_phone?: string | null;
          pending_whatsapp_phone?: string | null;
          whatsapp_verified?: boolean | number | null;
          whatsapp_link_code?: string | null;
          whatsapp_link_code_expires_at?: string | null;
        }
      | undefined;

    if (isPostgreSQL()) {
      const pool = getPool();
      const result = await pool.query(
        `SELECT whatsapp_phone, pending_whatsapp_phone, whatsapp_verified, whatsapp_link_code,
                whatsapp_link_code_expires_at
         FROM users
         WHERE id = $1`,
        [userId]
      );
      user = result.rows[0];
    } else {
      const db = getDatabase();
      user = await db.get(
        `SELECT whatsapp_phone, pending_whatsapp_phone, whatsapp_verified, whatsapp_link_code,
                whatsapp_link_code_expires_at
         FROM users
         WHERE id = ?`,
        [userId]
      );
    }

    if (!user) {
      sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
      return;
    }

    const linkedPhone =
      typeof user.whatsapp_phone === 'string' && user.whatsapp_phone.trim()
        ? user.whatsapp_phone.trim()
        : null;
    const pendingPhone =
      typeof user.pending_whatsapp_phone === 'string' && user.pending_whatsapp_phone.trim()
        ? user.pending_whatsapp_phone.trim()
        : null;
    const hasPendingCode = Boolean(user.whatsapp_link_code);
    // While a new number awaits its code, report it like before (not linked yet).
    const showingPending = Boolean(pendingPhone && hasPendingCode);
    const phone = showingPending ? pendingPhone : linkedPhone;
    const linked = !showingPending && Boolean(user.whatsapp_verified);
    const expiresAtRaw = user.whatsapp_link_code_expires_at || null;
    const expiresAtDate = expiresAtRaw ? new Date(expiresAtRaw) : null;
    const hasValidExpiry =
      !!expiresAtDate &&
      !Number.isNaN(expiresAtDate.getTime()) &&
      expiresAtDate.getTime() > Date.now();
    const awaitingCode = Boolean(phone && !linked && hasPendingCode && hasValidExpiry);

    res.json({
      phone,
      linked,
      awaitingCode,
      linkCodeExpiresAt: awaitingCode && expiresAtDate ? expiresAtDate.toISOString() : null,
    });
  } catch (error) {
    console.error('Error fetching WhatsApp link status:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.account.whatsappLinkStatusFailed');
  }
});

/**
 * POST /api/users/whatsapp-promo/impression
 * Resolves the WhatsApp promo placement and records its first impression.
 */
router.post('/whatsapp-promo/impression', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    let user:
      | {
          whatsapp_verified?: boolean | number | null;
          whatsapp_promo_seen_at?: string | null;
          whatsapp_promo_dismissed_at?: string | null;
        }
      | undefined;

    if (isPostgreSQL()) {
      const pool = getPool();
      const result = await pool.query(
        `SELECT whatsapp_verified, whatsapp_promo_seen_at, whatsapp_promo_dismissed_at
         FROM users
         WHERE id = $1`,
        [userId]
      );
      user = result.rows[0];
    } else {
      const db = getDatabase();
      user = await db.get(
        `SELECT whatsapp_verified, whatsapp_promo_seen_at, whatsapp_promo_dismissed_at
         FROM users
         WHERE id = ?`,
        [userId]
      );
    }

    if (!user) {
      sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
      return;
    }

    // Tarefas pelo WhatsApp are Pro: no promo for Grátis (and no impression recorded).
    if (!(await isProUser(userId))) {
      res.json({ placement: 'hidden' });
      return;
    }

    const linked = Boolean(user.whatsapp_verified);
    const hasSeenPromo = Boolean(user.whatsapp_promo_seen_at);
    const hasDismissedPromo = Boolean(user.whatsapp_promo_dismissed_at);
    const now = new Date().toISOString();

    if (linked || hasDismissedPromo) {
      if (!hasSeenPromo) {
        if (isPostgreSQL()) {
          await getPool().query(
            `UPDATE users
             SET whatsapp_promo_seen_at = COALESCE(whatsapp_promo_seen_at, $1)
             WHERE id = $2`,
            [now, userId]
          );
        } else {
          await getDatabase().run(
            `UPDATE users
             SET whatsapp_promo_seen_at = COALESCE(whatsapp_promo_seen_at, ?)
             WHERE id = ?`,
            [now, userId]
          );
        }
      }

      res.json({ placement: 'hidden' });
      return;
    }

    if (hasSeenPromo) {
      res.json({ placement: 'floating' });
      return;
    }

    let claimedFirstImpression = false;
    if (isPostgreSQL()) {
      const result = await getPool().query(
        `UPDATE users
         SET whatsapp_promo_seen_at = $1
         WHERE id = $2 AND whatsapp_promo_seen_at IS NULL
         RETURNING id`,
        [now, userId]
      );
      claimedFirstImpression = result.rowCount === 1;
    } else {
      const result = await getDatabase().run(
        `UPDATE users
         SET whatsapp_promo_seen_at = ?
         WHERE id = ? AND whatsapp_promo_seen_at IS NULL`,
        [now, userId]
      );
      claimedFirstImpression = result.changes === 1;
    }

    res.json({ placement: claimedFirstImpression ? 'modal' : 'floating' });
  } catch (error) {
    console.error('Error resolving WhatsApp promo placement:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.account.whatsappPromoFailed');
  }
});

/**
 * POST /api/users/whatsapp-promo/dismiss
 * Permanently dismisses the floating WhatsApp promo for the current user.
 */
router.post('/whatsapp-promo/dismiss', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const now = new Date().toISOString();
    if (isPostgreSQL()) {
      await getPool().query(
        `UPDATE users
         SET whatsapp_promo_dismissed_at = COALESCE(whatsapp_promo_dismissed_at, $1)
         WHERE id = $2`,
        [now, userId]
      );
    } else {
      await getDatabase().run(
        `UPDATE users
         SET whatsapp_promo_dismissed_at = COALESCE(whatsapp_promo_dismissed_at, ?)
         WHERE id = ?`,
        [now, userId]
      );
    }

    res.json({ success: true });
  } catch (error) {
    console.error('Error dismissing WhatsApp promo:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.account.whatsappPromoDismissFailed');
  }
});

/**
 * POST /api/users/whatsapp-link/request
 * Generates verification code and sends it via WhatsApp.
 */
router.post('/whatsapp-link/request', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }
    const phone = typeof req.body?.phone === 'string' ? req.body.phone : '';
    const normalizedPhone = normalizeWhatsappPhone(phone);

    if (!normalizedPhone || normalizedPhone.length < 12) {
      sendError(res, req, 400, 'INVALID_PHONE', 'errors.account.invalidWhatsappNumber');
      return;
    }

    const linkCode = generateWhatsappLinkCode();
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    // The number waits in pending_whatsapp_phone (not unique) until the code is
    // confirmed, so a request never touches another account's link or pending
    // code. Only a number someone already verified is refused here.
    const pg = isPostgreSQL();
    const verifiedElsewhere = pg
      ? (
          await getPool().query(
            'SELECT id FROM users WHERE whatsapp_phone = $1 AND whatsapp_verified = TRUE AND id != $2',
            [normalizedPhone, userId]
          )
        ).rows[0]
      : await getDatabase().get(
          'SELECT id FROM users WHERE whatsapp_phone = ? AND whatsapp_verified = 1 AND id != ?',
          [normalizedPhone, userId]
        );
    if (verifiedElsewhere) {
      sendError(res, req, 409, 'PHONE_TAKEN', 'errors.account.whatsappNumberTaken');
      return;
    }

    if (pg) {
      await getPool().query(
        `UPDATE users
         SET pending_whatsapp_phone = $1, whatsapp_link_code = $2,
             whatsapp_link_code_expires_at = $3, updated_at = $4
         WHERE id = $5`,
        [normalizedPhone, linkCode, expiresAt, now, userId]
      );
    } else {
      await getDatabase().run(
        `UPDATE users
         SET pending_whatsapp_phone = ?, whatsapp_link_code = ?,
             whatsapp_link_code_expires_at = ?, updated_at = ?
         WHERE id = ?`,
        [normalizedPhone, linkCode, expiresAt, now, userId]
      );
    }

    await sendVerificationCode(normalizedPhone, linkCode, req.locale);

    res.json({
      success: true,
      message: t(req.locale, 'common.messages.account.whatsappCodeSent'),
      expiresAt,
      phone: normalizedPhone,
    });
  } catch (error) {
    console.error('Error requesting WhatsApp link:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.account.whatsappLinkRequestFailed');
  }
});

/**
 * POST /api/users/whatsapp-link/verify
 * Verifies code and marks whatsapp as linked.
 */
router.post('/whatsapp-link/verify', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }
    const providedCode = String(req.body?.code || '').replace(/\D/g, '').slice(0, 6);
    if (providedCode.length !== 6) {
      sendError(res, req, 400, 'INVALID_CODE', 'errors.account.invalidCode');
      return;
    }

    let user: any;
    const now = new Date().toISOString();

    if (isPostgreSQL()) {
      const pool = getPool();
      const result = await pool.query(
        `SELECT id, whatsapp_phone, pending_whatsapp_phone, whatsapp_verified,
                whatsapp_link_code, whatsapp_link_code_expires_at
         FROM users
         WHERE id = $1`,
        [userId]
      );
      user = result.rows[0];
    } else {
      const db = getDatabase();
      user = await db.get(
        `SELECT id, whatsapp_phone, pending_whatsapp_phone, whatsapp_verified,
                whatsapp_link_code, whatsapp_link_code_expires_at
         FROM users
         WHERE id = ?`,
        [userId]
      );
    }

    if (!user) {
      sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
      return;
    }

    // Rows from before pending_whatsapp_phone kept the pending number in
    // whatsapp_phone (unverified).
    const pendingPhone: string | null =
      user.pending_whatsapp_phone || (!user.whatsapp_verified ? user.whatsapp_phone : null) || null;

    if (!pendingPhone || !user.whatsapp_link_code || !user.whatsapp_link_code_expires_at) {
      sendError(res, req, 400, 'NO_PENDING_LINK', 'errors.account.noPendingWhatsappLink');
      return;
    }

    const expiresAt = new Date(user.whatsapp_link_code_expires_at);
    if (Number.isNaN(expiresAt.getTime()) || expiresAt < new Date()) {
      sendError(res, req, 400, 'CODE_EXPIRED', 'errors.account.codeExpired');
      return;
    }

    if (providedCode !== String(user.whatsapp_link_code)) {
      sendError(res, req, 400, 'INVALID_CODE', 'errors.account.invalidCode');
      return;
    }

    // Ownership is proven now: free the number from any account that only
    // saved it unverified (legacy rows), then make it this account's link.
    try {
      if (isPostgreSQL()) {
        const pool = getPool();
        await pool.query(
          `UPDATE users
           SET whatsapp_phone = NULL, updated_at = $1
           WHERE whatsapp_phone = $2 AND id != $3
             AND (whatsapp_verified IS NULL OR whatsapp_verified = FALSE)`,
          [now, pendingPhone, userId]
        );
        await pool.query(
          `UPDATE users
           SET whatsapp_phone = $1, whatsapp_verified = $2, pending_whatsapp_phone = NULL,
               whatsapp_link_code = NULL, whatsapp_link_code_expires_at = NULL, updated_at = $3
           WHERE id = $4`,
          [pendingPhone, true, now, userId]
        );
      } else {
        const db = getDatabase();
        await db.run(
          `UPDATE users
           SET whatsapp_phone = NULL, updated_at = ?
           WHERE whatsapp_phone = ? AND id != ?
             AND (whatsapp_verified IS NULL OR whatsapp_verified = 0)`,
          [now, pendingPhone, userId]
        );
        await db.run(
          `UPDATE users
           SET whatsapp_phone = ?, whatsapp_verified = ?, pending_whatsapp_phone = NULL,
               whatsapp_link_code = NULL, whatsapp_link_code_expires_at = NULL, updated_at = ?
           WHERE id = ?`,
          [pendingPhone, 1, now, userId]
        );
      }
    } catch (error: any) {
      const errorMessage = String(error?.message || '');
      if (error?.code === '23505' || errorMessage.includes('UNIQUE constraint failed')) {
        // Someone else verified this number in the meantime.
        sendError(res, req, 409, 'PHONE_TAKEN', 'errors.account.whatsappNumberTaken');
        return;
      }
      throw error;
    }

    res.json({
      success: true,
      message: t(req.locale, 'common.messages.account.whatsappLinked'),
      phone: pendingPhone,
    });
  } catch (error) {
    console.error('Error verifying WhatsApp link:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.account.whatsappVerifyFailed');
  }
});

/**
 * DELETE /api/users/whatsapp-link
 * Unlinks WhatsApp number from account.
 */
router.delete('/whatsapp-link', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const now = new Date().toISOString();
    let existing: {
      email?: string | null;
      auth_provider?: string | null;
      password?: string | null;
      email_verified?: boolean | number | null;
    } | undefined;

    if (isPostgreSQL()) {
      const pool = getPool();
      const result = await pool.query(
        'SELECT email, auth_provider, password, email_verified FROM users WHERE id = $1',
        [userId]
      );
      existing = result.rows[0];
    } else {
      const db = getDatabase();
      existing = await db.get(
        'SELECT email, auth_provider, password, email_verified FROM users WHERE id = ?',
        [userId]
      );
    }

    if (!existing) {
      sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
      return;
    }

    const emailReady =
      hasRealUserEmail(existing.email) &&
      (Boolean(existing.email_verified) || existing.auth_provider === 'google');
    if (!emailReady) {
      res.status(400).json({
        error: t(req.locale, 'errors.account.confirmEmailBeforeWhatsappDisconnect'),
        code: 'EMAIL_REQUIRED',
      });
      return;
    }

    const nextAuthProvider =
      existing.auth_provider === 'whatsapp'
        ? existing.password === 'google-auth'
          ? 'google'
          : 'email'
        : existing.auth_provider || 'email';

    let updatedUser;

    if (isPostgreSQL()) {
      const pool = getPool();
      await pool.query(
        `UPDATE users
         SET whatsapp_phone = NULL, pending_whatsapp_phone = NULL, whatsapp_verified = FALSE, whatsapp_link_code = NULL,
             whatsapp_link_code_expires_at = NULL, auth_provider = $1, updated_at = $2
         WHERE id = $3`,
        [nextAuthProvider, now, userId]
      );
      const result = await pool.query('SELECT * FROM users WHERE id = $1', [userId]);
      updatedUser = result.rows[0];
    } else {
      const db = getDatabase();
      await db.run(
        `UPDATE users
         SET whatsapp_phone = NULL, pending_whatsapp_phone = NULL, whatsapp_verified = 0, whatsapp_link_code = NULL,
             whatsapp_link_code_expires_at = NULL, auth_provider = ?, updated_at = ?
         WHERE id = ?`,
        [nextAuthProvider, now, userId]
      );
      updatedUser = await db.get('SELECT * FROM users WHERE id = ?', [userId]);
    }

    res.json({
      success: true,
      message: t(req.locale, 'common.messages.account.whatsappUnlinked'),
      user: toPublicUser(updatedUser),
    });
  } catch (error) {
    console.error('Error unlinking WhatsApp:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.account.whatsappUnlinkFailed');
  }
});

/**
 * GET /api/users/memory-profile
 * Get authenticated user's AI memory profile
 */
router.get('/memory-profile', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    if (isPostgreSQL()) {
      const pool = getPool();
      const result = await pool.query(
        `SELECT memory_text, source, source_ref, consent_ai_memory, updated_at
         FROM user_memory_profiles
         WHERE user_id = $1`,
        [userId]
      );
      const profile = result.rows[0];

      res.json({
        memoryText: profile?.memory_text || '',
        source: profile?.source || 'manual',
        sourceRef: profile?.source_ref || null,
        consentAiMemory: profile ? profile.consent_ai_memory === true : false,
        updatedAt: profile?.updated_at || null,
      });
      return;
    }

    const db = getDatabase();
    const profile = (await db.get(
      `SELECT memory_text, source, source_ref, consent_ai_memory, updated_at
       FROM user_memory_profiles
       WHERE user_id = ?`,
      [userId]
    )) as
      | {
          memory_text?: string | null;
          source?: string | null;
          source_ref?: string | null;
          consent_ai_memory?: boolean | number | null;
          updated_at?: string | null;
        }
      | undefined;

    res.json({
      memoryText: profile?.memory_text || '',
      source: profile?.source || 'manual',
      sourceRef: profile?.source_ref || null,
      consentAiMemory: profile ? Boolean(profile.consent_ai_memory) : false,
      updatedAt: profile?.updated_at || null,
    });
  } catch (error) {
    console.error('Error fetching memory profile:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.account.memoryLoadFailed');
  }
});

/**
 * PUT /api/users/memory-profile
 * Update authenticated user's AI memory profile
 */
router.put('/memory-profile', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const memoryTextRaw = req.body?.memoryText;
    if (typeof memoryTextRaw !== 'string') {
      sendError(res, req, 400, 'INVALID_MEMORY', 'errors.account.memoryTextMustBeString');
      return;
    }

    const memoryText = memoryTextRaw.trim();
    if (memoryText.length > MAX_MEMORY_TEXT_LENGTH) {
      sendError(res, req, 400, 'MEMORY_TOO_LONG', 'errors.account.memoryTooLong', {
        max: MAX_MEMORY_TEXT_LENGTH,
      });
      return;
    }

    const consentAiMemoryRaw = req.body?.consentAiMemory;
    const consentAiMemory = typeof consentAiMemoryRaw === 'boolean' ? consentAiMemoryRaw : true;
    const now = new Date().toISOString();

    if (isPostgreSQL()) {
      const pool = getPool();
      const client = await pool.connect();
      try {
        const existingResult = await client.query(
          'SELECT id FROM user_memory_profiles WHERE user_id = $1',
          [userId]
        );

        if (existingResult.rows.length > 0) {
          await client.query(
            `UPDATE user_memory_profiles
             SET memory_text = $1,
                 source = $2,
                 source_ref = NULL,
                 consent_ai_memory = $3,
                 updated_at = $4
             WHERE user_id = $5`,
            [memoryText, 'manual', consentAiMemory, now, userId]
          );
        } else {
          await client.query(
            `INSERT INTO user_memory_profiles (
              id, user_id, memory_text, source, source_ref, consent_ai_memory, created_at, updated_at
            ) VALUES ($1, $2, $3, $4, NULL, $5, $6, $7)`,
            [uuidv4(), userId, memoryText, 'manual', consentAiMemory, now, now]
          );
        }
      } finally {
        client.release();
      }
    } else {
      const db = getDatabase();
      const existingProfile = await db.get('SELECT id FROM user_memory_profiles WHERE user_id = ?', [userId]);

      if (existingProfile) {
        await db.run(
          `UPDATE user_memory_profiles
           SET memory_text = ?, source = ?, source_ref = NULL, consent_ai_memory = ?, updated_at = ?
           WHERE user_id = ?`,
          [memoryText, 'manual', consentAiMemory, now, userId]
        );
      } else {
        await db.run(
          `INSERT INTO user_memory_profiles (
            id, user_id, memory_text, source, source_ref, consent_ai_memory, created_at, updated_at
          ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`,
          [uuidv4(), userId, memoryText, 'manual', consentAiMemory, now, now]
        );
      }
    }

    res.json({
      success: true,
      message: t(req.locale, 'common.messages.account.memoryUpdated'),
      profile: {
        memoryText,
        source: 'manual',
        sourceRef: null,
        consentAiMemory,
        updatedAt: now,
      },
    });
  } catch (error) {
    console.error('Error updating memory profile:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.account.memoryUpdateFailed');
  }
});

/**
 * GET /api/users/timezone
 * Returns the authenticated user's timezone setting.
 */
router.get('/timezone', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    let timezone = 'America/Sao_Paulo';

    if (isPostgreSQL()) {
      const pool = getPool();
      const result = await pool.query('SELECT timezone FROM users WHERE id = $1', [userId]);
      timezone = result.rows[0]?.timezone || 'America/Sao_Paulo';
    } else {
      const db = getDatabase();
      const row = await db.get<{ timezone?: string }>('SELECT timezone FROM users WHERE id = ?', [userId]);
      timezone = row?.timezone || 'America/Sao_Paulo';
    }

    res.json({ timezone });
  } catch (error) {
    console.error('Error fetching timezone:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.account.timezoneLoadFailed');
  }
});

/**
 * PUT /api/users/timezone
 * Updates the authenticated user's timezone setting.
 */
router.put('/timezone', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const { timezone } = req.body as { timezone?: string };
    if (!timezone || typeof timezone !== 'string') {
      sendError(res, req, 400, 'TIMEZONE_REQUIRED', 'errors.account.timezoneRequired');
      return;
    }

    // Validate timezone using Intl API
    try {
      Intl.DateTimeFormat(undefined, { timeZone: timezone });
    } catch {
      sendError(res, req, 400, 'INVALID_TIMEZONE', 'errors.account.invalidTimezone');
      return;
    }

    const now = new Date().toISOString();

    if (isPostgreSQL()) {
      await getPool().query('UPDATE users SET timezone = $1, updated_at = $2 WHERE id = $3', [timezone, now, userId]);
    } else {
      await getDatabase().run('UPDATE users SET timezone = ?, updated_at = ? WHERE id = ?', [timezone, now, userId]);
    }

    res.json({ success: true, timezone });
  } catch (error) {
    console.error('Error updating timezone:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.account.timezoneUpdateFailed');
  }
});

/**
 * PATCH /api/users/locale  { locale: 'pt-BR' | 'en-US' }
 * Saves the user's language (docs/decisions/0005-i18n.md) for e-mails,
 * WhatsApp, reminders and AI replies. Returns { locale }.
 */
router.patch('/locale', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const { locale } = (req.body ?? {}) as { locale?: unknown };
    if (!isLocale(locale)) {
      sendError(res, req, 400, 'INVALID_LOCALE', 'errors.invalidLocale');
      return;
    }

    await saveUserLocale(userId, locale);
    // The new language applies to this response's messages too.
    if (req.localeSource !== 'header') {
      req.locale = locale;
      req.localeSource = 'user';
    }
    res.json({ locale });
  } catch (error) {
    console.error('Error updating locale:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
});

/**
 * GET /api/users/daily-summary
 * Resumo do Dia preferences: { enabled, sendTime, timezone }.
 * `timezone` is read-only here — it is the profile timezone and is what the
 * scheduler uses to interpret `sendTime`.
 */
router.get('/daily-summary', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const settings = await getDailySummarySettings(userId);
    if (!settings) {
      sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
      return;
    }

    res.json(settings);
  } catch (error) {
    console.error('Error fetching daily summary settings:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.account.dailySummaryLoadFailed');
  }
});

/**
 * PUT /api/users/daily-summary
 * Body: { enabled?: boolean; sendTime?: "HH:MM" }
 */
router.put('/daily-summary', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const { enabled, sendTime } = (req.body ?? {}) as { enabled?: unknown; sendTime?: unknown };
    const patch: { enabled?: boolean; sendTime?: string } = {};

    if (enabled !== undefined) {
      if (typeof enabled !== 'boolean') {
        sendError(res, req, 400, 'INVALID_ENABLED', 'errors.account.enabledMustBeBoolean');
        return;
      }
      patch.enabled = enabled;
    }

    if (sendTime !== undefined) {
      const normalized = parseDailySummaryTime(sendTime);
      if (!normalized) {
        sendError(res, req, 400, 'INVALID_TIME', 'errors.account.invalidTime');
        return;
      }
      patch.sendTime = normalized;
    }

    if (patch.enabled === undefined && patch.sendTime === undefined) {
      sendError(res, req, 400, 'NO_CHANGES', 'errors.account.enabledOrSendTimeRequired');
      return;
    }

    const settings = await updateDailySummarySettings(userId, patch);
    if (!settings) {
      sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
      return;
    }

    res.json({ success: true, ...settings });
  } catch (error) {
    console.error('Error updating daily summary settings:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.account.dailySummaryUpdateFailed');
  }
});

/**
 * GET /api/users/weekly-planning
 * Planejamento Semanal preferences: { enabled, sendTime, timezone }.
 * Same shape as daily-summary; `sendTime` is the Sunday send time.
 */
router.get('/weekly-planning', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const settings = await getWeeklyPlanningSettings(userId);
    if (!settings) {
      sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
      return;
    }

    res.json(settings);
  } catch (error) {
    console.error('Error fetching weekly planning settings:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.account.weeklyPlanningLoadFailed');
  }
});

/**
 * PUT /api/users/weekly-planning
 * Body: { enabled?: boolean; sendTime?: "HH:MM" }
 */
router.put('/weekly-planning', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const { enabled, sendTime } = (req.body ?? {}) as { enabled?: unknown; sendTime?: unknown };
    const patch: { enabled?: boolean; sendTime?: string } = {};

    if (enabled !== undefined) {
      if (typeof enabled !== 'boolean') {
        sendError(res, req, 400, 'INVALID_ENABLED', 'errors.account.enabledMustBeBoolean');
        return;
      }
      patch.enabled = enabled;
    }

    if (sendTime !== undefined) {
      const normalized = parseWeeklyPlanningTime(sendTime);
      if (!normalized) {
        sendError(res, req, 400, 'INVALID_TIME', 'errors.account.invalidTime');
        return;
      }
      patch.sendTime = normalized;
    }

    if (patch.enabled === undefined && patch.sendTime === undefined) {
      sendError(res, req, 400, 'NO_CHANGES', 'errors.account.enabledOrSendTimeRequired');
      return;
    }

    const settings = await updateWeeklyPlanningSettings(userId, patch);
    if (!settings) {
      sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
      return;
    }

    res.json({ success: true, ...settings });
  } catch (error) {
    console.error('Error updating weekly planning settings:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.account.weeklyPlanningUpdateFailed');
  }
});

/**
 * PUT /api/users/overdue-recap
 * Body: { enabled: boolean }
 * Recap de tarefas vencidas: the web opens it once a day on the Tasks page.
 * The current value is on the profile (`overdueRecapEnabled`).
 */
router.put('/overdue-recap', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const { enabled } = (req.body ?? {}) as { enabled?: unknown };
    if (typeof enabled !== 'boolean') {
      sendError(res, req, 400, 'INVALID_ENABLED', 'errors.account.enabledMustBeBoolean');
      return;
    }

    const now = new Date().toISOString();
    let updated = 0;
    if (isPostgreSQL()) {
      const result = await getPool().query(
        'UPDATE users SET overdue_recap_enabled = $1, updated_at = $2 WHERE id = $3',
        [enabled, now, userId]
      );
      updated = result.rowCount ?? 0;
    } else {
      const result = await getDatabase().run(
        'UPDATE users SET overdue_recap_enabled = ?, updated_at = ? WHERE id = ?',
        [enabled ? 1 : 0, now, userId]
      );
      updated = result.changes ?? 0;
    }

    if (updated === 0) {
      sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound');
      return;
    }

    res.json({ success: true, enabled });
  } catch (error) {
    console.error('Error updating overdue recap setting:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.account.overdueRecapSaveFailed');
  }
});

/**
 * DELETE /api/users/me
 * Hard-delete the authenticated user account.
 *
 * Order of operations:
 *  1. Cancel active Stripe subscription (if any) — keeps audit trail on Stripe side.
 *  2. Delete all user data from the app tables.
 *  3. Delete the users row itself.
 */
router.delete('/me', authenticateToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    // 1. Cancel Stripe subscription if the user has one (best-effort — don't fail the deletion).
    try {
      await cancelSubscriptionForDeletion(userId);
    } catch (stripeErr) {
      // Log but continue — the account must still be deleted even if Stripe call fails.
      console.error('Delete account: failed to cancel Stripe subscription (continuing):', stripeErr);
    }

    // 2. Withdraw the Google Calendar access (best-effort, before its tokens are deleted).
    await revokeGoogleCalendarAccess(userId);

    let unlinked: { user_id: string }[] = [];
    if (isPostgreSQL()) {
      const pool = getPool();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await lockCalendarConnection(client, userId);
        // A category rename or deletion takes its category lock before the
        // notes and tasks that refer to it. Keep that order here too.
        await client.query('SELECT id FROM categories WHERE user_id = $1 ORDER BY id FOR UPDATE', [userId]);
        // Take the note locks before touching shares, as in deleteNote. A
        // recipient's undo either commits before our UPDATE or sees no note.
        await client.query('SELECT id FROM notes WHERE user_id = $1 ORDER BY id FOR UPDATE', [userId]);
        // Two owners may share notes in both directions. Lock both the rows
        // to delete and those to unlink in the same order for either owner.
        await client.query(
          `SELECT id FROM tasks WHERE user_id = $1
             OR source_note_id IN (SELECT id FROM notes WHERE user_id = $1)
           ORDER BY id FOR UPDATE`, [userId],
        );

        // Delete subtasks first (FK child of tasks)
        await client.query('DELETE FROM task_subtasks WHERE task_id IN (SELECT id FROM tasks WHERE user_id = $1)', [userId]);

        // Delete pending_tasks
        await client.query('DELETE FROM pending_tasks WHERE user_id = $1', [userId]);

        // Delete tasks
        await client.query('DELETE FROM tasks WHERE user_id = $1', [userId]);

        // Keep recipients' tasks, clearing only references to notes we own.
        unlinked = (await client.query(
          `UPDATE tasks SET source_note_id = NULL
           WHERE source_note_id IN (SELECT id FROM notes WHERE user_id = $1) RETURNING user_id`, [userId],
        )).rows;

        // Delete transcript segments of the user's notes (and any they wrote on shared notes)
        await client.query(
          'DELETE FROM note_transcript_segments WHERE note_id IN (SELECT id FROM notes WHERE user_id = $1) OR user_id = $1',
          [userId]
        );

        // Delete next step → task links of the user's notes (and any they made on shared notes)
        await client.query(
          'DELETE FROM note_step_tasks WHERE note_id IN (SELECT id FROM notes WHERE user_id = $1) OR user_id = $1',
          [userId]
        );
        await client.query(
          'DELETE FROM note_step_wordings WHERE note_id IN (SELECT id FROM notes WHERE user_id = $1) OR user_id = $1',
          [userId]
        );
        await client.query(
          'DELETE FROM note_pins WHERE note_id IN (SELECT id FROM notes WHERE user_id = $1) OR user_id = $1',
          [userId]
        );

        // Delete note_shares where user is owner or shared target
        await client.query(
          'DELETE FROM note_shares WHERE note_id IN (SELECT id FROM notes WHERE user_id = $1) OR shared_with_user_id = $1',
          [userId]
        );

        // Delete notes owned by user
        await client.query('DELETE FROM notes WHERE user_id = $1', [userId]);

        // Delete chat history (messages first: FK child of conversations)
        await client.query('DELETE FROM chat_messages WHERE user_id = $1', [userId]);
        await client.query('DELETE FROM chat_conversations WHERE user_id = $1', [userId]);
        await client.query('DELETE FROM plan_usage_items WHERE user_id = $1', [userId]);

        // Delete the kept versions of task descriptions
        await client.query('DELETE FROM task_description_versions WHERE user_id = $1', [userId]);

        // Delete categories
        await client.query('DELETE FROM categories WHERE user_id = $1', [userId]);

        // Delete lists
        await client.query('DELETE FROM lists WHERE user_id = $1', [userId]);

        // Delete AI memory profile
        await client.query('DELETE FROM user_memory_profiles WHERE user_id = $1', [userId]);

        // Delete Gmail processed emails
        await client.query('DELETE FROM gmail_processed_emails WHERE user_id = $1', [userId]);

        // Delete the Google Calendar connection and its event <-> task links
        await client.query('DELETE FROM google_calendar_history WHERE user_id = $1', [userId]);
        await client.query('DELETE FROM google_calendar_links WHERE user_id = $1', [userId]);
        await client.query('DELETE FROM google_calendar_connections WHERE user_id = $1', [userId]);

        // Delete daily summary delivery log
        await client.query('DELETE FROM daily_summary_deliveries WHERE user_id = $1', [userId]);
        await client.query('DELETE FROM weekly_planning_deliveries WHERE user_id = $1', [userId]);
        await client.query('DELETE FROM agent_month_usage WHERE user_id = $1', [userId]);

        // Delete the user row itself (also clears WhatsApp + Gmail OAuth fields)
        await client.query('DELETE FROM users WHERE id = $1', [userId]);

        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    } else {
      // SQLite does not enforce cascades here. Serialize the local cleanup
      // with task deletion and undo so neither can recreate rows midway.
      await withSqliteTransaction(async db => {
        await db.run('DELETE FROM task_subtasks WHERE task_id IN (SELECT id FROM tasks WHERE user_id = ?)', [userId]);
        await db.run('DELETE FROM pending_tasks WHERE user_id = ?', [userId]);
        await db.run('DELETE FROM task_undo_receipts WHERE user_id = ?', [userId]);
        await db.run('DELETE FROM tasks WHERE user_id = ?', [userId]);
        unlinked = await db.all<{ user_id: string }[]>(
          `UPDATE tasks SET source_note_id = NULL
           WHERE source_note_id IN (SELECT id FROM notes WHERE user_id = ?) RETURNING user_id`, [userId],
        );
        await db.run(
          'DELETE FROM note_transcript_segments WHERE note_id IN (SELECT id FROM notes WHERE user_id = ?) OR user_id = ?',
          [userId, userId]
        );
        await db.run(
          'DELETE FROM note_step_tasks WHERE note_id IN (SELECT id FROM notes WHERE user_id = ?) OR user_id = ?',
          [userId, userId]
        );
        await db.run(
          'DELETE FROM note_step_wordings WHERE note_id IN (SELECT id FROM notes WHERE user_id = ?) OR user_id = ?',
          [userId, userId]
        );
        await db.run(
          'DELETE FROM note_pins WHERE note_id IN (SELECT id FROM notes WHERE user_id = ?) OR user_id = ?',
          [userId, userId]
        );
        await db.run(
          'DELETE FROM note_shares WHERE note_id IN (SELECT id FROM notes WHERE user_id = ?) OR shared_with_user_id = ?',
          [userId, userId]
        );
        await db.run('DELETE FROM notes WHERE user_id = ?', [userId]);
        await db.run('DELETE FROM chat_messages WHERE user_id = ?', [userId]);
        await db.run('DELETE FROM chat_conversations WHERE user_id = ?', [userId]);
        await db.run('DELETE FROM plan_usage_items WHERE user_id = ?', [userId]);
        await db.run('DELETE FROM task_description_versions WHERE user_id = ?', [userId]);
        await db.run('DELETE FROM categories WHERE user_id = ?', [userId]);
        await db.run('DELETE FROM lists WHERE user_id = ?', [userId]);
        await db.run('DELETE FROM user_memory_profiles WHERE user_id = ?', [userId]);
        await db.run('DELETE FROM gmail_processed_emails WHERE user_id = ?', [userId]);
        for (const table of ['channels', 'import_pages', 'imports', 'quota', 'history', 'write_locks']) {
          await db.run(`DELETE FROM google_calendar_${table} WHERE user_id = ?`, [userId]);
        }
        await db.run('DELETE FROM google_calendar_links WHERE user_id = ?', [userId]);
        await db.run('DELETE FROM google_calendar_connections WHERE user_id = ?', [userId]);
        await db.run('DELETE FROM daily_summary_deliveries WHERE user_id = ?', [userId]);
        await db.run('DELETE FROM weekly_planning_deliveries WHERE user_id = ?', [userId]);
        await db.run('DELETE FROM agent_month_usage WHERE user_id = ?', [userId]);
        await db.run('DELETE FROM users WHERE id = ?', [userId]);
      });
    }

    for (const recipient of new Set(unlinked.map(row => row.user_id))) {
      emitTaskEvent(recipient, 'task:changed', 'notes');
    }
    console.log(`🗑️ Account deleted for user ${userId}`);
    res.json({ success: true, message: t(req.locale, 'common.messages.account.accountDeleted') });
  } catch (error) {
    console.error('Error deleting account:', error);
    sendError(res, req, 500, 'INTERNAL', 'errors.account.deleteAccountFailed');
  }
});

export default router;
