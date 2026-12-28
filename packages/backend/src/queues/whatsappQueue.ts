import { Queue, Worker } from 'bullmq';
import { extractTextFromPdfBuffer } from '../services/documentService';
import { analyzeImageForChat, transcribeAudio } from '../services/openaiService';
import { downloadMedia, sendTextMessage } from '../services/whatsappService';
import { runWhatsappAgent, isRateLimitError, isRequestTooLargeError } from '../services/agent';
import { getDatabase, getPool, isPostgreSQL } from '../database';
import { isProUser } from '../services/planService';
import { offerBlocksSync } from '../services/chatgptOffer';
import { DEFAULT_LOCALE, getUserLocale, t, type Locale } from '../i18n';
import { formatList } from '../i18n/format';

interface WhatsappMessageJob {
  from: string;
}

export interface WhatsappIncomingMessage {
  from: string;
  content?: string;
  mediaItems?: Array<{
    url: string;
    contentType: string;
    index: number;
  }>;
  messageSid?: string | null;
}

interface AggregatedInboxState {
  from: string;
  contents: string[];
  mediaItems: Array<{
    url: string;
    contentType: string;
    index: number;
  }>;
  messageSid: string | null;
}

interface AggregatedInboxPayload {
  content: string | null;
  latestContent: string | null;
  mediaItems: Array<{ url: string; contentType: string; index: number }>;
  messageSid: string | null;
}

interface UserLookupResult {
  id: string;
}

interface QueueConnectionConfig {
  host: string;
  port: number;
  username?: string;
  password?: string;
  family: number;
  tls?: Record<string, never>;
}

// ---------------------------------------------------------------------------
// Redis connection config
// ---------------------------------------------------------------------------

