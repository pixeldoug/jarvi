import type { EventMessage } from 'posthog-node';

/**
 * What people write, say and get back from the AI never goes to PostHog. AI
 * events keep what we measure (cost, speed, model, errors) and nothing else.
 *
 * This is a list of what may leave, not of what may not: a new field from
 * `@posthog/ai` or from our own code stays out until it is added here. Only add
 * fields that can never hold a person's words.
 */
const ALLOWED_PROPERTIES = new Set([
  // Who, when and where
  'user_id', 'channel', 'mode', 'locale', 'environment', 'span', 'iteration', 'action',
  'prompt_version', 'onboarding_prompt_version', 'task_count', 'input_chars',
  'scenario', 'turn', 'git_sha', // evals
  '$ai_trace_id', '$ai_span_id', '$ai_span_name', '$ai_parent_id', '$ai_completion_id',
  '$process_person_profile',
  // Model and how the call ended
  'model', '$ai_lib', '$ai_lib_version', '$ai_provider', '$ai_model', '$ai_base_url',
  '$ai_http_status', '$ai_stop_reason', '$ai_is_error',
  'dedup_skipped', 'reliable_execution', 'rejected_by_validation',
  // Time and cost
  '$ai_latency', '$ai_time_to_first_token',
  '$ai_input_tokens', '$ai_output_tokens', '$ai_reasoning_tokens',
  '$ai_cache_read_input_tokens', '$ai_cache_creation_input_tokens', '$ai_cache_reporting_exclusive',
  '$ai_tokens_source', '$ai_web_search_count',
  '$ai_input_cost_usd', '$ai_output_cost_usd', '$ai_total_cost_usd',
]);

const ALLOWED_MODEL_PARAMETERS = [
  'temperature', 'top_p', 'max_tokens', 'max_completion_tokens', 'stream', 'language', 'service_tier',
];

const isPlain = (value: unknown): boolean =>
  value === null || ['string', 'number', 'boolean'].includes(typeof value);

/** OpenAI error messages can quote the request, so only the codes are kept. */
const errorCodes = (error: unknown): string => {
  let details: unknown = error;
  try {
    if (typeof error === 'string') details = JSON.parse(error);
  } catch {
    details = null;
  }
  const source = (details && typeof details === 'object' ? details : {}) as Record<string, unknown>;
  return JSON.stringify(Object.fromEntries(
    ['name', 'status', 'code', 'type']
      .map((key) => [key, source[key]] as const)
      .filter(([, value]) => typeof value === 'number' || (typeof value === 'string' && /^[\w.-]{1,64}$/.test(value))),
  ));
};

/** PostHog `before_send`: every event passes here on its way out. */
export const keepWordsOutOfAiEvents = (event: EventMessage | null): EventMessage | null => {
  if (!event?.event.startsWith('$ai_')) return event;

  const all: Record<string, unknown> = event.properties ?? {};
  const properties = Object.fromEntries(
    Object.entries(all).filter(([key, value]) => ALLOWED_PROPERTIES.has(key) && isPlain(value)),
  );
  const parameters = all.$ai_model_parameters;
  if (parameters && typeof parameters === 'object') {
    properties.$ai_model_parameters = Object.fromEntries(
      Object.entries(parameters).filter(([key, value]) => ALLOWED_MODEL_PARAMETERS.includes(key) && isPlain(value)),
    );
  }
  if (all.$ai_error !== undefined) properties.$ai_error = errorCodes(all.$ai_error);

  return { ...event, properties };
};
