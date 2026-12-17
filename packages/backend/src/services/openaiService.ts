import { randomUUID } from 'crypto';
import OpenAI from 'openai';
import { PostHogOpenAI } from '@posthog/ai/openai';
import { toFile } from 'openai/uploads';
import { getPostHogClient, isEvalAnalyticsDistinctId } from './posthogService';
import { DEFAULT_LOCALE, getUserLocale, localeLanguage, t, type Locale } from '../i18n';
import { capitalizeTaskTitle } from '../utils/taskTitle';
import { decideNextQuestion, type TriadPolicy } from './agent/core/nextQuestion';
import {
  chatCompletionsSamplingParams,
  getChatTitleModel,
  getNoteSummaryModel,
  getNoteTaskMatchModel,
  getTextRewriteModel,
} from './agent/core/models';
import type { AgentTriadField } from './agent/core/types';

export interface ExtractedTask {
  title: string;
  description: string | null;
  priority: 'low' | 'medium' | 'high' | null;
  due_date: string | null;
  time: string | null;
  category: string | null;
  is_task: boolean;
}

// Every prompt below has a pt-BR version (the original, kept byte-identical so
// its prompt cache keeps working) and an en-US one. `promptFor` picks it.
const promptFor = (locale: Locale | undefined, ptBR: string, enUS: string): string =>
  locale === 'en-US' ? enUS : ptBR;

/**
 * The locale a call runs in: the one the caller passed, else the user's
 * stored one (`users.locale`) when the caller only knows the user, else pt-BR.
 */
const resolveCallLocale = async (
  locale: Locale | undefined,
  userId: string | undefined,
): Promise<Locale> => locale ?? (userId ? await getUserLocale(userId) : DEFAULT_LOCALE);

const TASK_SYSTEM_PROMPT = `Você é um assistente que extrai tarefas em português.
Retorne sempre JSON válido com os campos:
{
  "title": "string",
  "description": "string | null",
  "priority": "low | medium | high | null",
  "due_date": "ISO 8601 string | null",
  "time": "HH:MM | null",
  "category": "string | null",
  "is_task": boolean
}

Regras:
- title curto e objetivo (obrigatório quando is_task = true)
- Se não parecer tarefa, retorne is_task = false
- Nunca inclua markdown nem texto fora do JSON`;

const TASK_SYSTEM_PROMPT_EN = `You extract tasks and write them in US English.
Always return valid JSON with the fields:
{
  "title": "string",
  "description": "string | null",
  "priority": "low | medium | high | null",
  "due_date": "ISO 8601 string | null",
  "time": "HH:MM | null",
  "category": "string | null",
  "is_task": boolean
}

Rules:
- title short and to the point (required when is_task = true)
- If it doesn't look like a task, return is_task = false
- Never include markdown or text outside the JSON`;

const MEMORY_UPDATE_SYSTEM_PROMPT = `Você mantém o perfil de memória de um usuário.
Analise a mensagem e verifique se contém informação pessoal nova:
nomes de pessoas ou animais, relacionamentos, localização, preferências, hábitos, eventos, datas importantes, contexto profissional ou pessoal.

Retorne sempre JSON válido:
{ "has_new_info": boolean, "updated_memory": "string | null" }

Se has_new_info = true: updated_memory deve conter a memória completa atualizada, mesclando a anterior com as novas informações. Escreva em terceira pessoa, em português brasileiro.
Se has_new_info = false: updated_memory = null.
Nunca inclua markdown nem texto fora do JSON.`;

const MEMORY_UPDATE_SYSTEM_PROMPT_EN = `You maintain a user's memory profile.
Read the message and check whether it has new personal information:
names of people or pets, relationships, location, preferences, habits, events, important dates, work or personal context.

Always return valid JSON:
{ "has_new_info": boolean, "updated_memory": "string | null" }

If has_new_info = true: updated_memory must hold the complete updated memory, merging the previous one with the new information. Write in the third person, in US English.
If has_new_info = false: updated_memory = null.
Never include markdown or text outside the JSON.`;

/**
 * Manually-versioned identifier for the onboarding prompts in this file,
 * attached to their AI traces so a copy change can be segmented in PostHog.
 * Bump it whenever an onboarding prompt or the deterministic follow-up copy
 * below changes.
 */
export const ONBOARDING_PROMPT_VERSION = '2026-11-03.1';

// Same wrapper-with-fallback pattern as runAgent.ts and core/memory.ts: when
// PostHog is configured these calls emit $ai_generation events (tagged with
// `span`) so their cost and output are visible; otherwise the pure SDK is used.
let openaiClient: OpenAI | null = null;

const getOpenAIClient = (): OpenAI => {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY environment variable is required');
  }

  if (!openaiClient) {
    const posthog = getPostHogClient();
    openaiClient = posthog
      ? new PostHogOpenAI({ apiKey: process.env.OPENAI_API_KEY, posthog })
      : new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  }

  return openaiClient;
};

/** Identity and trace attribution for the PostHog AI observability events. */
export interface AiTelemetryOptions {
  /** Used for evaluation exclusions. Authenticated traces use userId. */
  email?: string;
  userId?: string;
  /** Groups several calls of the same flow into a single trace. */
  traceId?: string;
}

type OpenAiSpan =
  | 'task_extraction_text'
  | 'task_extraction_image'
  | 'image_description'
  | 'memory_whatsapp'
  | 'onboarding_task_extraction'
  | 'onboarding_follow_up_order'
  | 'note_summary'
  | 'note_task_matches'
  | 'note_transcription'
  | 'text_rewrite'
  | 'chat_title'
  | 'watch_voice_task';

