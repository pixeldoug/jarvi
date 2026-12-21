import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { accessLog } from './middleware/accessLog';
import { authenticateToken } from './middleware/auth';
import rateLimit, { ipKeyGenerator, type Options as RateLimitOptions } from 'express-rate-limit';
import { localeMiddleware } from './middleware/locale';
import { sendError } from './i18n/http';
import { LOCALE_HEADER } from './i18n/locale';
import type { TranslationKey } from './i18n';
import { createServer } from 'http';
import { initializeDatabase } from './database';
import taskRoutes from './routes/taskRoutes';
import noteRoutes from './routes/noteRoutes';
import chatRoutes from './routes/chatRoutes';
import noteShareRoutes from './routes/noteShareRoutes';
import authRoutes from './routes/authRoutes';
import categoryRoutes from './routes/categoryRoutes';
import listRoutes from './routes/listRoutes';
import subscriptionRoutes from './routes/subscriptionRoutes';
import webhookRoutes from './routes/webhookRoutes';
import userRoutes from './routes/userRoutes';
import earlyAccessRoutes from './routes/earlyAccessRoutes';
import onboardingRoutes from './routes/onboardingRoutes';
import whatsappRoutes from './routes/whatsappRoutes';
import voiceRoutes from './routes/voiceRoutes';
import pendingTaskRoutes from './routes/pendingTaskRoutes';
import aiRoutes from './routes/aiRoutes';
import mailRoutes from './routes/mailRoutes';
import { pushPath } from './services/mail/gmailPush/config';
import { receiver } from './services/mail/gmailPush/receiver';
import { startGmailMonitor } from './services/mail/gmailPush/runner';
import gmailRoutes from './routes/gmailRoutes';
import googleCalendarRoutes from './routes/googleCalendarRoutes';
import mcpRoutes from './routes/mcpRoutes';
import { CollaborationService } from './services/collaborationService';
import { initializeWhatsappWorker } from './queues/whatsappQueue';
import { initializeGmailWorker } from './queues/gmailQueue';
import { startRecurrenceScheduler } from './services/recurrenceService';
import { startReminderScheduler } from './services/reminderService';
import { startDailySummaryScheduler } from './services/dailySummaryService';
import { startWeeklyPlanningScheduler } from './services/weeklyPlanningService';
import { startOnboardingRescueScheduler } from './services/onboardingRescueService';
import { CALENDAR_NOTIFICATION_PATH, receiveCalendarNotification } from './services/googleCalendar/push';
import { startGoogleCalendarSyncScheduler } from './services/googleCalendar/sync';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { shutdownPostHog } from './services/posthogService';

const app = express();
const PORT = process.env.PORT || 3001;

// Keep original protocol/host when running behind reverse proxies (Railway, etc.).
app.set('trust proxy', 1);

// Rate-limit responses are `{ error, code: 'RATE_LIMITED' }` in the request
// language (req.locale is set by localeMiddleware, which runs first).
const localizedRateLimitHandler =
  (key: TranslationKey): RateLimitOptions['handler'] =>
  (req, res, _next, options) =>
    sendError(res, req, options.statusCode, 'RATE_LIMITED', key);

// Global rate limiter – per IP
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'production' ? 500 : 5000,
  // MCP tool calls and OAuth can arrive from a shared client egress IP.
  // Those routes have their own limits.
  skip: (req) => req.path === '/mcp' || req.path.startsWith('/oauth'),
  handler: localizedRateLimitHandler('errors.tooManyRequests'),
  standardHeaders: true,
  legacyHeaders: false,
});

// AI rate limiter – per authenticated user (OpenAI calls are expensive)
const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  keyGenerator: (req) =>
    (req as any).user?.id || (req.ip ? ipKeyGenerator(req.ip) : 'unknown'),
  handler: localizedRateLimitHandler('errors.rateLimited'),
  standardHeaders: true,
  legacyHeaders: false,
});

// Auth rate limiting – always on (OTP and password endpoints are brute-force
// targets on staging too); looser outside production for local testing.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: process.env.NODE_ENV === 'production' ? 20 : 200,
  handler: localizedRateLimitHandler('errors.tooManyAuthAttempts'),
  standardHeaders: true,
  legacyHeaders: false,
});

// Middleware
app.use(helmet({
  crossOriginEmbedderPolicy: false,
  contentSecurityPolicy: false
}));

// CORS - configuração para desenvolvimento e produção
const FIRST_PARTY_FRONTENDS = [
  'https://app.jarvi.life',
  'https://staging.jarvi.life',
  'https://dev.jarvi.life',
];
const splitOrigins = (value?: string): string[] =>
  (value || '')
    .split(',')
    .map((item) => item.trim().replace(/\/$/, ''))
    .filter(Boolean);
const configuredOrigins = [
  ...splitOrigins(process.env.FRONTEND_ORIGINS),
  ...splitOrigins(process.env.FRONTEND_URL),
  ...splitOrigins(process.env.CORS_ORIGIN),
];
const devOrigins = ['http://localhost:3000', 'http://localhost:5173', 'http://localhost:4173'];
const productionOrigins = [...new Set([...FIRST_PARTY_FRONTENDS, ...configuredOrigins])];

console.log('🔧 CORS startup config:', {
  NODE_ENV: process.env.NODE_ENV,
  FRONTEND_ORIGINS: process.env.FRONTEND_ORIGINS,
  productionOrigins,
});

