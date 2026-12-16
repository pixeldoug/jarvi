import { Router, Request } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { localizedError } from '../i18n/http';
import { authenticateToken } from '../middleware/auth';
import {
  googleCalendarCallback,
  googleCalendarComplete,
  googleCalendarConnect,
  googleCalendarDisconnect,
  googleCalendarSettings,
  googleCalendarStatus,
  googleCalendarSyncNow,
} from '../controllers/googleCalendarController';

const router = Router();

// Per-user limit for the routes that write or reach Google (a sync, a token
// exchange, a revoke): the Google API quota is one for the whole product, so
// one account must not be able to spend it. Runs after authenticateToken.
const calendarLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: (req: Request) => req.user?.id || (req.ip ? ipKeyGenerator(req.ip) : 'unknown'),
  message: (req: Request) => localizedError(req, 'RATE_LIMITED', 'errors.tooManyRequests'),
  standardHeaders: true,
  legacyHeaders: false,
});

// GET /api/google-calendar/status — { configured, connected, email, importEvents, exportTasks, ... }
router.get('/status', authenticateToken, googleCalendarStatus);

// GET /api/google-calendar/connect — returns the Google consent URL
router.get('/connect', authenticateToken, calendarLimiter, googleCalendarConnect);

// GET /api/google-calendar/callback — Google redirects here (no auth; forwards to the web app)
router.get('/callback', googleCalendarCallback);

// POST /api/google-calendar/complete — web app finishes the link with the user's JWT
router.post('/complete', authenticateToken, calendarLimiter, googleCalendarComplete);

// PATCH /api/google-calendar/settings — turn each flow on or off
router.patch('/settings', authenticateToken, calendarLimiter, googleCalendarSettings);

// POST /api/google-calendar/sync — sync now ({ auto: true } when the app opens)
router.post('/sync', authenticateToken, calendarLimiter, googleCalendarSyncNow);

// DELETE /api/google-calendar/disconnect — removes the stored tokens and the mirrored tasks
router.delete('/disconnect', authenticateToken, calendarLimiter, googleCalendarDisconnect);

export default router;