interface PosthogCallParams {
  posthogDistinctId?: string;
  posthogTraceId?: string;
  posthogProperties?: Record<string, unknown>;
}

const buildPosthogParams = (
  span: OpenAiSpan,
  identity?: AiTelemetryOptions,
  extraProperties?: Record<string, unknown>,
): PosthogCallParams => {
  if (!getPostHogClient()) return {};
  if (identity?.email && isEvalAnalyticsDistinctId(identity.email)) return {};

  const params: PosthogCallParams = {
    posthogTraceId: identity?.traceId ?? randomUUID(),
    posthogProperties: {
      span,
      environment: process.env.NODE_ENV ?? 'development',
      ...(identity?.userId ? { user_id: identity.userId } : {}),
      ...extraProperties,
    },
  };

  if (identity?.userId) params.posthogDistinctId = identity.userId;
  return params;
};

const safeJsonParse = (value: string | null | undefined): Record<string, unknown> => {
  if (!value) return {};

  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

const toTwoDigits = (value: number): string => value.toString().padStart(2, '0');

const isValidDateParts = (year: number, month: number, day: number): boolean => {
  if (year < 1900 || year > 2100) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;

  const candidate = new Date(year, month - 1, day);
  return (
    candidate.getFullYear() === year &&
    candidate.getMonth() === month - 1 &&
    candidate.getDate() === day
  );
};

const toDateOnlyString = (year: number, month: number, day: number): string =>
  `${year}-${toTwoDigits(month)}-${toTwoDigits(day)}`;

/**
 * Model output → YYYY-MM-DD. A slashed date is day-first for pt-BR
 * ("05/06/2026" = June 5) and month-first for en-US ("05/06/2026" = May 6).
 */
const normalizeDueDate = (rawDueDate: string | null, locale: Locale = DEFAULT_LOCALE): string | null => {
  if (!rawDueDate) return null;

  const normalized = rawDueDate.trim();
  if (!normalized) return null;

  const isoMatch = normalized.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    const [, year, month, day] = isoMatch;
    const yearNumber = Number(year);
    const monthNumber = Number(month);
    const dayNumber = Number(day);
    if (isValidDateParts(yearNumber, monthNumber, dayNumber)) {
      return toDateOnlyString(yearNumber, monthNumber, dayNumber);
    }
  }

  const brDateMatch = normalized.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (brDateMatch) {
    const monthFirst = locale === 'en-US';
    const dayNumber = Number(monthFirst ? brDateMatch[2] : brDateMatch[1]);
    const monthNumber = Number(monthFirst ? brDateMatch[1] : brDateMatch[2]);
    const rawYear = Number(brDateMatch[3]);
    const yearNumber = brDateMatch[3].length === 2 ? 2000 + rawYear : rawYear;
    if (isValidDateParts(yearNumber, monthNumber, dayNumber)) {
      return toDateOnlyString(yearNumber, monthNumber, dayNumber);
    }
  }

  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) return null;

  return toDateOnlyString(parsed.getFullYear(), parsed.getMonth() + 1, parsed.getDate());
};

const normalizeToken = (value: string): string =>
  value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

const plusDaysAsDateOnly = (days: number): string => {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + days);
  return toDateOnlyString(date.getFullYear(), date.getMonth() + 1, date.getDate());
};

const monthNameMap: Record<string, number> = {
  janeiro: 1,
  fevereiro: 2,
  marco: 3,
  abril: 4,
  maio: 5,
  junho: 6,
  julho: 7,
  agosto: 8,
  setembro: 9,
  outubro: 10,
  novembro: 11,
  dezembro: 12,
};

const englishMonthMap: Record<string, number> = {
  january: 1, jan: 1,
  february: 2, feb: 2,
  march: 3, mar: 3,
  april: 4, apr: 4,
  may: 5,
  june: 6, jun: 6,
  july: 7, jul: 7,
  august: 8, aug: 8,
  september: 9, sep: 9, sept: 9,
  october: 10, oct: 10,
  november: 11, nov: 11,
  december: 12, dec: 12,
};

const ENGLISH_MONTH_WORDS = Object.keys(englishMonthMap).join('|');

/** English relative days and "May 5" / "5 May" / "May 5th, 2027". Numeric dates are month-first. */
const extractEnglishDueDate = (trimmed: string): string | null => {
  if (/\bday after tomorrow\b/.test(trimmed)) return plusDaysAsDateOnly(2);
  if (/\btomorrow\b/.test(trimmed)) return plusDaysAsDateOnly(1);
  if (/\btoday\b|\btonight\b/.test(trimmed)) return plusDaysAsDateOnly(0);

  const fullDateMatch = trimmed.match(/\b(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})\b/);
  if (fullDateMatch) {
    const month = Number(fullDateMatch[1]);
    const day = Number(fullDateMatch[2]);
    const yearRaw = Number(fullDateMatch[3]);
    const year = fullDateMatch[3].length === 2 ? 2000 + yearRaw : yearRaw;
    if (isValidDateParts(year, month, day)) return toDateOnlyString(year, month, day);
  }

  const monthDay = new RegExp(
    `\\b(${ENGLISH_MONTH_WORDS})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`,
  ).exec(trimmed);
  const dayMonth = monthDay
    ? null
    : new RegExp(
        `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${ENGLISH_MONTH_WORDS})\\b(?:,?\\s+(\\d{4}))?`,
      ).exec(trimmed);
  const parts = monthDay
    ? { month: englishMonthMap[monthDay[1]], day: Number(monthDay[2]), year: monthDay[3] }
    : dayMonth
      ? { month: englishMonthMap[dayMonth[2]], day: Number(dayMonth[1]), year: dayMonth[3] }
      : null;
  if (parts?.month) {
    const year = parts.year ? Number(parts.year) : new Date().getFullYear();
    if (isValidDateParts(year, parts.month, parts.day)) return toDateOnlyString(year, parts.month, parts.day);
  }
  return null;
};

