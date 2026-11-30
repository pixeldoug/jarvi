import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';
import { authenticateToken } from '../middleware/auth';
import { getDatabase, getPool, isPostgreSQL } from '../database';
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
const validateBase64Image = (base64String: string): { valid: boolean; error?: string } => {
  // Check if it's a valid data URL
  const matches = base64String.match(/^data:(image\/\w+);base64,(.+)$/);
  
  if (!matches) {
    return { valid: false, error: 'Formato de imagem inválido' };
  }

  const mimeType = matches[1];
  const base64Data = matches[2];

  // Check mime type
  if (!ALLOWED_TYPES.includes(mimeType)) {
    return { valid: false, error: 'Tipo de arquivo não permitido. Use JPG, PNG ou WebP.' };
  }

  // Check file size (base64 is ~33% larger than binary)
  const estimatedSize = (base64Data.length * 3) / 4;
  if (estimatedSize > MAX_FILE_SIZE) {
    return { valid: false, error: 'Imagem muito grande. Máximo 4MB.' };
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
      res.status(401).json({ error: 'Usuário não autenticado' });
      return;
    }

    const { avatar } = req.body;

    if (!avatar) {
      res.status(400).json({ error: 'Avatar é obrigatório' });
      return;
    }

    // Validate the image
    const validation = validateBase64Image(avatar);
    if (!validation.valid) {
      res.status(400).json({ error: validation.error });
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
      message: 'Avatar atualizado com sucesso',
      avatar 
    });
  } catch (error) {
    console.error('Error uploading avatar:', error);
    res.status(500).json({ error: 'Erro ao atualizar avatar' });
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
      res.status(401).json({ error: 'Usuário não autenticado' });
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
      message: 'Avatar removido com sucesso' 
    });
  } catch (error) {
    console.error('Error removing avatar:', error);
    res.status(500).json({ error: 'Erro ao remover avatar' });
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
      res.status(401).json({ error: 'Usuário não autenticado' });
      return;
    }

    const { name, preferred_name } = req.body;

    if (name !== undefined && name.trim().length === 0) {
      res.status(400).json({ error: 'Nome é obrigatório' });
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
      message: 'Perfil atualizado com sucesso',
      ...(name !== undefined && { name: name.trim() }),
      ...(preferred_name !== undefined && { preferred_name: preferred_name.trim() || null }),
    });
  } catch (error) {
    console.error('Error updating profile:', error);
    res.status(500).json({ error: 'Erro ao atualizar perfil' });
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
      res.status(401).json({ error: 'Usuário não autenticado' });
      return;
    }

    const { newEmail, currentPassword } = req.body;

    if (!newEmail || !currentPassword) {
      res.status(400).json({ error: 'Novo email e senha atual são obrigatórios' });
      return;
    }

    // Validate email format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(newEmail)) {
      res.status(400).json({ error: 'Formato de email inválido' });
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
          res.status(404).json({ error: 'Usuário não encontrado' });
          return;
        }

        // Check if user is Google-only
        if (user.auth_provider === 'google' || user.password === 'google-auth') {
          res.status(400).json({ error: 'Usuários Google não podem alterar o email por aqui. Use sua conta Google.' });
          return;
        }

        // Verify current password
        const isValidPassword = await bcrypt.compare(currentPassword, user.password);
        if (!isValidPassword) {
          res.status(401).json({ error: 'Senha atual incorreta' });
          return;
        }

        // Check if new email is already in use
        const existingResult = await client.query('SELECT id FROM users WHERE email = $1 AND id != $2', [newEmail, userId]);
        if (existingResult.rows.length > 0) {
          res.status(400).json({ error: 'Este email já está em uso' });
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
        res.status(404).json({ error: 'Usuário não encontrado' });
        return;
      }

      // Check if user is Google-only
      if (user.auth_provider === 'google' || user.password === 'google-auth') {
        res.status(400).json({ error: 'Usuários Google não podem alterar o email por aqui. Use sua conta Google.' });
        return;
      }

      // Verify current password
      const isValidPassword = await bcrypt.compare(currentPassword, user.password);
      if (!isValidPassword) {
        res.status(401).json({ error: 'Senha atual incorreta' });
        return;
      }

      // Check if new email is already in use
      const existingUser = await db.get('SELECT id FROM users WHERE email = ? AND id != ?', [newEmail, userId]);
      if (existingUser) {
        res.status(400).json({ error: 'Este email já está em uso' });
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
      await sendEmailChangeConfirmation(newEmail, user.name, verificationToken);
    } catch (emailError) {
      console.error('Failed to send email change confirmation:', emailError);
      res.status(500).json({ error: 'Erro ao enviar email de confirmação' });
      return;
    }

    res.json({ 
      success: true, 
      message: 'Email de confirmação enviado para o novo endereço. Verifique sua caixa de entrada.' 
    });
  } catch (error) {
    console.error('Error updating email:', error);
    res.status(500).json({ error: 'Erro ao atualizar email' });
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
      res.status(401).json({ error: 'Usuário não autenticado' });
      return;
    }

    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
      res.status(400).json({ error: 'Senha atual e nova senha são obrigatórias' });
      return;
    }

    // Validate password strength
    const passwordValidation = validatePasswordStrength(newPassword, [], 2);
    if (!passwordValidation.isValid) {
      res.status(400).json({ 
        error: passwordValidation.message,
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
          res.status(404).json({ error: 'Usuário não encontrado' });
          return;
        }

        // Check if user is Google-only
        if (user.auth_provider === 'google' || user.password === 'google-auth') {
          res.status(400).json({ error: 'Usuários Google não podem alterar a senha. Use sua conta Google para fazer login.' });
          return;
        }

        // Verify current password
        const isValidPassword = await bcrypt.compare(currentPassword, user.password);
        if (!isValidPassword) {
          res.status(401).json({ error: 'Senha atual incorreta' });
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
        res.status(404).json({ error: 'Usuário não encontrado' });
        return;
      }

      // Check if user is Google-only
      if (user.auth_provider === 'google' || user.password === 'google-auth') {
        res.status(400).json({ error: 'Usuários Google não podem alterar a senha. Use sua conta Google para fazer login.' });
        return;
      }

      // Verify current password
      const isValidPassword = await bcrypt.compare(currentPassword, user.password);
      if (!isValidPassword) {
        res.status(401).json({ error: 'Senha atual incorreta' });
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
      message: 'Senha atualizada com sucesso' 
    });
  } catch (error) {
    console.error('Error updating password:', error);
    res.status(500).json({ error: 'Erro ao atualizar senha' });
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
      res.status(401).json({ error: 'Usuário não autenticado' });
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
      res.status(404).json({ error: 'Usuário não encontrado' });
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
    res.status(500).json({ error: 'Erro ao carregar status de vinculação do WhatsApp' });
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
      res.status(401).json({ error: 'Usuário não autenticado' });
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
      res.status(404).json({ error: 'Usuário não encontrado' });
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
    res.status(500).json({ error: 'Erro ao carregar promoção do WhatsApp' });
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
      res.status(401).json({ error: 'Usuário não autenticado' });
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
    res.status(500).json({ error: 'Erro ao ocultar promoção do WhatsApp' });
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
      res.status(401).json({ error: 'Usuário não autenticado' });
      return;
    }
    const phone = typeof req.body?.phone === 'string' ? req.body.phone : '';
    const normalizedPhone = normalizeWhatsappPhone(phone);

    if (!normalizedPhone || normalizedPhone.length < 12) {
      res.status(400).json({ error: 'Número de WhatsApp inválido. Use formato com DDI e DDD.' });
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
      res.status(409).json({ error: 'Este número já está vinculado a outra conta.' });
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

    await sendVerificationCode(normalizedPhone, linkCode);

    res.json({
      success: true,
      message: 'Código enviado via WhatsApp.',
      expiresAt,
      phone: normalizedPhone,
    });
  } catch (error) {
    console.error('Error requesting WhatsApp link:', error);
    res.status(500).json({ error: 'Erro ao solicitar vinculação do WhatsApp' });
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
      res.status(401).json({ error: 'Usuário não autenticado' });
      return;
    }
    const providedCode = String(req.body?.code || '').replace(/\D/g, '').slice(0, 6);
    if (providedCode.length !== 6) {
      res.status(400).json({ error: 'Código inválido' });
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
      res.status(404).json({ error: 'Usuário não encontrado' });
      return;
    }

    // Rows from before pending_whatsapp_phone kept the pending number in
    // whatsapp_phone (unverified).
    const pendingPhone: string | null =
      user.pending_whatsapp_phone || (!user.whatsapp_verified ? user.whatsapp_phone : null) || null;

    if (!pendingPhone || !user.whatsapp_link_code || !user.whatsapp_link_code_expires_at) {
      res.status(400).json({ error: 'Nenhuma solicitação de vinculação pendente' });
      return;
    }

    const expiresAt = new Date(user.whatsapp_link_code_expires_at);
    if (Number.isNaN(expiresAt.getTime()) || expiresAt < new Date()) {
      res.status(400).json({ error: 'Código expirado. Solicite um novo código.' });
      return;
    }

    if (providedCode !== String(user.whatsapp_link_code)) {
      res.status(400).json({ error: 'Código inválido' });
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
        res.status(409).json({ error: 'Este número já está vinculado a outra conta.' });
        return;
      }
      throw error;
    }

    res.json({
      success: true,
      message: 'WhatsApp vinculado com sucesso.',
      phone: pendingPhone,
    });
  } catch (error) {
    console.error('Error verifying WhatsApp link:', error);
    res.status(500).json({ error: 'Erro ao verificar código de vinculação' });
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
      res.status(401).json({ error: 'Usuário não autenticado' });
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
      res.status(404).json({ error: 'Usuário não encontrado' });
      return;
    }

    const emailReady =
      hasRealUserEmail(existing.email) &&
      (Boolean(existing.email_verified) || existing.auth_provider === 'google');
    if (!emailReady) {
      res.status(400).json({
        error: 'Confirme um email em Meu perfil antes de desconectar o WhatsApp.',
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
      message: 'Vinculação do WhatsApp removida.',
      user: toPublicUser(updatedUser),
    });
  } catch (error) {
    console.error('Error unlinking WhatsApp:', error);
    res.status(500).json({ error: 'Erro ao remover vinculação do WhatsApp' });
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
      res.status(401).json({ error: 'Usuário não autenticado' });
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
    res.status(500).json({ error: 'Erro ao carregar memória compartilhada' });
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
      res.status(401).json({ error: 'Usuário não autenticado' });
      return;
    }

    const memoryTextRaw = req.body?.memoryText;
    if (typeof memoryTextRaw !== 'string') {
      res.status(400).json({ error: 'memoryText deve ser um texto' });
      return;
    }

    const memoryText = memoryTextRaw.trim();
    if (memoryText.length > MAX_MEMORY_TEXT_LENGTH) {
      res
        .status(400)
        .json({ error: `A memória deve ter no máximo ${MAX_MEMORY_TEXT_LENGTH} caracteres` });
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
      message: 'Memória atualizada com sucesso',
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
    res.status(500).json({ error: 'Erro ao atualizar memória compartilhada' });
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
      res.status(401).json({ error: 'Usuário não autenticado' });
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
    res.status(500).json({ error: 'Erro ao carregar fuso horário' });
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
      res.status(401).json({ error: 'Usuário não autenticado' });
      return;
    }

    const { timezone } = req.body as { timezone?: string };
    if (!timezone || typeof timezone !== 'string') {
      res.status(400).json({ error: 'timezone é obrigatório' });
      return;
    }

    // Validate timezone using Intl API
    try {
      Intl.DateTimeFormat(undefined, { timeZone: timezone });
    } catch {
      res.status(400).json({ error: 'Fuso horário inválido' });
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
    res.status(500).json({ error: 'Erro ao atualizar fuso horário' });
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
      res.status(401).json({ error: 'Usuário não autenticado' });
      return;
    }

    const settings = await getDailySummarySettings(userId);
    if (!settings) {
      res.status(404).json({ error: 'Usuário não encontrado' });
      return;
    }

    res.json(settings);
  } catch (error) {
    console.error('Error fetching daily summary settings:', error);
    res.status(500).json({ error: 'Erro ao carregar o Resumo do Dia' });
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
      res.status(401).json({ error: 'Usuário não autenticado' });
      return;
    }

    const { enabled, sendTime } = (req.body ?? {}) as { enabled?: unknown; sendTime?: unknown };
    const patch: { enabled?: boolean; sendTime?: string } = {};

    if (enabled !== undefined) {
      if (typeof enabled !== 'boolean') {
        res.status(400).json({ error: 'enabled deve ser true ou false' });
        return;
      }
      patch.enabled = enabled;
    }

    if (sendTime !== undefined) {
      const normalized = parseDailySummaryTime(sendTime);
      if (!normalized) {
        res.status(400).json({ error: 'Horário inválido. Use o formato HH:MM.' });
        return;
      }
      patch.sendTime = normalized;
    }

    if (patch.enabled === undefined && patch.sendTime === undefined) {
      res.status(400).json({ error: 'Informe enabled e/ou sendTime' });
      return;
    }

    const settings = await updateDailySummarySettings(userId, patch);
    if (!settings) {
      res.status(404).json({ error: 'Usuário não encontrado' });
      return;
    }

    res.json({ success: true, ...settings });
  } catch (error) {
    console.error('Error updating daily summary settings:', error);
    res.status(500).json({ error: 'Erro ao atualizar o Resumo do Dia' });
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
      res.status(401).json({ error: 'Usuário não autenticado' });
      return;
    }

    const settings = await getWeeklyPlanningSettings(userId);
    if (!settings) {
      res.status(404).json({ error: 'Usuário não encontrado' });
      return;
    }

    res.json(settings);
  } catch (error) {
    console.error('Error fetching weekly planning settings:', error);
    res.status(500).json({ error: 'Erro ao carregar o Planejamento Semanal' });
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
      res.status(401).json({ error: 'Usuário não autenticado' });
      return;
    }

    const { enabled, sendTime } = (req.body ?? {}) as { enabled?: unknown; sendTime?: unknown };
    const patch: { enabled?: boolean; sendTime?: string } = {};

    if (enabled !== undefined) {
      if (typeof enabled !== 'boolean') {
        res.status(400).json({ error: 'enabled deve ser true ou false' });
        return;
      }
      patch.enabled = enabled;
    }

    if (sendTime !== undefined) {
      const normalized = parseWeeklyPlanningTime(sendTime);
      if (!normalized) {
        res.status(400).json({ error: 'Horário inválido. Use o formato HH:MM.' });
        return;
      }
      patch.sendTime = normalized;
    }

    if (patch.enabled === undefined && patch.sendTime === undefined) {
      res.status(400).json({ error: 'Informe enabled e/ou sendTime' });
      return;
    }

    const settings = await updateWeeklyPlanningSettings(userId, patch);
    if (!settings) {
      res.status(404).json({ error: 'Usuário não encontrado' });
      return;
    }

    res.json({ success: true, ...settings });
  } catch (error) {
    console.error('Error updating weekly planning settings:', error);
    res.status(500).json({ error: 'Erro ao atualizar o Planejamento Semanal' });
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
      res.status(401).json({ error: 'Usuário não autenticado' });
      return;
    }

    const { enabled } = (req.body ?? {}) as { enabled?: unknown };
    if (typeof enabled !== 'boolean') {
      res.status(400).json({ error: 'enabled deve ser true ou false' });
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
      res.status(404).json({ error: 'Usuário não encontrado' });
      return;
    }

    res.json({ success: true, enabled });
  } catch (error) {
    console.error('Error updating overdue recap setting:', error);
    res.status(500).json({ error: 'Erro ao salvar o Recap de tarefas vencidas' });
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
      res.status(401).json({ error: 'Usuário não autenticado' });
      return;
    }

    // 1. Cancel Stripe subscription if the user has one (best-effort — don't fail the deletion).
    try {
      await cancelSubscriptionForDeletion(userId);
    } catch (stripeErr) {
      // Log but continue — the account must still be deleted even if Stripe call fails.
      console.error('Delete account: failed to cancel Stripe subscription (continuing):', stripeErr);
    }

    if (isPostgreSQL()) {
      const pool = getPool();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        // Delete subtasks first (FK child of tasks)
        await client.query('DELETE FROM task_subtasks WHERE task_id IN (SELECT id FROM tasks WHERE user_id = $1)', [userId]);

        // Delete pending_tasks
        await client.query('DELETE FROM pending_tasks WHERE user_id = $1', [userId]);

        // Delete tasks
        await client.query('DELETE FROM tasks WHERE user_id = $1', [userId]);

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
        await client.query('DELETE FROM plan_usage WHERE user_id = $1', [userId]);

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
      const db = getDatabase();

      await db.run('DELETE FROM task_subtasks WHERE task_id IN (SELECT id FROM tasks WHERE user_id = ?)', [userId]);
      await db.run('DELETE FROM pending_tasks WHERE user_id = ?', [userId]);
      await db.run('DELETE FROM tasks WHERE user_id = ?', [userId]);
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
      await db.run('DELETE FROM plan_usage WHERE user_id = ?', [userId]);
      await db.run('DELETE FROM task_description_versions WHERE user_id = ?', [userId]);
      await db.run('DELETE FROM categories WHERE user_id = ?', [userId]);
      await db.run('DELETE FROM lists WHERE user_id = ?', [userId]);
      await db.run('DELETE FROM user_memory_profiles WHERE user_id = ?', [userId]);
      await db.run('DELETE FROM gmail_processed_emails WHERE user_id = ?', [userId]);
      await db.run('DELETE FROM daily_summary_deliveries WHERE user_id = ?', [userId]);
      await db.run('DELETE FROM weekly_planning_deliveries WHERE user_id = ?', [userId]);
      await db.run('DELETE FROM agent_month_usage WHERE user_id = ?', [userId]);
      await db.run('DELETE FROM users WHERE id = ?', [userId]);
    }

    console.log(`🗑️ Account deleted for user ${userId}`);
    res.json({ success: true, message: 'Conta deletada com sucesso' });
  } catch (error) {
    console.error('Error deleting account:', error);
    res.status(500).json({ error: 'Erro ao deletar conta' });
  }
});

export default router;
