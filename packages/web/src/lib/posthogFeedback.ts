import { PostHog } from 'posthog-js';

export const POSTHOG_SURVEY_REPORT_PROBLEM = '01a01cc5-ac23-0000-6eec-2a9f49fd77f1';
export const POSTHOG_SURVEY_SUGGEST_IDEAS = '01a01cc5-ac8c-0000-4aa9-8bad04a47643';

export type FeedbackKind = 'report' | 'ideas';

export interface FeedbackSurveyQuestion {
  id: string;
  /**
   * The question as defined in the PostHog survey. Sent with the answers so
   * PostHog groups them; kept in pt-BR on purpose (analytics data, not UI).
   * The visible label lives in the `layout` catalog (`feedback.<kind>.*`).
   */
  question: string;
}

/**
 * A PostHog survey behind the feedback dialog. Only ids and analytics names
 * live here; every visible text (title, subtitle, labels, placeholders,
 * toast) comes from the `layout` catalog, key `feedback.<kind>`.
 */
export interface FeedbackSurveyConfig {
  kind: FeedbackKind;
  surveyId: string;
  /** `$survey_name` in analytics (pt-BR, stable across UI languages) */
  surveyName: string;
  questions: [FeedbackSurveyQuestion, FeedbackSurveyQuestion];
}

export const FEEDBACK_SURVEYS: Record<FeedbackKind, FeedbackSurveyConfig> = {
  report: {
    kind: 'report',
    surveyId: POSTHOG_SURVEY_REPORT_PROBLEM,
    surveyName: 'Reportar problema',
    questions: [
      {
        id: 'e5caaf5b-331f-4a79-bd7a-ada7141ad215',
        question: 'O que deu errado?',
      },
      {
        id: '7d6a736b-f78c-41b3-9caf-84cbc957a450',
        question: 'Em qual tela ou ação isso aconteceu?',
      },
    ],
  },
  ideas: {
    kind: 'ideas',
    surveyId: POSTHOG_SURVEY_SUGGEST_IDEAS,
    surveyName: 'Sugerir ideias',
    questions: [
      {
        id: '2abecab1-19b1-4090-9cbe-6ecaf83017b3',
        question: 'Qual ideia você gostaria de ver no Jarvi?',
      },
      {
        id: 'a9d8844b-c373-4e95-86b6-cc626f3fd5e6',
        question: 'Por que isso seria útil pra você?',
      },
    ],
  },
};

function newSubmissionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function captureFeedbackShown(posthog: PostHog | undefined, config: FeedbackSurveyConfig): void {
  posthog?.capture('survey shown', {
    $survey_id: config.surveyId,
    $survey_name: config.surveyName,
  });
}

export function captureFeedbackDismissed(
  posthog: PostHog | undefined,
  config: FeedbackSurveyConfig
): void {
  posthog?.capture('survey dismissed', {
    $survey_id: config.surveyId,
    $survey_name: config.surveyName,
  });
}

let feedbackOnly: PostHog | undefined;

/**
 * A message the person chose to send still reaches us when the trackers are
 * off (no consent, lib/consent): a separate PostHog instance that sends only
 * this event, keeps nothing (memory persistence, no cookies), captures no
 * pageviews or clicks and loads no flags, surveys or recordings.
 */
function feedbackOnlyClient(): PostHog | undefined {
  const key = import.meta.env.VITE_PUBLIC_POSTHOG_KEY;
  if (!key) return undefined;
  if (feedbackOnly) return feedbackOnly;
  // A separate instance, not `posthog.init(key, config, name)`: that one
  // needs the main instance started, which it is not without consent.
  feedbackOnly = new PostHog();
  feedbackOnly.init(key, {
    api_host: '/ingest',
    persistence: 'memory',
    autocapture: false,
    capture_pageview: false,
    capture_pageleave: false,
    capture_heatmaps: false,
    capture_dead_clicks: false,
    rageclick: false,
    disable_session_recording: true,
    disable_surveys: true,
    disable_web_experiments: true,
    advanced_disable_flags: true,
    disable_external_dependency_loading: true,
  });
  return feedbackOnly;
}

export function captureFeedbackSent(
  posthog: PostHog | undefined,
  config: FeedbackSurveyConfig,
  answers: [string, string]
): void {
  const [primary, secondary] = answers;
  const properties: Record<string, unknown> = {
    $survey_id: config.surveyId,
    $survey_name: config.surveyName,
    $survey_completed: true,
    $survey_submission_id: newSubmissionId(),
    $survey_questions: config.questions.map(({ id, question }) => ({ id, question })),
    $survey_response: primary,
    [`$survey_response_${config.questions[0].id}`]: primary,
  };

  if (secondary.trim()) {
    properties[`$survey_response_${config.questions[1].id}`] = secondary.trim();
  }

  // "Shown" / "dismissed" are analytics and stay off without consent; the
  // message itself is what the person asked to send.
  const client = posthog?.__loaded ? posthog : feedbackOnlyClient();
  client?.capture('survey sent', properties, { send_instantly: true });
}
