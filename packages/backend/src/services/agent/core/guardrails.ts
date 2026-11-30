/**
 * Cross-channel safety nets:
 *
 * - Anti-hallucination: detect "I created/updated the task" claims that
 *   weren't backed by an actual tool call, and force a retry.
 * - Dedup: short-window check that prevents identical-titled task suggestions
 *   from being inserted twice (e.g. when the model double-fires create_task).
 */

import { getDatabase, getPool, isPostgreSQL } from '../../../database';
import { CREATION_TOOL_NAMES, UPDATE_TOOL_NAMES } from './tools';
import type { ChannelProfile, ToolName } from './types';

const DEDUP_WINDOW_SECONDS = 120;

/**
 * Heuristic: matches assistant text that confirms a creation/edit. Any of these
 * phrases without a matching tool call is treated as hallucination.
 */
// The noun-form claims ("sugerida"/"criada") are excluded when they describe a
// drafted message/text the assistant is suggesting (e.g. "Mensagem sugerida:",
// "texto criado"), so drafting a WhatsApp message never trips the task guardrail.
export const CREATION_CLAIM_REGEX =
  /(^|\s)(➕|📋|(?<!mensagem )(?<!msg )(?<!texto )(?<!recado )(?<!frase )(?:sugerida|sugeri|criada|criei|anotei|agendei|registrei))\b/i;

// Every verb here must assert a mutation on its own. "deixei" is deliberately
// absent: it reads both ways ("deixei para sexta" changes the task, "deixei sem
// prazo" states that nothing changed), so it fired the retry on turns that had
// nothing to save. That case is measured by the `claim-sem-tool` evaluator
// instead of being blocked at runtime.
export const UPDATE_CLAIM_REGEX =
  /\b(atualizei|alterei|ajustei|corrigi|mudei|ficou com|ficou para|ficou pra|defini|marquei|coloquei|salvei|adicionei)\b/i;

/**
 * English counterparts (first person only, so offers like "Should I add it?"
 * never count). Kept separate so the Portuguese patterns stay byte-identical.
 */
export const CREATION_CLAIM_REGEX_EN =
  /(?<![\p{L}\p{N}])i(?:['’]ve|\s+have)?\s+(?:just\s+|already\s+|also\s+)?(?:created|added|scheduled|noted|logged)(?![\p{L}\p{N}])/iu;

export const UPDATE_CLAIM_REGEX_EN =
  /(?<![\p{L}\p{N}])i(?:['’]ve|\s+have)?\s+(?:just\s+|already\s+|also\s+)?(?:updated|changed|adjusted|moved|rescheduled|saved|marked|edited)(?![\p{L}\p{N}])/iu;

export function shouldRetryWithForcedTool(
  responseText: string,
  toolCallNames: string[],
): boolean {
  const calledCreationTool = toolCallNames.some((name) =>
    CREATION_TOOL_NAMES.has(name as ToolName),
  );
  const calledUpdateTool = toolCallNames.some((name) =>
    UPDATE_TOOL_NAMES.has(name as ToolName),
  );
  const claimedCreation =
    CREATION_CLAIM_REGEX.test(responseText) || CREATION_CLAIM_REGEX_EN.test(responseText);
  const claimedUpdate = UPDATE_CLAIM_REGEX.test(responseText) || UPDATE_CLAIM_REGEX_EN.test(responseText);

  if (claimedCreation && !calledCreationTool) return true;

  // "Marquei a tarefa" / "coloquei para sexta" right after create_task is a
  // creation confirmation, not an unsaved edit. Those verbs also sit in
  // UPDATE_CLAIM_REGEX, so without this guard a normal creation turn would be
  // retried.
  if (claimedUpdate && !calledUpdateTool && !calledCreationTool) return true;

  return false;
}

/**
 * Find an identical-titled task created within the dedup window.
 *
 * For WhatsApp (`pending_tasks`) we look at status='awaiting_confirmation' so
 * already-rejected suggestions don't suppress legitimate retries.
 * For web (`tasks`) we look at non-completed tasks.
 */
export async function findRecentDuplicateTitle(
  userId: string,
  title: string,
  profile: ChannelProfile,
): Promise<string | null> {
  if (!profile.enableDedup || !title.trim()) return null;

  const cutoff = new Date(Date.now() - DEDUP_WINDOW_SECONDS * 1000).toISOString();

  if (profile.taskCreationTarget === 'pending_tasks') {
    if (isPostgreSQL()) {
      const { rows } = await getPool().query<{ id: string }>(
        `SELECT id FROM pending_tasks
         WHERE user_id = $1
           AND status = 'awaiting_confirmation'
           AND LOWER(suggested_title) = LOWER($2)
           AND created_at >= $3
         ORDER BY created_at DESC LIMIT 1`,
        [userId, title, cutoff],
      );
      return rows[0]?.id ?? null;
    }
    const row = await getDatabase().get<{ id: string }>(
      `SELECT id FROM pending_tasks
       WHERE user_id = ?
         AND status = 'awaiting_confirmation'
         AND LOWER(suggested_title) = LOWER(?)
         AND created_at >= ?
       ORDER BY created_at DESC LIMIT 1`,
      [userId, title, cutoff],
    );
    return row?.id ?? null;
  }

  // taskCreationTarget === 'tasks' (web)
  if (isPostgreSQL()) {
    const { rows } = await getPool().query<{ id: string }>(
      `SELECT id FROM tasks
       WHERE user_id = $1
         AND completed = FALSE
         AND LOWER(title) = LOWER($2)
         AND created_at >= $3
       ORDER BY created_at DESC LIMIT 1`,
      [userId, title, cutoff],
    );
    return rows[0]?.id ?? null;
  }
  const row = await getDatabase().get<{ id: string }>(
    `SELECT id FROM tasks
     WHERE user_id = ?
       AND completed = 0
       AND LOWER(title) = LOWER(?)
       AND created_at >= ?
     ORDER BY created_at DESC LIMIT 1`,
    [userId, title, cutoff],
  );
  return row?.id ?? null;
}
