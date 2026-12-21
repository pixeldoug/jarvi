import crypto from 'crypto';
import { Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { getDatabase, getPool, isPostgreSQL } from '../database';
import {
  clearGmailTokens,
  getGmailTokens,
  fetchRecentEmails,
  markEmailsAsProcessed,
  clearProcessedEmails,
} from '../services/gmailService';
import { analyzeEmails } from '../services/gmailAnalysisService';
import { getIO, hasIO } from '../utils/ioManager';
import { sendError } from '../i18n/http';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const insertPendingTask = async (
  userId: string,
  gmailMessageId: string,
  title: string,
  description: string,
  priority: string,
  dueDate: string | null,
  category: string | null,
  rawContent: string,
): Promise<string> => {
  const id = uuidv4();
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  if (isPostgreSQL()) {
    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query(
        `INSERT INTO pending_tasks (
          id, user_id, source, gmail_message_id, raw_content,
          suggested_title, suggested_description, suggested_priority,
          suggested_due_date, suggested_category,
          status, expires_at, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
        ON CONFLICT (id) DO NOTHING`,
        [
          id, userId, 'gmail', gmailMessageId, rawContent,
          title, description, priority,
          dueDate, category,
          'awaiting_confirmation', expiresAt, now, now,
        ],
      );
    } finally {
      client.release();
    }
  } else {
    const db = getDatabase();
    await db.run(
      `INSERT OR IGNORE INTO pending_tasks (
        id, user_id, source, gmail_message_id, raw_content,
        suggested_title, suggested_description, suggested_priority,
        suggested_due_date, suggested_category,
        status, expires_at, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id, userId, 'gmail', gmailMessageId, rawContent,
        title, description, priority,
        dueDate, category,
        'awaiting_confirmation', expiresAt, now, now,
      ],
    );
  }

  return id;
};

const emitPendingTaskCreated = (userId: string, pendingTaskId: string): void => {
  if (!hasIO()) return;
  getIO().to(`user:${userId}`).emit('pending-task:created', { id: pendingTaskId, source: 'gmail' });
};

// ---------------------------------------------------------------------------
// Reset processed emails — allows re-scanning already-seen emails
// ---------------------------------------------------------------------------

export const gmailResetProcessed = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.user?.id) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }
    await clearProcessedEmails(req.user.id);
    res.json({ success: true });
  } catch (error) {
    console.warn('[gmailController] resetProcessed failed');
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

// ---------------------------------------------------------------------------
// Legacy encoders kept for Calendar's cross-protocol isolation tests only.
// No HTTP route accepts or creates these grants anymore.
// ---------------------------------------------------------------------------

const GMAIL_STATE_TTL_MS = 10 * 60 * 1000;

const gmailStateSecret = (): string => {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET environment variable is required');
  return secret;
};

const signGmailStatePayload = (payload: string): string =>
  crypto.createHmac('sha256', gmailStateSecret()).update(`gmail-oauth:${payload}`).digest('base64url');

export const createGmailState = (userId: string): string => {
  const payload = Buffer.from(
    JSON.stringify({
      uid: userId,
      n: crypto.randomBytes(16).toString('base64url'),
      exp: Date.now() + GMAIL_STATE_TTL_MS,
    }),
  ).toString('base64url');
  return `${payload}.${signGmailStatePayload(payload)}`;
};

interface GmailHandoff {
  uid: string;
  at: string;
  rt: string;
  exp: number;
}

const gmailHandoffKey = (): Buffer =>
  crypto.createHash('sha256').update(`gmail-handoff:${gmailStateSecret()}`).digest();

export const sealGmailHandoff = (handoff: GmailHandoff): string => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', gmailHandoffKey(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(handoff), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
};

// Disconnect Gmail
// ---------------------------------------------------------------------------

export const gmailDisconnect = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.user?.id) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    await clearGmailTokens(req.user.id);
    res.json({ success: true });
  } catch (error) {
    console.warn('[gmailController] disconnect failed');
    sendError(res, req, 500, 'GMAIL_DISCONNECT_FAILED', 'errors.gmail.disconnectFailed');
  }
};

// ---------------------------------------------------------------------------
// Get Gmail connection status
// ---------------------------------------------------------------------------

export const gmailStatus = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.user?.id) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const tokens = await getGmailTokens(req.user.id);
    res.json({ connected: tokens !== null });
  } catch (error) {
    console.warn('[gmailController] status failed');
    sendError(res, req, 500, 'INTERNAL', 'errors.internal');
  }
};

// ---------------------------------------------------------------------------
// Sync now — manually trigger email scan for current user
// ---------------------------------------------------------------------------

export const gmailSyncNow = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.user?.id) {
      sendError(res, req, 401, 'UNAUTHORIZED', 'errors.unauthorized');
      return;
    }

    const userId = req.user.id;
    const tokens = await getGmailTokens(userId);
    if (!tokens) {
      sendError(res, req, 400, 'GMAIL_NOT_CONNECTED', 'errors.gmail.notConnected');
      return;
    }

    const emails = await fetchRecentEmails(userId);
    if (emails.length === 0) {
      res.json({ created: 0, analyzed: 0 });
      return;
    }

    const results = await analyzeEmails(emails, { locale: req.locale });
    let created = 0;
    const successfullyAnalyzedIds: string[] = [];

    for (const { email, suggestion, analyzed } of results) {
      if (analyzed) successfullyAnalyzedIds.push(email.id);
      if (!suggestion.isActionable || !suggestion.title) continue;

      const rawContent = `De: ${email.from}\nAssunto: ${email.subject}\nData: ${email.date}\n\n${email.snippet}`;
      const pendingId = await insertPendingTask(
        userId,
        email.id,
        suggestion.title,
        suggestion.description,
        suggestion.priority,
        suggestion.due_date,
        suggestion.category,
        rawContent,
      );

      emitPendingTaskCreated(userId, pendingId);
      created++;
    }

    // Only mark emails that were successfully analyzed — failed ones remain eligible for retry
    await markEmailsAsProcessed(userId, successfullyAnalyzedIds);

    res.json({ created, analyzed: emails.length });
  } catch (error) {
    console.error('[gmailController] Legacy sync failed');
    sendError(res, req, 500, 'GMAIL_SYNC_FAILED', 'errors.gmail.syncFailed');
  }
};