const extractDueDateFromNormalizedText = (
  normalizedText: string,
  locale: Locale = DEFAULT_LOCALE,
): string | null => {
  const trimmed = normalizedText.trim();
  if (!trimmed) return null;
  if (locale === 'en-US') {
    const english = extractEnglishDueDate(trimmed);
    if (english) return english;
    // Portuguese words still count ("amanhã", "dia 5 de maio"), but a numeric
    // date was already read month-first above.
    if (/\b\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}\b/.test(trimmed)) return null;
  }

  if (/\bdepois de amanha\b/.test(trimmed)) {
    return plusDaysAsDateOnly(2);
  }
  if (/\bamanha\b/.test(trimmed)) {
    return plusDaysAsDateOnly(1);
  }
  if (/\bhoje\b/.test(trimmed)) {
    return plusDaysAsDateOnly(0);
  }

  const fullDateMatch = trimmed.match(/\b(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})\b/);
  if (fullDateMatch) {
    const day = Number(fullDateMatch[1]);
    const month = Number(fullDateMatch[2]);
    const yearRaw = Number(fullDateMatch[3]);
    const year = fullDateMatch[3].length === 2 ? 2000 + yearRaw : yearRaw;
    if (isValidDateParts(year, month, day)) {
      return toDateOnlyString(year, month, day);
    }
  }

  const textualDateMatch = trimmed.match(
    /\bdia\s+(\d{1,2})\s+de\s+([a-z]+)(?:\s+de\s+(\d{4}))?\b/
  );
  if (textualDateMatch) {
    const day = Number(textualDateMatch[1]);
    const monthName = textualDateMatch[2];
    const month = monthNameMap[monthName];
    const year = textualDateMatch[3] ? Number(textualDateMatch[3]) : new Date().getFullYear();

    if (month && isValidDateParts(year, month, day)) {
      return toDateOnlyString(year, month, day);
    }
  }

  return null;
};

const isDateOnlyInstruction = (normalizedText: string, locale: Locale): boolean =>
  /^(hoje|amanha|depois de amanha)$/.test(normalizedText) ||
  (locale === 'en-US' && /^(today|tonight|tomorrow|(the )?day after tomorrow)$/.test(normalizedText)) ||
  /^dia\s+\d{1,2}(?:\s+de\s+[a-z]+(?:\s+de\s+\d{4})?)?$/.test(normalizedText) ||
  /^\d{1,2}[\/\-]\d{1,2}(?:[\/\-]\d{2,4})?$/.test(normalizedText);

const hasDirectDateInstructionPattern = (normalizedText: string, locale: Locale): boolean =>
  /\b(pra|para)\s+(hoje|amanha|depois de amanha)\b/.test(normalizedText) ||
  /\b(pra|para)\s+dia\s+\d{1,2}(?:\s+de\s+[a-z]+(?:\s+de\s+\d{4})?)?\b/.test(normalizedText) ||
  /\b(pra|para)\s+\d{1,2}[\/\-]\d{1,2}(?:[\/\-]\d{2,4})?\b/.test(normalizedText) ||
  (locale === 'en-US' && hasEnglishDateInstructionPattern(normalizedText));

const hasEnglishDateInstructionPattern = (normalizedText: string): boolean =>
  /\b(for|by|on|due)\s+(today|tonight|tomorrow|the day after tomorrow)\b/.test(normalizedText) ||
  new RegExp(`\\b(for|by|on|due)\\s+(${ENGLISH_MONTH_WORDS})\\.?\\s+\\d{1,2}\\b`).test(normalizedText) ||
  /\b(for|by|on|due)\s+\d{1,2}[\/\-]\d{1,2}(?:[\/\-]\d{2,4})?\b/.test(normalizedText);

const isInstructionLikeText = (normalizedText: string, locale: Locale): boolean => {
  if (isDateOnlyInstruction(normalizedText, locale) || hasDirectDateInstructionPattern(normalizedText, locale)) {
    return true;
  }

  return (
    /\b(crie|criar|cria|coloque|coloca|ajuste|ajusta|mude|muda|altere|altera|lembre|lembra|agende|agenda|pagar|pague|faca|fazer|deixe|deixa|vencimento|vencer)\b/.test(
      normalizedText
    ) ||
    (locale === 'en-US' &&
      /\b(create|add|put|set|change|move|remind|schedule|pay|do|make|due|deadline)\b/.test(normalizedText))
  );
};

/**
 * The due date the user stated in an instruction line. Portuguese and English
 * words are both read; a numeric date is day-first for pt-BR and month-first
 * for en-US.
 */
export const extractExplicitDueDateFromText = (
  text: string,
  locale: Locale = DEFAULT_LOCALE,
): string | null => {
  const normalizedText = normalizeToken(text);
  if (!normalizedText.trim()) return null;

  const segments = normalizedText
    .split(/\n+/)
    .map((segment) => segment.trim())
    .filter(Boolean);

  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    if (!isInstructionLikeText(segment, locale)) continue;

    const dueDate = extractDueDateFromNormalizedText(segment, locale);
    if (dueDate) return dueDate;
  }

  return null;
};

