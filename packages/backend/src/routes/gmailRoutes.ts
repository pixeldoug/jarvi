import { Router } from 'express';
import { sendError } from '../i18n/http';
import { authenticateToken } from '../middleware/auth';
import {
  gmailDisconnect,
  gmailStatus,
  gmailSyncNow,
  gmailResetProcessed,
} from '../controllers/gmailController';

const router = Router();

// Keep management of existing grants. No new broad grants or
// revocation of the OAuth project shared with Calendar.
router.all(['/connect', '/callback', '/complete'], (req, res) => {
  res.set('Cache-Control', 'no-store');
  sendError(res, req, 410, 'GMAIL_AUTH_RETIRED', 'errors.mailLegacy');
});

// DELETE /api/gmail/disconnect — removes stored tokens
router.delete('/disconnect', authenticateToken, gmailDisconnect);

// GET /api/gmail/status — returns { connected: boolean }
router.get('/status', authenticateToken, gmailStatus);

// POST /api/gmail/sync — manually trigger email scan for current user
router.post('/sync', authenticateToken, gmailSyncNow);

// DELETE /api/gmail/processed — clear processed email history (re-enables re-scanning)
router.delete('/processed', authenticateToken, gmailResetProcessed);

export default router;