const getFirstEnvValue = (keys: string[]): string | null => {
  for (const key of keys) {
    const value = process.env[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
};

const parsePort = (rawPort: string | null, fallback: number): number => {
  if (!rawPort) return fallback;
  const parsed = Number.parseInt(rawPort, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
};

const buildQueueConnection = (): QueueConnectionConfig => {
  const envHost = getFirstEnvValue(['REDIS_HOST', 'REDISHOST']) || '127.0.0.1';
  const envPort = parsePort(getFirstEnvValue(['REDIS_PORT', 'REDISPORT']), 6379);
  const envUsername = getFirstEnvValue(['REDIS_USER', 'REDISUSER']);
  const envPassword = getFirstEnvValue(['REDIS_PASSWORD', 'REDISPASSWORD']);
  const redisUrl = getFirstEnvValue(['REDIS_URL', 'REDIS_PUBLIC_URL']);

  if (redisUrl) {
    try {
      const parsedUrl = new URL(redisUrl);
      const connection: QueueConnectionConfig = {
        host: parsedUrl.hostname || envHost,
        port: parsePort(parsedUrl.port || null, envPort),
        family: 0,
      };
      const urlUsername = parsedUrl.username ? decodeURIComponent(parsedUrl.username) : null;
      const urlPassword = parsedUrl.password ? decodeURIComponent(parsedUrl.password) : null;
      const username = urlUsername || envUsername;
      const password = urlPassword || envPassword;
      if (username) connection.username = username;
      if (password) connection.password = password;
      if (parsedUrl.protocol === 'rediss:') connection.tls = {};
      return connection;
    } catch (error) {
      console.warn('Invalid REDIS_URL. Falling back to REDIS_HOST/REDIS_PORT.', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const connection: QueueConnectionConfig = { host: envHost, port: envPort, family: 0 };
  if (envUsername) connection.username = envUsername;
  if (envPassword) connection.password = envPassword;
  return connection;
};

const queueConnection = buildQueueConnection();

export const whatsappQueue = new Queue<WhatsappMessageJob>('whatsapp-messages', {
  connection: queueConnection,
});

let whatsappWorker: Worker<WhatsappMessageJob> | null = null;
// Default 8s — forwarded/large audio webhooks from Twilio often arrive several
// seconds after the accompanying text webhook.
const AGGREGATION_WINDOW_MS = Number(process.env.WHATSAPP_MESSAGE_AGGREGATION_WINDOW_MS || 8000);
// Extra grace when the burst is text-only so far: text webhooks routinely beat
// audio media webhooks, and we must not process before late media arrives.
const TEXT_FIRST_GRACE_MS = Number(process.env.WHATSAPP_TEXT_FIRST_GRACE_MS || 10000);
const AGGREGATION_STATE_TTL_MS = Math.max(
  Math.max(AGGREGATION_WINDOW_MS, TEXT_FIRST_GRACE_MS) * 6,
  60_000,
);

// ---------------------------------------------------------------------------
// Inbox aggregation helpers
// ---------------------------------------------------------------------------

const normalizePhoneLookupVariants = (phone: string): string[] => {
  const digitsOnly = phone.replace(/\D/g, '');
  const withPlus = digitsOnly ? `+${digitsOnly}` : '';
  return [withPlus, digitsOnly].filter(Boolean);
};

const inboxStateKey = (from: string): string => `whatsapp:inbox:${from}`;
const processJobId = (from: string): string => `whatsapp:process:${from}`;

const getInitialInboxState = (from: string): AggregatedInboxState => ({
  from,
  contents: [],
  mediaItems: [],
  messageSid: null,
});

const parseInboxState = (raw: string | null, from: string): AggregatedInboxState => {
  if (!raw) return getInitialInboxState(from);
  try {
    const parsed = JSON.parse(raw) as Partial<AggregatedInboxState>;
    return {
      from,
      contents: Array.isArray(parsed.contents)
        ? parsed.contents.filter((item): item is string => typeof item === 'string')
        : [],
      mediaItems: Array.isArray(parsed.mediaItems)
        ? parsed.mediaItems.filter(
            (item): item is { url: string; contentType: string; index: number } =>
              !!item &&
              typeof item.url === 'string' &&
              typeof item.contentType === 'string' &&
              typeof item.index === 'number',
          )
        : [],
      messageSid: typeof parsed.messageSid === 'string' ? parsed.messageSid : null,
    };
  } catch {
    return getInitialInboxState(from);
  }
};

const uniqueMediaItems = (
  mediaItems: Array<{ url: string; contentType: string; index: number }>,
): Array<{ url: string; contentType: string; index: number }> => {
  const seen = new Set<string>();
  const unique: Array<{ url: string; contentType: string; index: number }> = [];
  for (const item of mediaItems) {
    const key = `${item.url}|${item.contentType}|${item.index}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
};

const computeAggregationDelay = (state: AggregatedInboxState): number => {
  const hasMedia = state.mediaItems.length > 0;
  const hasText = state.contents.some((item) => item.trim().length > 0);

  // Text-only burst so far — hold longer for late audio/image webhooks.
  if (hasText && !hasMedia) {
    return TEXT_FIRST_GRACE_MS;
  }

  return AGGREGATION_WINDOW_MS;
};

const scheduleProcessingJob = async (
  from: string,
  state: AggregatedInboxState,
): Promise<void> => {
  const delay = computeAggregationDelay(state);
  const existingJob = await whatsappQueue.getJob(processJobId(from));
  if (existingJob) {
    try {
      await existingJob.remove();
    } catch (error) {
      console.warn('Unable to remove existing WhatsApp aggregation job:', {
        from,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  await whatsappQueue.add(
    'process-message',
    { from },
    {
      jobId: processJobId(from),
      delay,
      removeOnComplete: true,
      removeOnFail: 100,
    },
  );
};

const consumeAggregatedInbox = async (
  from: string,
): Promise<{
  content: string | null;
  latestContent: string | null;
  mediaItems: Array<{ url: string; contentType: string; index: number }>;
  messageSid: string | null;
} | null> => {
  const redis = await whatsappQueue.client;
  const raw = await redis.get(inboxStateKey(from));
  if (!raw) return null;

  await redis.del(inboxStateKey(from));
  const state = parseInboxState(raw, from);
  const content = state.contents
    .map((item) => item.trim())
    .filter(Boolean)
    .join('\n')
    .trim();
  const latestContent =
    state.contents.length > 0 ? state.contents[state.contents.length - 1].trim() : '';

  return {
    content: content || null,
    latestContent: latestContent || null,
    mediaItems: state.mediaItems,
    messageSid: state.messageSid,
  };
};

export const enqueueIncomingWhatsappMessage = async (
  input: WhatsappIncomingMessage,
): Promise<{ isFirstInBurst: boolean }> => {
  const from = input.from.trim();
  if (!from) return { isFirstInBurst: false };

  const redis = await whatsappQueue.client;
  const raw = await redis.get(inboxStateKey(from));
  const isFirstInBurst = !raw; // no existing inbox state → first message of this turn
  const state = parseInboxState(raw, from);
  const nextContent = input.content?.trim();

  if (nextContent) state.contents.push(nextContent);

  if (input.mediaItems && input.mediaItems.length > 0) {
    state.mediaItems = uniqueMediaItems([...state.mediaItems, ...input.mediaItems]);
  }

  if (input.messageSid) state.messageSid = input.messageSid;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (redis as any).set(
    inboxStateKey(from),
    JSON.stringify(state),
    'PX',
    AGGREGATION_STATE_TTL_MS,
  );

  await scheduleProcessingJob(from, state);
  return { isFirstInBurst };
};

// ---------------------------------------------------------------------------
// User lookup
// ---------------------------------------------------------------------------

const findUserByWhatsappPhone = async (phone: string): Promise<UserLookupResult | null> => {
  const variants = normalizePhoneLookupVariants(phone);
  if (variants.length === 0) return null;

  if (isPostgreSQL()) {
    const pool = getPool();
    const client = await pool.connect();
    try {
      const result = await client.query(
        `SELECT id FROM users
         WHERE whatsapp_verified = TRUE AND whatsapp_phone IN ($1, $2)
         LIMIT 1`,
        [variants[0], variants[1] ?? variants[0]],
      );
      return (result.rows[0] as UserLookupResult) ?? null;
    } finally {
      client.release();
    }
  }

  const db = getDatabase();
  const row = await db.get(
    `SELECT id FROM users
     WHERE whatsapp_verified = 1 AND whatsapp_phone IN (?, ?)
     LIMIT 1`,
    [variants[0], variants[1] ?? variants[0]],
  );
  return (row as UserLookupResult) ?? null;
};

/**
 * Language for messages to a WhatsApp sender: the linked user's stored
 * locale, else pt-BR (an unlinked number tells us nothing about its owner).
 */
export const getWhatsappSenderLocale = async (phone: string): Promise<Locale> => {
  try {
    const user = await findUserByWhatsappPhone(phone);
    return user ? await getUserLocale(user.id) : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
};

// ---------------------------------------------------------------------------
// Media helpers
// ---------------------------------------------------------------------------

const isPdfMimeType = (mimeType: string): boolean =>
  mimeType.toLowerCase() === 'application/pdf' || mimeType.toLowerCase().endsWith('/pdf');

// ---------------------------------------------------------------------------
// Core message processor
// ---------------------------------------------------------------------------

/** Reply to a Grátis user (the WhatsApp channel is in the Pro plan), or to a single-plan account without access. */
const whatsappProRequiredMessage = (locale: Locale, blocked: boolean): string => {
  const appUrl = (process.env.FRONTEND_URL || 'https://app.jarvi.life').split(',')[0].trim();
  if (blocked) return t(locale, 'whatsapp.subscriptionRequired', { url: appUrl });
  return t(locale, 'whatsapp.proRequired', { url: `${appUrl}/?plano=pro` });
};

const processAggregatedInboxPayload = async (
  from: string,
  aggregatedInbox: AggregatedInboxPayload,
): Promise<void> => {
  const { content, mediaItems, messageSid } = aggregatedInbox;
  // Unknown until the sender is matched to a user; the catch below uses it too.
  let locale: Locale = DEFAULT_LOCALE;

  try {
    const user = await findUserByWhatsappPhone(from);

    if (!user) {
      await sendTextMessage(from, t(locale, 'whatsapp.unlinkedNumber'));
      return;
    }

    locale = await getUserLocale(user.id);

    // Tarefas pelo WhatsApp are Pro. Answered before any media is processed,
    // so a Grátis message costs nothing.
    if (!(await isProUser(user.id))) {
      await sendTextMessage(from, whatsappProRequiredMessage(locale, await offerBlocksSync(user.id)));
      return;
    }

    const redis = await whatsappQueue.client;
    const mediaParts: string[] = [];
    const failedMediaLabels: string[] = [];

    // Transcribe/describe media first — audio usually carries the main intent;
    // trailing text is often supplemental context (follow-up, reminders, etc.).
    for (const mediaItem of mediaItems) {
      const { url, contentType } = mediaItem;
      try {
        if (contentType.startsWith('audio/')) {
          await sendTextMessage(from, t(locale, 'whatsapp.thinking'));
          const buffer = await downloadMedia(url);
          const transcription = await transcribeAudio(buffer, contentType, { locale });
          mediaParts.push(t(locale, 'whatsapp.markers.audio', { text: transcription }));
        } else if (contentType.startsWith('image/')) {
          await sendTextMessage(from, t(locale, 'whatsapp.thinking'));
          const buffer = await downloadMedia(url);
          const description = await analyzeImageForChat(buffer, contentType, locale);
          mediaParts.push(t(locale, 'whatsapp.markers.image', { text: description }));
        } else if (isPdfMimeType(contentType)) {
          const buffer = await downloadMedia(url);
          const pdfText = await extractTextFromPdfBuffer(buffer);
          if (pdfText) mediaParts.push(t(locale, 'whatsapp.markers.pdf', { text: pdfText }));
        }
      } catch (mediaError) {
        console.error('Failed to process media item:', {
          url,
          contentType,
          error: mediaError instanceof Error ? mediaError.message : String(mediaError),
        });
        const label = contentType.startsWith('audio/')
          ? t(locale, 'whatsapp.markers.mediaLabels.audio')
          : contentType.startsWith('image/')
            ? t(locale, 'whatsapp.markers.mediaLabels.image')
            : t(locale, 'whatsapp.markers.mediaLabels.file');
        failedMediaLabels.push(label);
        mediaParts.push(t(locale, 'whatsapp.markers.mediaFailed', { label }));
      }
    }

    const originalText = content?.trim() || null;
    const textParts = [...mediaParts, ...(originalText ? [originalText] : [])];

    if (textParts.length === 0) {
      await sendTextMessage(from, t(locale, 'whatsapp.emptyMessage'));
      return;
    }

    let userMessage = textParts.join('\n\n');
    if (failedMediaLabels.length > 0) {
      const uniqueFailed = [...new Set(failedMediaLabels)];
      userMessage += `\n\n${t(locale, 'whatsapp.markers.systemNoteMediaFailed', {
        labels: formatList(uniqueFailed, locale),
      })}`;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const agentResponse = await runWhatsappAgent(user.id, userMessage, redis as any, {
      whatsappPhone: from,
      whatsappMessageSid: messageSid ?? undefined,
    });
    await sendTextMessage(from, agentResponse);
  } catch (error) {
    console.error('Failed to process WhatsApp message:', {
      from,
      error: error instanceof Error ? error.message : String(error),
    });
    const userMessage = isRequestTooLargeError(error)
      ? t(locale, 'whatsapp.errors.tooLarge')
      : isRateLimitError(error)
        ? t(locale, 'whatsapp.errors.rateLimited')
        : t(locale, 'whatsapp.errors.generic');
    try {
      await sendTextMessage(from, userMessage);
    } catch (sendError) {
      console.error('Failed to send WhatsApp error notification:', sendError);
    }
  }
};

// ---------------------------------------------------------------------------
// Worker setup
// ---------------------------------------------------------------------------

const processMessageJob = async (jobData: WhatsappMessageJob): Promise<void> => {
  const { from } = jobData;
  const aggregatedInbox = await consumeAggregatedInbox(from);
  if (!aggregatedInbox) return;
  await processAggregatedInboxPayload(from, aggregatedInbox);
};

export const processIncomingWhatsappMessageDirect = async (
  input: WhatsappIncomingMessage,
): Promise<void> => {
  const from = input.from.trim();
  if (!from) return;
  const content = input.content?.trim() || null;
  const mediaItems = uniqueMediaItems(input.mediaItems || []);
  await processAggregatedInboxPayload(from, {
    content,
    latestContent: content,
    mediaItems,
    messageSid: input.messageSid || null,
  });
};

export const initializeWhatsappWorker = (): Worker<WhatsappMessageJob> => {
  if (whatsappWorker) return whatsappWorker;

  whatsappWorker = new Worker<WhatsappMessageJob>(
    'whatsapp-messages',
    async (job) => {
      await processMessageJob(job.data);
    },
    { connection: queueConnection },
  );

  whatsappWorker.on('failed', (job, error) => {
    console.error('WhatsApp worker job failed:', {
      jobId: job?.id,
      error: error.message,
    });
  });

  return whatsappWorker;
};

export const getWhatsappWorker = (): Worker<WhatsappMessageJob> | null => whatsappWorker;