app.use((req, res, next) => {
  const origin = req.headers.origin;
  const allowedOrigins = process.env.NODE_ENV === 'production' ? productionOrigins : devOrigins;

  const isVercelPreview = !!origin && /^https:\/\/[a-zA-Z0-9-]+-[a-zA-Z0-9]+-stridesdigitals-projects\.vercel\.app$/.test(origin);
  const isAllowed = !!origin && (allowedOrigins.includes(origin) || isVercelPreview);

  if (!isAllowed && origin) {
    console.warn(`[CORS] BLOCKED origin="${origin}" NODE_ENV="${process.env.NODE_ENV}" allowed=${JSON.stringify(allowedOrigins)}`);
  }

  if (isAllowed) {
    res.header('Access-Control-Allow-Origin', origin);
  }

  res.header('Access-Control-Allow-Credentials', 'true');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  const mcpDiscovery =
    req.path === '/mcp' ||
    req.path.startsWith('/.well-known/') ||
    req.path.startsWith('/oauth');
  if (mcpDiscovery && origin) {
    res.header('Access-Control-Allow-Origin', origin);
  }

  res.header(
    'Access-Control-Allow-Headers',
    `Content-Type, Authorization, X-Requested-With, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID, ${LOCALE_HEADER}`,
  );

  if (req.method === 'OPTIONS') {
    res.sendStatus(200);
  } else {
    next();
  }
});
// OAuth codes and state must never appear in access logs.
app.use(accessLog());
// Request language (req.locale) before any route or limiter can answer.
app.use(localeMiddleware);

// Pub/Sub has its own OIDC authentication and small JSON body limit.
app.post(pushPath, ...receiver());

// Google sends channel headers without a user JWT. Authenticate the
// channel before body parsing and the per-IP limiter shared by app users.
app.post(CALENDAR_NOTIFICATION_PATH, rateLimit({
  // Google can deliver bursts from a shared IP. Keep a separate counter
  // from authenticated traffic and bound lookups even for bogus channels.
  windowMs: 60_000,
  max: 1200,
  standardHeaders: true,
  legacyHeaders: false,
  handler: localizedRateLimitHandler('errors.rateLimited'),
}), receiveCalendarNotification);

// Webhooks need raw body (Stripe JSON) - must be before express.json()
app.use(
  '/webhooks',
  express.raw({
    type: (req) => {
      const contentType = req.headers['content-type'] || '';
      return (
        contentType.includes('application/json') ||
        contentType.includes('application/x-www-form-urlencoded')
      );
    },
  }),
  webhookRoutes
);
app.use('/api/webhooks/whatsapp', express.urlencoded({ extended: false }), whatsappRoutes);
app.use('/api/webhooks/voice', express.urlencoded({ extended: false }), voiceRoutes);

app.use(express.json({ limit: '75mb' }));
app.use(limiter);

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'OK', timestamp: new Date().toISOString() });
});

// API Routes
app.use('/api/auth', authLimiter, authRoutes);
app.use('/api/tasks', taskRoutes);
app.use('/api/notes', noteRoutes);
app.use('/api/chats', chatRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/lists', listRoutes);
app.use('/api/subscriptions', subscriptionRoutes);
app.use('/api/users', userRoutes);
app.use('/api/early-access', earlyAccessRoutes);
app.use('/api/onboarding', authLimiter, onboardingRoutes);
app.use('/api/pending-tasks', pendingTaskRoutes);
// Authenticate first so aiLimiter can key on the user instead of the IP.
app.use('/api/ai', authenticateToken, aiLimiter, aiRoutes);
app.use('/api/mail', mailRoutes);
app.use('/api/gmail', gmailRoutes);
app.use('/api/google-calendar', googleCalendarRoutes);
// Before noteShareRoutes: its router.use(authenticateToken) would otherwise
// catch MCP's public /api/oauth/* paths (client lookup, deny).
app.use(mcpRoutes);
app.use('/api', noteShareRoutes);

// Catch-all for unknown routes & central error handler
app.use(notFoundHandler);
app.use(errorHandler);

// Initialize database and start server
initializeDatabase()
  .then(() => {
    const server = createServer(app);
    
    // Initialize collaboration service
    const collaborationService = new CollaborationService(server);
    initializeWhatsappWorker();
    initializeGmailWorker();
    startRecurrenceScheduler();
    startReminderScheduler();
    startDailySummaryScheduler();
    startWeeklyPlanningScheduler();
    startOnboardingRescueScheduler();
    startGoogleCalendarSyncScheduler();
    const stopGmailMonitor = startGmailMonitor();

    server.listen(PORT, () => {
      console.log(`🚀 Server running on port ${PORT}`);
      console.log(`🤝 Collaboration service initialized`);
      console.log('📱 WhatsApp worker initialized');
      console.log('📧 Gmail worker initialized');
      console.log('🔁 Recurrence scheduler initialized');
      console.log('🔔 Reminder scheduler initialized');
      console.log('☀️ Daily summary scheduler initialized');
      console.log('💜 Onboarding rescue scheduler initialized');
    });

    // Flush buffered PostHog events before the process exits.
    const gracefulShutdown = (signal: string) => {
      console.log(`Received ${signal}, flushing PostHog and shutting down...`);
      stopGmailMonitor?.();
      void shutdownPostHog().finally(() => {
        server.close(() => process.exit(0));
      });
    };
    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  })
  .catch((error) => {
    console.error('Failed to initialize database:', error);
    process.exit(1);
  });