const normalizeExtractedTask = (
  input: Record<string, unknown>,
  locale: Locale = DEFAULT_LOCALE,
): ExtractedTask => {
  const rawTitle = typeof input.title === 'string' ? input.title.trim() : '';
  const rawDescription = typeof input.description === 'string' ? input.description.trim() : null;
  const rawCategory = typeof input.category === 'string' ? input.category.trim() : null;
  const rawDueDate = typeof input.due_date === 'string' ? input.due_date.trim() : null;
  const rawTime = typeof input.time === 'string' ? input.time.trim() : null;
  const rawPriority = typeof input.priority === 'string' ? input.priority.trim().toLowerCase() : null;
  const rawIsTask = input.is_task === true;

  const priority: ExtractedTask['priority'] =
    rawPriority === 'low' || rawPriority === 'medium' || rawPriority === 'high'
      ? rawPriority
      : null;

  const due_date = normalizeDueDate(rawDueDate, locale);
  const time = rawTime && /^\d{2}:\d{2}$/.test(rawTime) ? rawTime : null;
  const title = rawTitle || '';
  const is_task = rawIsTask && title.length > 0;

  return {
    title,
    description: rawDescription && rawDescription.length > 0 ? rawDescription : null,
    priority,
    due_date,
    time,
    category: rawCategory && rawCategory.length > 0 ? rawCategory : null,
    is_task,
  };
};

/**
 * Whisper picks the decoder from the file name, so the extension must match
 * the container. Browsers' MediaRecorder sends `audio/webm;codecs=opus`
 * (Chrome/Firefox) or `audio/mp4` (Safari); WhatsApp sends OGG. Anything
 * unknown keeps the historical `ogg` fallback.
 */
const audioFileExtension = (mimeType: string): string => {
  const mime = mimeType.toLowerCase();
  if (mime.includes('webm')) return 'webm';
  if (mime.includes('m4a')) return 'm4a';
  if (mime.includes('mp4')) return 'mp4';
  if (mime.includes('mpeg') || mime.includes('mp3')) return 'mp3';
  if (mime.includes('wav')) return 'wav';
  return 'ogg';
};

export interface TranscribeAudioOptions {
  /** Text the audio continues from (e.g. the previous segment's tail). */
  prompt?: string;
  /** Defaults to whisper-1. */
  model?: string;
  /** PostHog attribution; only the Notas flow passes it. */
  telemetry?: AiTelemetryOptions;
  /**
   * Drop the parts Whisper itself flags as non-speech. On silence whisper-1
   * invents YouTube outros ("Inscreva-se no canal…") with no_speech_prob ≈ 0.9,
   * while real speech scores ≈ 0.02. Only applies to whisper-1, the one model
   * that returns per-segment probabilities (verbose_json).
   */
  dropNoSpeech?: boolean;
  /** ISO-639-1 language of the speech; wins over `locale`. */
  language?: string;
  /** PostHog span for the call. Defaults to the Notas one. */
  span?: OpenAiSpan;
  /**
   * The speaker's language (the user's locale). Whisper is told the language
   * so short clips are not misread as another one; pt-BR by default.
   */
  locale?: Locale;
}

/** Whisper segments at or above this no_speech_prob are treated as silence. */
const NO_SPEECH_THRESHOLD = 0.8;

export const transcribeAudio = async (
  audioBuffer: Buffer,
  mimeType: string,
  options: TranscribeAudioOptions = {},
): Promise<string> => {
  const openai = getOpenAIClient();
  const ext = audioFileExtension(mimeType);
  const file = await toFile(audioBuffer, `audio.${ext}`, { type: mimeType });
  const prompt = options.prompt?.trim();
  const model = options.model || 'whisper-1';
  const params = {
    file,
    model,
    language: options.language || localeLanguage(options.locale ?? DEFAULT_LOCALE),
    ...(prompt ? { prompt } : {}),
    ...(options.telemetry
      ? buildPosthogParams(options.span ?? 'note_transcription', options.telemetry)
      : {}),
  };

  if (options.dropNoSpeech && model === 'whisper-1') {
    const verbose = await openai.audio.transcriptions.create({
      ...params,
      response_format: 'verbose_json',
    });
    if (!verbose.segments) return verbose.text;
    return verbose.segments
      .filter((segment) => segment.no_speech_prob < NO_SPEECH_THRESHOLD)
      .map((segment) => segment.text.trim())
      .filter(Boolean)
      .join(' ');
  }

  const transcription = await openai.audio.transcriptions.create(params);
  return transcription.text;
};

const NOTE_SUMMARY_MAX_COMPLETION_TOKENS = 8000;
const NOTE_SUMMARY_CONCISE_RETRY =
  '\n\nSua resposta anterior passou do limite de tamanho. Seja mais conciso: no máximo 8 itens por seção.';
const NOTE_SUMMARY_CONCISE_RETRY_EN =
  '\n\nYour previous answer went over the size limit. Be more concise: at most 8 items per section.';

/**
 * Notas: one JSON-mode completion for the note summary. The prompt and the
 * parsing live in `noteService`; this only owns the client and telemetry.
 * A reply cut off by the token cap is invalid JSON, so it is retried once
 * with a "be concise" instruction. Throws when the call fails or returns no
 * JSON object.
 */
