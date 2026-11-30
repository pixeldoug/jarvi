/**
 * AI cost telemetry — emits one `ai_turn_completed` PostHog event per user
 * turn (i.e. per `runWhatsappAgent` / `streamChat` invocation, including any
 * anti-hallucination retry), so token usage can be attributed per user and
 * per subscription plan without depending on OpenAI's own usage dashboard
 * (which has no visibility into which of our end users made which call).
 *
 * distinct_id is the user's email, matching the convention already used by
 * `posthogService` for `user_registered` — this keeps AI usage on the same
 * PostHog person profile as the rest of that user's activity.
 */

import { captureServer } from '../../posthogService';
import { PROMPT_VERSION } from './prompt';
import type { Locale } from './locale';
import type { AgentOperation, AgentRunReliability, AgentTurnUsage } from './types';

export interface AgentTurnTelemetryInput {
  /** PostHog distinct_id — the user's email (see posthogService convention). */
  email: string;
  channel: 'web' | 'whatsapp';
  /** Model that actually served this turn (premium or fallback). */
  model: string;
  /** True when the monthly premium cap sent this turn to the fallback model. */
  premiumCapped?: boolean;
  /** Raw `users.subscription_status` (e.g. 'active' | 'trialing' | 'none'). */
  subscriptionStatus: string;
  usage: AgentTurnUsage;
  /** Whether the anti-hallucination retry fired during this turn. */
  retried: boolean;
  /** PostHog AI observability trace id for this turn (see runAgent). */
  traceId?: string;
  /** Entrega 1 — reliability signals for the flagged vs. legacy comparison. */
  reliability?: AgentRunReliability;
  /** Operations record; only counts are emitted (never args or titles). */
  operations?: AgentOperation[];
  /** Language the turn ran in (prompt, replies, quick replies). */
  locale?: Locale;
}

export function recordAgentTurnUsage(input: AgentTurnTelemetryInput): void {
  if (!input.email) return;

  const ops = input.operations ?? [];
  const writes = ops.filter((op) => op.kind === 'write');
  const failedWrites = writes.filter((op) => !op.success);

  captureServer(input.email, 'ai_turn_completed', {
    channel: input.channel,
    model: input.model,
    premium_capped: Boolean(input.premiumCapped),
    subscription_status: input.subscriptionStatus,
    input_tokens: input.usage.inputTokens,
    output_tokens: input.usage.outputTokens,
    cached_tokens: input.usage.cachedTokens,
    api_calls: input.usage.apiCalls,
    retried: input.retried,
    // `retried` is kept for continuity; `guardrail_fired` is the canonical
    // flag name used by the AI-observability dashboards.
    guardrail_fired: input.retried,
    trace_id: input.traceId,
    prompt_version: PROMPT_VERSION,
    locale: input.locale ?? 'pt-BR',
    reliable_execution: input.reliability?.enabled ?? false,
    // Counted in both modes so the A/B can compare like with like.
    write_operations: writes.length,
    failed_write_operations: failedWrites.length,
    failed_write_codes: Array.from(
      new Set(failedWrites.map((op) => op.error?.code ?? 'tool_error')),
    ),
    ...(input.reliability?.enabled
      ? {
          claims_stripped: input.reliability.claimsStripped,
          invalid_tool_calls: input.reliability.invalidToolCalls,
          date_corrections: input.reliability.dateCorrections,
          pending_questions: input.reliability.pendingQuestions,
          time_to_first_text_ms: input.reliability.timeToFirstTextMs ?? null,
        }
      : {}),
  });
}

/** Sums usage across multiple `runAgent` invocations (e.g. initial + retry). */
export function sumAgentTurnUsage(usages: AgentTurnUsage[]): AgentTurnUsage {
  return usages.reduce(
    (acc, u) => ({
      inputTokens: acc.inputTokens + u.inputTokens,
      outputTokens: acc.outputTokens + u.outputTokens,
      cachedTokens: acc.cachedTokens + u.cachedTokens,
      apiCalls: acc.apiCalls + u.apiCalls,
    }),
    { inputTokens: 0, outputTokens: 0, cachedTokens: 0, apiCalls: 0 },
  );
}
