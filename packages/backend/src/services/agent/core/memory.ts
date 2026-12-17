/**
 * User memory + profile (timezone, preferred name) helpers, plus the two
 * memory-update flows: post-response extraction and daily reconciliation.
 *
 * Memory respects `consent_ai_memory`: when disabled, callers receive an
 * empty string and the post-response extractor still runs (because the
 * write itself enforces the consent flag) but updates have no effect.
 */

import { randomUUID } from 'crypto';
import OpenAI from 'openai';
import { PostHogOpenAI } from '@posthog/ai/openai';
import { v4 as uuidv4 } from 'uuid';
import { getDatabase, getPool, isPostgreSQL } from '../../../database';
import { getPostHogClient } from '../../posthogService';
import { getUserLocale } from '../../../i18n';
import { isEnglish, type Locale } from './locale';
import { getDateTimeForTimezone } from './time';
import { getUserAllTasks } from './tasks';
import { chatCompletionsSamplingParams, getMemoryModel } from './models';
import { isProUser } from '../../planService';

const FALLBACK_TIMEZONE = 'America/Sao_Paulo';

// Same wrapper-with-fallback pattern as runAgent.ts: when PostHog is
// configured, these satellite calls emit $ai_generation events (tagged with
// `span`) so their cost is visible; otherwise the pure SDK is used and no
// posthog params are passed.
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

interface PosthogCallParams {
  posthogDistinctId?: string;
  posthogTraceId?: string;
  posthogProperties?: Record<string, unknown>;
}