export const createNoteSummaryCompletion = async (
  messages: { system: string; user: string },
  telemetry?: AiTelemetryOptions,
  locale?: Locale,
): Promise<Record<string, unknown>> => {
  const openai = getOpenAIClient();
  const model = getNoteSummaryModel();
  const conciseRetry = promptFor(locale, NOTE_SUMMARY_CONCISE_RETRY, NOTE_SUMMARY_CONCISE_RETRY_EN);

  let finishReason: string | undefined;
  for (const concise of [false, true]) {
    const response = await openai.chat.completions.create({
      model,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: concise ? `${messages.system}${conciseRetry}` : messages.system,
        },
        { role: 'user', content: messages.user },
      ],
      max_completion_tokens: NOTE_SUMMARY_MAX_COMPLETION_TOKENS,
      ...chatCompletionsSamplingParams(model),
      ...buildPosthogParams('note_summary', telemetry),
    });

    finishReason = response.choices[0]?.finish_reason;
    const parsed = safeJsonParse(response.choices[0]?.message?.content);
    if (Object.keys(parsed).length > 0) return parsed;
    if (finishReason !== 'length') break;
  }
  throw new Error(`Note summary returned no JSON (finish_reason=${finishReason ?? 'unknown'})`);
};

const NOTE_TASK_MATCH_MAX_COMPLETION_TOKENS = 1500;
/** The dialog waits for this call: past it, the texts' own matches are used. */
const NOTE_TASK_MATCH_TIMEOUT_MS = 15_000;

/**
 * Notas: one JSON-mode completion that says which next steps the user already
 * has as open tasks. The prompt and the parsing live in `noteService`; this
 * only owns the client and telemetry. No retry: the caller falls back to the
 * texts' own matches. Throws when the call fails.
 */
export const createNoteTaskMatchCompletion = async (
  messages: { system: string; user: string },
  telemetry?: AiTelemetryOptions,
): Promise<Record<string, unknown>> => {
  const openai = getOpenAIClient();
  const model = getNoteTaskMatchModel();
  const response = await openai.chat.completions.create(
    {
      model,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: messages.system },
        { role: 'user', content: messages.user },
      ],
      max_completion_tokens: NOTE_TASK_MATCH_MAX_COMPLETION_TOKENS,
      ...chatCompletionsSamplingParams(model),
      ...buildPosthogParams('note_task_matches', telemetry),
    },
    { timeout: NOTE_TASK_MATCH_TIMEOUT_MS, maxRetries: 0 },
  );
  return safeJsonParse(response.choices[0]?.message?.content);
};

const TEXT_REWRITE_MAX_COMPLETION_TOKENS = 4000;

/**
 * Editor AI actions: one JSON-mode completion that returns `{ "text": ... }`.
 * The prompts live in `textRewriteService`; this only owns the client and
 * telemetry. Throws when the call fails or returns no text.
 */
export const createTextRewriteCompletion = async (
  messages: { system: string; user: string },
  telemetry?: AiTelemetryOptions,
  extraProperties?: Record<string, unknown>,
): Promise<string> => {
  const openai = getOpenAIClient();
  const model = getTextRewriteModel();
  const response = await openai.chat.completions.create({
    model,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: messages.system },
      { role: 'user', content: messages.user },
    ],
    max_completion_tokens: TEXT_REWRITE_MAX_COMPLETION_TOKENS,
    ...chatCompletionsSamplingParams(model),
    ...buildPosthogParams('text_rewrite', telemetry, extraProperties),
  });
  const parsed = safeJsonParse(response.choices[0]?.message?.content);
  const text = typeof parsed.text === 'string' ? parsed.text.trim() : '';
  if (!text) {
    throw new Error(
      `Text rewrite returned no text (finish_reason=${response.choices[0]?.finish_reason ?? 'unknown'})`,
    );
  }
  return text;
};

const CHAT_TITLE_MAX_COMPLETION_TOKENS = 200;

/**
 * Chats: one JSON-mode completion for a new conversation's title
 * (`{ "title": ... }`). The prompt and the parsing live in
 * `chatHistoryService`; this only owns the client and telemetry. Throws when
 * the call fails.
 */
export const createChatTitleCompletion = async (
  messages: { system: string; user: string },
  telemetry?: AiTelemetryOptions,
): Promise<Record<string, unknown>> => {
  const openai = getOpenAIClient();
  const model = getChatTitleModel();
  const response = await openai.chat.completions.create({
    model,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: messages.system },
      { role: 'user', content: messages.user },
    ],
    max_completion_tokens: CHAT_TITLE_MAX_COMPLETION_TOKENS,
    ...chatCompletionsSamplingParams(model),
    ...buildPosthogParams('chat_title', telemetry),
  });
  return safeJsonParse(response.choices[0]?.message?.content);
};

/**
 * Apple Watch: one JSON-mode completion that turns what was said into one
 * task (`{ title, due_date, time }`). The prompt and the parsing live in
 * `watchVoiceTaskService`; this only owns the client and telemetry. Throws
 * when the call fails.
 */
export const createWatchVoiceTaskCompletion = async (
  messages: { system: string; user: string },
  telemetry?: AiTelemetryOptions,
): Promise<Record<string, unknown>> => {
  const openai = getOpenAIClient();
  const response = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    response_format: { type: 'json_object' },
    temperature: 0,
    messages: [
      { role: 'system', content: messages.system },
      { role: 'user', content: messages.user },
    ],
    ...buildPosthogParams('watch_voice_task', telemetry),
  });
  return safeJsonParse(response.choices[0]?.message?.content);
};

export interface ExtractionOptions {
  memoryContext?: string;
  timezone?: string;
  /** Output language; without it, the user's stored locale when `userId` is known, else pt-BR. */
  locale?: Locale;
}

/**
 * "Now" for the prompts. pt-BR keeps its historical "dd/mm/aaaa, HH:MM"; en-US
 * gets an unambiguous "YYYY-MM-DD HH:MM (Weekday)" so the model never reads a
 * day-first date as month-first.
 */
const buildDateTimeString = (timezone?: string, locale: Locale = DEFAULT_LOCALE): string => {
  const tz = timezone || 'America/Sao_Paulo';
  if (locale === 'en-US') {
    try {
      const parts = Object.fromEntries(
        new Intl.DateTimeFormat('en-US', {
          timeZone: tz,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          weekday: 'long',
          hourCycle: 'h23',
        })
          .formatToParts(new Date())
          .map((part) => [part.type, part.value]),
      );
      return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} (${parts.weekday})`;
    } catch {
      return new Date().toISOString();
    }
  }
  try {
    return new Date().toLocaleString('pt-BR', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return new Date().toISOString();
  }
};

const memorySectionFor = (memoryContext: string | undefined, locale: Locale): string =>
  memoryContext
    ? promptFor(
        locale,
        `\nContexto sobre o usuário (use para enriquecer título e descrição):\n${memoryContext}`,
        `\nContext about the user (use it to enrich the title and description):\n${memoryContext}`,
      )
    : '';

const taskSystemPrompt = (memorySection: string, now: string, locale: Locale): string =>
  promptFor(
    locale,
    `${TASK_SYSTEM_PROMPT}${memorySection}\nData/hora atual: ${now}`,
    `${TASK_SYSTEM_PROMPT_EN}${memorySection}\nCurrent date/time: ${now}`,
  );

export const extractTaskFromText = async (
  text: string,
  options?: ExtractionOptions,
): Promise<ExtractedTask> => {
  const openai = getOpenAIClient();
  const locale = options?.locale ?? DEFAULT_LOCALE;
  const now = buildDateTimeString(options?.timezone, locale);
  const memorySection = memorySectionFor(options?.memoryContext, locale);

  const response = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: taskSystemPrompt(memorySection, now, locale) },
      { role: 'user', content: text },
    ],
    ...buildPosthogParams('task_extraction_text'),
  });

  return normalizeExtractedTask(safeJsonParse(response.choices[0]?.message?.content), locale);
};

export const extractTaskFromImage = async (
  imageBuffer: Buffer,
  mimeType: string,
  options?: ExtractionOptions,
): Promise<ExtractedTask> => {
  const openai = getOpenAIClient();
  const locale = options?.locale ?? DEFAULT_LOCALE;
  const now = buildDateTimeString(options?.timezone, locale);
  const base64Image = imageBuffer.toString('base64');
  const memorySection = memorySectionFor(options?.memoryContext, locale);

  const response = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: taskSystemPrompt(memorySection, now, locale) },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: promptFor(locale, 'Extraia uma tarefa a partir desta imagem.', 'Extract a task from this image.'),
          },
          {
            type: 'image_url',
            image_url: {
              url: `data:${mimeType};base64,${base64Image}`,
            },
          },
        ],
      },
    ],
    ...buildPosthogParams('task_extraction_image'),
  });

  return normalizeExtractedTask(safeJsonParse(response.choices[0]?.message?.content), locale);
};

const IMAGE_DESCRIPTION_PROMPT =
  'Descreva o conteúdo desta imagem em português, de forma concisa (máximo 4 linhas). Transcreva TEXTUALMENTE qualquer texto identificável visível (nomes de música/produto/empresa, títulos, datas, valores, nomes de pessoas) — esses identificadores são essenciais para nomear a tarefa. Em seguida, aponte qualquer tarefa, compromisso, lembrete ou ação que o usuário possa querer registrar.';

const IMAGE_DESCRIPTION_PROMPT_EN =
  "Describe what's in this image in US English, concisely (4 lines max). Transcribe VERBATIM any readable text you can see (song/product/company names, titles, dates, amounts, people's names) — these identifiers are essential to name the task. Then point out any task, appointment, reminder or action the user may want to record.";

/** A short description of an image for the agent, in the user's language (`locale`, pt-BR by default). */
export const analyzeImageForChat = async (
  imageBuffer: Buffer,
  mimeType: string,
  locale: Locale = DEFAULT_LOCALE,
): Promise<string> => {
  const openai = getOpenAIClient();
  const base64Image = imageBuffer.toString('base64');

  const response = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: promptFor(locale, IMAGE_DESCRIPTION_PROMPT, IMAGE_DESCRIPTION_PROMPT_EN),
          },
          {
            type: 'image_url',
            image_url: { url: `data:${mimeType};base64,${base64Image}` },
          },
        ],
      },
    ],
    max_tokens: 200,
    ...buildPosthogParams('image_description'),
  });

  return response.choices[0]?.message?.content?.trim() || t(locale, 'ai.image.unidentified');
};

export const updateMemoryFromWhatsappText = async (
  messageText: string,
  existingMemory: string,
  locale: Locale = DEFAULT_LOCALE,
): Promise<string | null> => {
  if (!messageText.trim()) return null;

  const openai = getOpenAIClient();

  const userContent = JSON.stringify({
    existing_memory: existingMemory || promptFor(locale, '(sem memória ainda)', '(no memory yet)'),
    whatsapp_message: messageText,
  });

  const response = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: promptFor(locale, MEMORY_UPDATE_SYSTEM_PROMPT, MEMORY_UPDATE_SYSTEM_PROMPT_EN) },
      { role: 'user', content: userContent },
    ],
    ...buildPosthogParams('memory_whatsapp'),
  });

  const parsed = safeJsonParse(response.choices[0]?.message?.content);
  if (parsed.has_new_info === true && typeof parsed.updated_memory === 'string' && parsed.updated_memory.trim()) {
    return parsed.updated_memory.trim();
  }

  return null;
};

export interface OnboardingExtractedTask {
  title: string;
  due_date: string | null;
  time: string | null;
}

const ONBOARDING_TASKS_PROMPT = `Você extrai as primeiras tarefas de um usuário novo, em português.
Retorne JSON válido:
{ "tasks": [ { "title": "string", "due_date": "YYYY-MM-DD | null", "time": "HH:MM | null" } ] }

Regras:
- Extraia no máximo 16 tarefas concretas (ações que a pessoa precisa fazer)
- title curto e objetivo, com a primeira letra maiúscula
- due_date SOMENTE se a pessoa escreveu um prazo explícito (hoje, amanhã, sexta, dia 23, 23/08). Senão null.
- time SOMENTE se mencionou horário. Senão null.
- NUNCA invente data, horário, "amanhã" ou 08:00. Agendar/marcar consulta sem prazo dito = due_date e time null.
- Ignore saudações e texto que não for tarefa
- Nunca inclua markdown nem texto fora do JSON`;

const ONBOARDING_TASKS_PROMPT_EN = `You extract a new user's first tasks and write them in US English.
Return valid JSON:
{ "tasks": [ { "title": "string", "due_date": "YYYY-MM-DD | null", "time": "HH:MM | null" } ] }

Rules:
- Extract at most 16 concrete tasks (things the person needs to do)
- title short and to the point, starting with a capital letter
- due_date ONLY if the person wrote an explicit deadline (today, tomorrow, Friday, the 23rd, 8/23). Otherwise null.
- time ONLY if they mentioned a time. Otherwise null. Use 24-hour HH:MM (3pm = 15:00).
- NEVER make up a date, a time, "tomorrow" or 08:00. Booking/scheduling an appointment with no stated deadline = due_date and time null.
- Ignore greetings and text that isn't a task
- Never include markdown or text outside the JSON`;

const HAS_EXPLICIT_WHEN =
  /\b(hoje|amanh[ãa]|depois de amanh[ãa]|segunda|ter[cç]a|quarta|quinta|sexta|s[áa]bado|domingo|semana que vem|pr[óo]xima semana|essa semana|este m[eê]s|fim do m[eê]s|dia\s+\d{1,2}|\d{1,2}\/\d{1,2}|\d{4}-\d{2}-\d{2}|às\s*\d|\d{1,2}h|\d{1,2}:\d{2})\b/i;

/** English counterpart of HAS_EXPLICIT_WHEN (checked for en-US users only). */
const HAS_EXPLICIT_WHEN_EN =
  /\b(today|tonight|tomorrow|day after tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|next week|this week|this month|end of (?:the )?month|this weekend|next month|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}|\d{1,2}(?:st|nd|rd|th)|\d{1,2}\/\d{1,2}|\d{4}-\d{2}-\d{2}|at\s+\d|\d{1,2}\s*(?:a\.?m\.?|p\.?m\.?)|\d{1,2}:\d{2}|noon|midnight)\b/i;

const withoutInventedSchedule = (
  tasks: OnboardingExtractedTask[],
  sourceText: string,
  locale: Locale = DEFAULT_LOCALE,
): OnboardingExtractedTask[] => {
  if (HAS_EXPLICIT_WHEN.test(sourceText)) return tasks;
  if (locale === 'en-US' && HAS_EXPLICIT_WHEN_EN.test(sourceText)) return tasks;
  return tasks.map((task) => ({ ...task, due_date: null, time: null }));
};

const fallbackTasksFromText = (text: string, locale: Locale = DEFAULT_LOCALE): OnboardingExtractedTask[] => {
  const lines = text
    .split(/[\n;•\-\u2013]+/)
    .map((line) => line.replace(/^\d+[\.)]\s*/, '').trim())
    .filter((line) => line.length >= 2)
    .slice(0, 16);

  return lines.map((title) => ({
    title: capitalizeTaskTitle(title.slice(0, 200), locale),
    due_date: null,
    time: null,
  }));
};

export const extractOnboardingTasks = async (
  text: string,
  options?: ExtractionOptions & AiTelemetryOptions,
): Promise<OnboardingExtractedTask[]> => {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const locale = await resolveCallLocale(options?.locale, options?.userId);

  try {
    const openai = getOpenAIClient();
    const now = buildDateTimeString(options?.timezone, locale);
    const response = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: promptFor(
            locale,
            `${ONBOARDING_TASKS_PROMPT}\nData/hora atual: ${now}`,
            `${ONBOARDING_TASKS_PROMPT_EN}\nCurrent date/time: ${now}`,
          ),
        },
        { role: 'user', content: trimmed },
      ],
      ...buildPosthogParams('onboarding_task_extraction', options, {
        onboarding_prompt_version: ONBOARDING_PROMPT_VERSION,
      }),
    });

    const parsed = safeJsonParse(response.choices[0]?.message?.content);
    const rawTasks = Array.isArray(parsed.tasks) ? parsed.tasks : [];
    const tasks: OnboardingExtractedTask[] = [];

    for (const item of rawTasks) {
      if (!item || typeof item !== 'object') continue;
      const row = item as Record<string, unknown>;
      const title = typeof row.title === 'string' ? capitalizeTaskTitle(row.title.trim(), locale) : '';
      if (!title) continue;
      const dueRaw = typeof row.due_date === 'string' ? row.due_date : null;
      const timeRaw = typeof row.time === 'string' ? row.time.trim() : '';
      tasks.push({
        title: title.slice(0, 200),
        due_date: normalizeDueDate(dueRaw, locale),
        time: timeRaw.length >= 4 ? timeRaw.slice(0, 5) : null,
      });
      if (tasks.length >= 16) break;
    }

    const resolved = tasks.length > 0 ? tasks : fallbackTasksFromText(trimmed, locale);
    return withoutInventedSchedule(resolved, trimmed, locale);
  } catch (error) {
    console.error('extractOnboardingTasks failed, using line fallback:', error);
    return fallbackTasksFromText(trimmed, locale);
  }
};

export type OnboardingFollowUp = {
  ack: string;
  question: string;
  choices: string[];
  taskTitle?: string;
  /** Task the question is about — lets the web echo it back for the backend fast path. */
  taskId?: string;
  field?: AgentTriadField;
  /** True when no first task needs a question: the journey can be closed right away. */
  settled?: boolean;
};

/** "Tudo pronto, criei suas primeiras tarefas." in the user's language. */
const readyAck = (locale: Locale): string => t(locale, 'ai.onboarding.readyAck');

type OnboardingTask = { id?: string; title: string; dueDate?: string | null; time?: string | null };

const ONBOARDING_ORDER_PROMPT = `Você é a Jarvi. As primeiras tarefas de um usuário novo JÁ foram criadas.
Sua única decisão é: por qual delas começar a conversa.

Responda SOMENTE JSON: { "start_with": número }

- start_with é o número da tarefa na lista (a primeira é 1).
- Comece pela mais urgente: prazo mais próximo, risco de multa ou de perder a data, saúde, ou algo que destrava as outras.
- Entre tarefas equivalentes, comece pela que a pessoa citou primeiro.
- Não escreva texto fora do JSON.`;

/**
 * Only the *order* is delegated to the model — the copy itself is composed
 * deterministically below, so a bad completion can never produce off-brand
 * wording. Any failure just starts with the first task.
 */
const pickStartingTaskIndex = async (
  tasks: OnboardingTask[],
  rawText: string,
  options?: AiTelemetryOptions,
): Promise<number> => {
  try {
    const openai = getOpenAIClient();
    const taskLines = tasks
      .map(
        (task, index) =>
          `${index + 1}. ${task.title}${task.dueDate ? ` (prazo: ${task.dueDate})` : ' (sem prazo)'}`,
      )
      .join('\n');

    const response = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: ONBOARDING_ORDER_PROMPT },
        {
          role: 'user',
          content: `Tarefas:\n${taskLines}\n\nTexto original da pessoa:\n${rawText.slice(0, 1500)}`,
        },
      ],
      ...buildPosthogParams('onboarding_follow_up_order', options, {
        onboarding_prompt_version: ONBOARDING_PROMPT_VERSION,
        task_count: tasks.length,
      }),
    });

    const parsed = safeJsonParse(response.choices[0]?.message?.content);
    const position = Number(parsed.start_with);
    if (!Number.isFinite(position)) return 0;

    const index = Math.trunc(position) - 1;
    return index >= 0 && index < tasks.length ? index : 0;
  } catch (error) {
    console.error('pickStartingTaskIndex failed, starting with the first task:', error);
    return 0;
  }
};

/**
 * The first question of the journey comes from the SAME tríade state machine
 * the chat uses afterwards (`agent/core/nextQuestion.ts`), so the copy, the
 * chips and the order (prazo → horário → lembrete) never diverge. Starting at
 * `startIndex`, the first task that still has something to ask wins.
 */
const buildFollowUpForTask = (
  tasks: OnboardingTask[],
  startIndex: number,
  policy: TriadPolicy,
  locale: Locale,
): OnboardingFollowUp => {
  for (let offset = 0; offset < tasks.length; offset++) {
    const task = tasks[(startIndex + offset) % tasks.length];
    const question = decideNextQuestion(
      {
        taskId: task.id,
        taskTitle: task.title,
        dueDate: task.dueDate ?? null,
        time: task.time ?? null,
        remindersCount: 0,
        skips: [],
      },
      // The question and its chips in the user's language.
      { ...policy, locale: policy.locale ?? locale },
    );
    if (question) {
      return {
        ack: readyAck(locale),
        question: question.text,
        choices: question.choices,
        taskTitle: task.title,
        taskId: task.id,
        field: question.field,
      };
    }
  }
  return { ack: readyAck(locale), question: '', choices: [], settled: true };
};

/**
 * Builds the first assistant message after onboarding. The wording, the
 * question and the choices are fixed copy; the model is only consulted to
 * decide which task the conversation opens with (see `pickStartingTaskIndex`).
 */
export const composeOnboardingFollowUp = async (
  tasks: OnboardingTask[],
  rawText: string,
  options?: AiTelemetryOptions & { locale?: Locale },
  policy: TriadPolicy = { canRemind: false },
): Promise<OnboardingFollowUp> => {
  const locale = await resolveCallLocale(options?.locale, options?.userId);
  if (tasks.length === 0) {
    return { ack: readyAck(locale), question: '', choices: [], settled: true };
  }

  const startIndex = tasks.length === 1 ? 0 : await pickStartingTaskIndex(tasks, rawText, options);
  return buildFollowUpForTask(tasks, startIndex, policy, locale);
};

// `updateTaskFromFollowUp` was removed as part of the unified agent
// migration. Pending-task confirm/reject/update now goes exclusively through
// the REST endpoints in pendingTaskController — the AI agent chat no longer
// has a pending-task tool surface (it was dead: no channel ever populated
// `ctx.pendingTasks`, so the tools/prompt section could never be reached).