function buildMemoryPosthogParams(
  span: 'memory_extraction' | 'memory_reconciliation',
  userId: string,
  locale?: Locale,
): PosthogCallParams {
  if (!getPostHogClient()) return {};
  // Seeded eval user in helpers.ts — never bill eval memory calls to prod LLM analytics.
  if (userId === 'eval-user') return {};
  return {
    posthogDistinctId: userId,
    posthogTraceId: randomUUID(),
    posthogProperties: {
      span,
      user_id: userId,
      environment: process.env.NODE_ENV ?? 'development',
      ...(locale ? { locale } : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// User profile reads
// ---------------------------------------------------------------------------

export interface UserProfile {
  memory: string;
  timezone: string;
  preferredName: string;
  /** Used to exclude evaluation accounts and resolve model access. */
  email: string;
  /** Raw `users.subscription_status` (e.g. 'active' | 'trialing' | 'none'), for cost-by-plan segmentation. */
  subscriptionStatus: string;
  /** Wizard done, first-tasks chat still open. */
  onboardingJourneyPending: boolean;
  /** Signup wizard never finished (`onboarding_completed_at` null). */
  onboardingIncomplete: boolean;
  whatsappVerified: boolean;
}

export async function getUserProfile(userId: string): Promise<UserProfile> {
  try {
    if (isPostgreSQL()) {
      const [memRes, userRes] = await Promise.all([
        getPool().query(
          'SELECT memory_text, consent_ai_memory FROM user_memory_profiles WHERE user_id = $1',
          [userId],
        ),
        getPool().query(
          `SELECT timezone, preferred_name, name, email, subscription_status,
                  whatsapp_verified, onboarding_completed_at, onboarding_journey_completed_at
           FROM users WHERE id = $1`,
          [userId],
        ),
      ]);
      const memRow = memRes.rows[0];
      const memory =
        memRow && memRow.consent_ai_memory !== false ? (memRow.memory_text || '') : '';
      const userRow = userRes.rows[0];
      const preferredName =
        userRow?.preferred_name || userRow?.name?.split(' ')[0] || '';
      const onboardingJourneyPending =
        userRow?.onboarding_completed_at != null &&
        userRow?.onboarding_journey_completed_at == null;
      return {
        memory,
        timezone: userRow?.timezone || FALLBACK_TIMEZONE,
        preferredName,
        email: userRow?.email || '',
        subscriptionStatus: userRow?.subscription_status || 'none',
        onboardingJourneyPending,
        onboardingIncomplete: userRow != null && userRow.onboarding_completed_at == null,
        whatsappVerified:
          userRow?.whatsapp_verified === true ||
          userRow?.whatsapp_verified === 1 ||
          userRow?.whatsapp_verified === '1',
      };
    }
    const db = getDatabase();
    const [memRow, userRow] = await Promise.all([
      db.get<{ memory_text: string; consent_ai_memory: number }>(
        'SELECT memory_text, consent_ai_memory FROM user_memory_profiles WHERE user_id = ?',
        [userId],
      ),
      db.get<{
        timezone?: string;
        preferred_name?: string;
        name?: string;
        email?: string;
        subscription_status?: string;
        onboarding_completed_at?: string | null;
        onboarding_journey_completed_at?: string | null;
        whatsapp_verified?: boolean | number | string | null;
      }>(
        `SELECT timezone, preferred_name, name, email, subscription_status,
                whatsapp_verified, onboarding_completed_at, onboarding_journey_completed_at
         FROM users WHERE id = ?`,
        [userId],
      ),
    ]);
    const memory = memRow && memRow.consent_ai_memory ? (memRow.memory_text || '') : '';
    const preferredName = userRow?.preferred_name || userRow?.name?.split(' ')[0] || '';
    const onboardingJourneyPending =
      userRow?.onboarding_completed_at != null &&
      userRow?.onboarding_journey_completed_at == null;
    return {
      memory,
      timezone: userRow?.timezone || FALLBACK_TIMEZONE,
      preferredName,
      email: userRow?.email || '',
      subscriptionStatus: userRow?.subscription_status || 'none',
      onboardingJourneyPending,
      onboardingIncomplete: userRow != null && userRow.onboarding_completed_at == null,
      whatsappVerified:
        userRow?.whatsapp_verified === true ||
        userRow?.whatsapp_verified === 1 ||
        userRow?.whatsapp_verified === '1',
    };
  } catch {
    return {
      memory: '',
      timezone: FALLBACK_TIMEZONE,
      preferredName: '',
      email: '',
      subscriptionStatus: 'none',
      onboardingJourneyPending: false,
      onboardingIncomplete: false,
      whatsappVerified: false,
    };
  }
}

// ---------------------------------------------------------------------------
// Memory writes
// ---------------------------------------------------------------------------

export async function persistMemory(userId: string, summary: string): Promise<void> {
  const trimmed = summary.trim();
  if (!trimmed) return;
  const now = new Date().toISOString();

  if (isPostgreSQL()) {
    await getPool().query(
      `INSERT INTO user_memory_profiles (id, user_id, memory_text, updated_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id) DO UPDATE SET memory_text = $3, updated_at = $4`,
      [uuidv4(), userId, trimmed, now],
    );
    return;
  }

  const db = getDatabase();
  const existing = await db.get<{ id: string }>(
    'SELECT id FROM user_memory_profiles WHERE user_id = ?',
    [userId],
  );
  if (existing) {
    await db.run(
      'UPDATE user_memory_profiles SET memory_text = ?, updated_at = ? WHERE user_id = ?',
      [trimmed, now, userId],
    );
  } else {
    await db.run(
      'INSERT INTO user_memory_profiles (id, user_id, memory_text, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      [uuidv4(), userId, trimmed, now, now],
    );
  }
}

// ---------------------------------------------------------------------------
// Post-response extraction
// ---------------------------------------------------------------------------

/**
 * Fire-and-forget extractor: scans the most recent user message for any
 * personal info (names, relationships, location, habits, etc.) and merges
 * it into the existing memory.
 */
function extractionPromptEn(currentMemory: string, userMessage: string): string {
  return [
    'Read the message below and extract ANY new personal information about the user.',
    '',
    'CURRENT MEMORY:',
    currentMemory || '(empty)',
    '',
    "USER'S MESSAGE:",
    userMessage,
    '',
    'If there is new information (names of people/pets, relationships, location, preferences, habits, important dates, work/personal context), return the COMPLETE updated memory, merging what was already there with what is new. Write in the third person, in US English, concisely (translate anything already stored in another language).',
    'If there is NO new personal information, return exactly: NO_UPDATE',
  ].join('\n');
}

/**
 * `locale` is the language the memory is written in (the user's language).
 * When omitted it is read from `users.locale`, so older callers keep working.
 */
export async function extractMemoryPostResponse(
  userId: string,
  userMessage: string,
  currentMemory: string,
  locale?: Locale,
): Promise<void> {
  if (!userMessage.trim()) return;
  const memoryLocale = locale ?? (await getUserLocale(userId));

  const openai = getOpenAIClient();
  const model = getMemoryModel();
  const response = await openai.chat.completions.create({
    model,
    messages: [
      {
        role: 'user',
        content: isEnglish(memoryLocale) ? extractionPromptEn(currentMemory, userMessage) : [
          'Analise a mensagem abaixo e extraia QUALQUER informação pessoal nova sobre o usuário.',
          '',
          'MEMÓRIA ATUAL:',
          currentMemory || '(vazia)',
          '',
          'MENSAGEM DO USUÁRIO:',
          userMessage,
          '',
          'Se houver informação nova (nomes de pessoas/animais, relacionamentos, localização, preferências, hábitos, datas importantes, contexto profissional/pessoal), retorne a memória COMPLETA atualizada — mesclando o que já existia com o que é novo. Escreva em terceira pessoa, em português brasileiro, de forma concisa.',
          'Se NÃO houver nenhuma informação pessoal nova, retorne exatamente: NO_UPDATE',
        ].join('\n'),
      },
    ],
    max_completion_tokens: 800,
    ...chatCompletionsSamplingParams(model),
    ...buildMemoryPosthogParams('memory_extraction', userId, memoryLocale),
  });

  const result = response.choices[0]?.message?.content?.trim();
  if (result && result !== 'NO_UPDATE') {
    await persistMemory(userId, result);
  }
}

// ---------------------------------------------------------------------------
// Daily reconciliation
// ---------------------------------------------------------------------------

const RECONCILIATION_INTERVAL_MS = 20 * 60 * 60 * 1000; // 20h — fires once per day with buffer
// Safety net only: bounds how long a claim can block retries if the process
// that won it crashes mid-reconciliation. `last_reconciled_at` (the 20h gate
// above) is what actually prevents re-running once a cycle succeeds.
const CLAIM_STALE_MS = 2 * 60 * 1000;

/**
 * Atomically claims the right to reconcile this user's memory: a single
 * `UPDATE` that only succeeds when the user is actually due (per
 * `last_reconciled_at`) and no other in-flight claim is still fresh. Safe to
 * call from multiple concurrent triggers (two tabs, login immediately
 * followed by a profile fetch, the chat fallback, etc.) — only the caller
 * that wins the row update proceeds to run the LLM reconciliation.
 */
async function tryClaimReconciliation(userId: string): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const reconciledCutoff = new Date(Date.now() - RECONCILIATION_INTERVAL_MS).toISOString();
  const claimCutoff = new Date(Date.now() - CLAIM_STALE_MS).toISOString();

  try {
    if (isPostgreSQL()) {
      const result = await getPool().query(
        `UPDATE users
         SET reconciliation_started_at = $1
         WHERE id = $2
           AND (last_reconciled_at IS NULL OR last_reconciled_at < $3)
           AND (reconciliation_started_at IS NULL OR reconciliation_started_at < $4)`,
        [nowIso, userId, reconciledCutoff, claimCutoff],
      );
      return (result.rowCount ?? 0) > 0;
    }

    const result = await getDatabase().run(
      `UPDATE users
       SET reconciliation_started_at = ?
       WHERE id = ?
         AND (last_reconciled_at IS NULL OR last_reconciled_at < ?)
         AND (reconciliation_started_at IS NULL OR reconciliation_started_at < ?)`,
      [nowIso, userId, reconciledCutoff, claimCutoff],
    );
    return (result.changes ?? 0) > 0;
  } catch {
    return false;
  }
}

export async function markReconciled(userId: string): Promise<void> {
  const now = new Date().toISOString();
  if (isPostgreSQL()) {
    await getPool().query('UPDATE users SET last_reconciled_at = $1 WHERE id = $2', [now, userId]);
  } else {
    await getDatabase().run('UPDATE users SET last_reconciled_at = ? WHERE id = ?', [
      now,
      userId,
    ]);
  }
}

/**
 * Reconcile transient memory state ("considerando X", "vai fazer Y") against
 * the user's current task list — promotes intentions into completed past
 * tense when matching tasks have been finished.
 */
export async function reconcileMemory(
  userId: string,
  currentMemory: string,
  timezone: string,
  locale: Locale = 'pt-BR',
): Promise<string> {
  if (!currentMemory.trim()) return currentMemory;
  const english = isEnglish(locale);

  const tasks = await getUserAllTasks(userId);
  const activeTasks = tasks.filter((t) => !t.completed);
  const completedTasks = tasks.filter((t) => t.completed);

  const activeList = activeTasks.length
    ? activeTasks
        .map(
          (t) =>
            `  - "${t.title}"${t.due_date ? (english ? ` (due: ${t.due_date})` : ` (vence: ${t.due_date})`) : ''}`,
        )
        .join('\n')
    : english
      ? '  (none)'
      : '  (nenhuma)';

  const completedList = completedTasks.length
    ? completedTasks.slice(0, 20).map((t) => `  - "${t.title}"`).join('\n')
    : english
      ? '  (none)'
      : '  (nenhuma)';

  const { formatted: now } = getDateTimeForTimezone(timezone, new Date(), locale);

  const prompt = english
    ? `You maintain a user's memory profile.

Current date/time: ${now}

CURRENT MEMORY:
${currentMemory}

USER'S ACTIVE TASKS:
${activeList}

COMPLETED TASKS (most recent):
${completedList}

Your job: rewrite the memory so it reflects the user's CURRENT state.
Rules:
- Keep every permanent fact (names of people, relationships, location, preferences, habits).
- Update transient states: if the memory says "is considering X" but task X is already completed, write "did X" or "bought X".
- If an intention in the memory has no matching active or completed task, keep it as "considered/thought about X", with time context when possible.
- Remove redundancy. Be concise but complete.
- Write in the third person, in US English (translate anything stored in another language).
- Return ONLY the updated memory text, with no extra explanation.`
    : `Você é um assistente que mantém o perfil de memória de um usuário.

Data/hora atual: ${now}

MEMÓRIA ATUAL:
${currentMemory}

TAREFAS ATIVAS DO USUÁRIO:
${activeList}

TAREFAS CONCLUÍDAS (mais recentes):
${completedList}

Sua tarefa: reescreva a memória para refletir o estado ATUAL do usuário.
Regras:
- Mantenha todos os fatos permanentes (nomes de pessoas, relacionamentos, localização, preferências, hábitos).
- Atualize estados transitórios: se a memória diz "está considerando X" mas a tarefa X já foi concluída, escreva "fez X" ou "comprou X".
- Se uma intenção mencionada na memória não tem tarefa correspondente ativa ou concluída, mantenha como "considerou/pensou em X" com contexto temporal se possível.
- Remova redundâncias. Seja conciso mas completo.
- Escreva em terceira pessoa, em português brasileiro.
- Retorne APENAS o texto da memória atualizada, sem explicações adicionais.`;

  try {
    const openai = getOpenAIClient();
    const model = getMemoryModel();
    const response = await openai.chat.completions.create({
      model,
      messages: [{ role: 'user', content: prompt }],
      max_completion_tokens: 800,
      ...chatCompletionsSamplingParams(model),
      ...buildMemoryPosthogParams('memory_reconciliation', userId, locale),
    });
    const updated = response.choices[0]?.message?.content?.trim();
    return updated || currentMemory;
  } catch {
    return currentMemory;
  }
}

/**
 * Fire-and-forget entry point for daily memory reconciliation. Intended to
 * be called from any "user is active" touchpoint (login, session restore,
 * chat) WITHOUT awaiting it — it never throws and does not return a promise
 * callers need to handle. Internally it claims the reconciliation slot
 * atomically so concurrent triggers (multiple tabs, login immediately
 * followed by a profile fetch, the chat fallback, etc.) never run the LLM
 * reconciliation twice for the same cycle.
 */
export function triggerMemoryReconciliation(userId: string): void {
  void (async () => {
    try {
      // Memória is Pro; a Grátis user's memory is left as it was.
      if (!(await isProUser(userId))) return;
      const claimed = await tryClaimReconciliation(userId);
      if (!claimed) return;

      const [{ memory, timezone }, locale] = await Promise.all([
        getUserProfile(userId),
        getUserLocale(userId),
      ]);
      const reconciled = await reconcileMemory(userId, memory, timezone, locale);
      if (reconciled !== memory) {
        await persistMemory(userId, reconciled);
      }
      await markReconciled(userId);
    } catch (error) {
      console.error('[Memory reconciliation] failed:', {
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  })();
}
