'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent as ReactFormEvent, KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { CaretDown, Check, Plus, X } from '@phosphor-icons/react';
import posthog from 'posthog-js';
import zxcvbn from 'zxcvbn';
import { Trans, useTranslation } from 'react-i18next';
import type { Locale } from '@jarvi/shared';
import { isComposing } from '../../lib/keyboard';
import { useAuth } from '../../contexts/AuthContext';
import { Button, Divider, Input, Logo, PasswordInput } from '../../components/ui';
import { GoogleLogin } from '../../components/features/auth';
import { WhatsAppPhoneAuth } from '../../components/features/auth/WhatsAppPhoneAuth';
import { useForceTheme } from '../../hooks/useForceTheme';
import { trackPixel, getFbCookies, generateEventId } from '../../lib/metaPixel';
import { captureProductEvent } from '../../lib/productAnalytics';
import { attributionForLead } from '../../lib/attribution';
import { formatList, getCurrentLocale, i18n, useLocale } from '../../i18n';
import {
  TRACKING_METHOD_OPTIONS,
  PAIN_POINT_OPTIONS,
  FIRST_TASK_TOPICS,
  getLabelsFromSelection,
  type FirstTaskTopicId,
  type OnboardingOption,
  type OnboardingOptionLabelKey,
} from './onboardingOptions';
import {
  ONBOARDING_CHAT_CONSUMED_KEY,
  ONBOARDING_CHAT_STORAGE_KEY,
  storeOnboardingChatSeed,
  type OnboardingChatSeed,
  type OnboardingCreatedTask,
} from '../../lib/onboardingChatSeed';
import { useQueryClient } from '@tanstack/react-query';
import { OnboardingPreparing } from './OnboardingPreparing';
import {
  OnboardingTaskComposer,
  createDraftTask,
  serializeDraftTasks,
  type OnboardingDraftTask,
} from './OnboardingTaskComposer';
import { PLACEHOLDER_NAME_SENTINEL } from '../../lib/userName';
import styles from './CriarConta.module.css';

// ============================================================================
// TYPES
// ============================================================================

/** `email` and `whatsapp` are the two ways to create the account; email is the default. */
type StepId = 'email' | 'whatsapp' | 'interview';
type InterviewTurn = 'name' | 'tracking' | 'pain' | 'open' | 'first_tasks';
type SelectionField = 'trackingMethods' | 'painPoints';
const SHOW_FIRST_TASK_IDEAS = true;
type PreparingStatus = 'idle' | 'pending' | 'ready' | 'error';

interface OnboardingFormData {
  name: string;
  email: string;
  trackingMethods: string[];
  trackingMethodsOther: string;
  painPoints: string[];
  painPointsOther: string;
  idealOutcomeText: string;
  firstTasksText: string;
}

type ValidationErrorField =
  | 'name'
  | 'trackingMethods'
  | 'trackingMethodsOther'
  | 'painPoints'
  | 'painPointsOther'
  | 'firstTasksText'
  | 'form';

interface StepValidationError {
  field: ValidationErrorField;
  message: string;
}

// ============================================================================
// CONSTANTS
// ============================================================================

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3001';

const INITIAL_DATA: OnboardingFormData = {
  name: '',
  email: '',
  trackingMethods: [],
  trackingMethodsOther: '',
  painPoints: [],
  painPointsOther: '',
  idealOutcomeText: '',
  firstTasksText: '',
};

/** Catalog keys (onboarding namespace). `first_tasks` has its own two-line title. */
const INTERVIEW_PROMPT_KEYS = {
  name: 'interview.prompts.name',
  tracking: 'interview.prompts.tracking',
  pain: 'interview.prompts.pain',
  open: 'interview.prompts.open',
} as const satisfies Record<Exclude<InterviewTurn, 'first_tasks'>, string>;


const INTERVIEW_TURNS: InterviewTurn[] = ['name', 'tracking', 'pain', 'open', 'first_tasks'];
const FLOW_STEPS = ['account', ...INTERVIEW_TURNS] as const;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_STRENGTH = 2;

function startsAtInterview(user: {
  authProvider?: 'email' | 'google' | 'apple' | 'whatsapp';
  whatsappVerified?: boolean;
} | null): boolean {
  if (!user) return false;
  if (user.whatsappVerified) return true;
  return user.authProvider === 'email' || user.authProvider === 'google' || user.authProvider === 'apple';
}

// ============================================================================
// HELPERS
// ============================================================================

interface TrafficAttribution {
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  referringDomain: string | null;
}

function getTrafficAttribution(): TrafficAttribution {
  const read = (key: string): string | null => {
    try {
      const value = posthog.get_property(key);
      return typeof value === 'string' && value.trim() ? value.trim() : null;
    } catch {
      return null;
    }
  };

  const cookie = attributionForLead();

  return {
    utmSource: read('$initial_utm_source') ?? cookie.utmSource,
    utmMedium: read('$initial_utm_medium') ?? cookie.utmMedium,
    utmCampaign: read('$initial_utm_campaign') ?? cookie.utmCampaign,
    referringDomain: read('$initial_referring_domain'),
  };
}

/**
 * AI memory text sent to the backend (`memorySeedText`), written in the
 * user's language so the assistant reads it in the language it answers in.
 */
function buildMemorySeed(data: OnboardingFormData, locale: Locale): string {
  const t = i18n.getFixedT(locale, 'onboarding');
  const optionLabel = (key: OnboardingOptionLabelKey) => t(key);
  const lines: string[] = [];
  const name = data.name.trim();
  if (name && name !== PLACEHOLDER_NAME_SENTINEL) {
    lines.push(t('memory.name', { name }));
  }
  const tracking = getLabelsFromSelection(
    TRACKING_METHOD_OPTIONS,
    data.trackingMethods,
    data.trackingMethodsOther,
    optionLabel,
  );
  if (tracking.length) {
    lines.push(t('memory.tracking', { list: formatList(tracking, 'conjunction', locale) }));
  }
  const pain = getLabelsFromSelection(PAIN_POINT_OPTIONS, data.painPoints, data.painPointsOther, optionLabel);
  if (pain.length) lines.push(t('memory.pain', { list: formatList(pain, 'conjunction', locale) }));
  if (data.idealOutcomeText.trim()) {
    lines.push(t('memory.idealOutcome', { text: data.idealOutcomeText.trim() }));
  }
  return lines.length > 0 ? lines.join('\n') : t('memory.empty');
}

/**
 * Reports a finished wizard step twice: through posthog-js and through the
 * backend. The browser event is the unreliable one — most signups come from the
 * in-app WhatsApp/ChatGPT webviews, where posthog-js never loads — so the
 * backend copy is what actually lands the step trail in PostHog.
 *
 * `first_tasks` is recorded by `/api/onboarding/complete` instead, so it passes
 * no token here.
 */
function captureStep(step: string, token?: string | null) {
  captureProductEvent('onboarding_step_completed', { step, source: 'web' });
  if (!token) return;
  void fetch(`${API_URL}/api/onboarding/step`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ step }),
    keepalive: true,
  }).catch(() => undefined);
}

// ============================================================================
// SUB-COMPONENTS
// ============================================================================

interface SelectionChipsProps {
  options: readonly OnboardingOption[];
  selectedValues: string[];
  onToggle: (value: string) => void;
  maxSelections?: number;
  compact?: boolean;
}

function SelectionChips({ options, selectedValues, onToggle, maxSelections, compact = false }: SelectionChipsProps) {
  const { t } = useTranslation('onboarding');
  const otherRef = useRef<HTMLButtonElement | null>(null);
  const hasOther = selectedValues.includes('other');
  useEffect(() => {
    if (!hasOther) return;
    otherRef.current?.scrollIntoView({ block: 'nearest' });
  }, [hasOther, compact]);

  return (
    <div className={styles.optionsScrollFrame}>
      <div className={compact ? `${styles.optionsScrollArea} ${styles.optionsScrollAreaCompact}` : styles.optionsScrollArea}>
        <div className={styles.chipContainer}>
          {options.map((opt) => {
            const isSelected = selectedValues.includes(opt.value);
            const isDisabled =
              !isSelected && typeof maxSelections === 'number' && selectedValues.length >= maxSelections;
            return (
              <button
                key={opt.value}
                type="button"
                ref={opt.value === 'other' ? otherRef : undefined}
                className={[
                  isSelected ? styles.chipActive : styles.chip,
                  opt.value === 'other' ? styles.otherOptionAnchor : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                onClick={() => onToggle(opt.value)}
                disabled={isDisabled}
                aria-pressed={isSelected}
              >
                <span>{t(opt.labelKey)}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className={styles.optionsScrollFade} aria-hidden="true" />
    </div>
  );
}

interface SelectionChecklistProps {
  options: readonly OnboardingOption[];
  selectedValues: string[];
  onToggle: (value: string) => void;
  compact?: boolean;
}

function SelectionChecklist({ options, selectedValues, onToggle, compact = false }: SelectionChecklistProps) {
  const { t } = useTranslation('onboarding');
  const otherRef = useRef<HTMLButtonElement | null>(null);
  const hasOther = selectedValues.includes('other');
  useEffect(() => {
    if (!hasOther) return;
    otherRef.current?.scrollIntoView({ block: 'nearest' });
  }, [hasOther, compact]);

  return (
    <div className={styles.optionsScrollFrame}>
      <div className={compact ? `${styles.optionsScrollArea} ${styles.optionsScrollAreaCompact}` : styles.optionsScrollArea}>
        <div className={styles.checklist}>
          {options.map((opt) => {
            const isSelected = selectedValues.includes(opt.value);
            return (
              <button
                key={opt.value}
                type="button"
                ref={opt.value === 'other' ? otherRef : undefined}
                className={[styles.checklistItem, opt.value === 'other' ? styles.otherOptionAnchor : '']
                  .filter(Boolean)
                  .join(' ')}
                onClick={() => onToggle(opt.value)}
                aria-pressed={isSelected}
              >
                <span className={isSelected ? styles.checkboxActive : styles.checkbox} aria-hidden="true">
                  {isSelected ? <Check size={14} weight="bold" /> : null}
                </span>
                <span className={styles.checklistLabel}>{t(opt.labelKey)}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className={styles.optionsScrollFade} aria-hidden="true" />
    </div>
  );
}

interface StepperDotsProps {
  totalSteps: number;
  currentStep: number;
}

function StepperDots({ totalSteps, currentStep }: StepperDotsProps) {
  const { t } = useTranslation('onboarding');
  if (totalSteps === 0) return null;
  const safe = Math.min(Math.max(currentStep, 0), totalSteps - 1);
  return (
    <div
      className={styles.stepper}
      role="progressbar"
      aria-valuemin={1}
      aria-valuemax={totalSteps}
      aria-valuenow={safe + 1}
      aria-label={t('interview.progressLabel')}
    >
      {Array.from({ length: totalSteps }).map((_, i) => (
        <span key={i} className={i === safe ? styles.stepActive : styles.step} aria-hidden="true" />
      ))}
    </div>
  );
}

// ============================================================================
// MAIN COMPONENT
// ============================================================================

const PREPARING_PREVIEW_BACKEND_MS = {
  fast: 600,
  default: 3200,
  slow: 8000,
} as const;

function getPreparingPreviewPace(value: string | null): keyof typeof PREPARING_PREVIEW_BACKEND_MS {
  if (value === 'fast' || value === 'slow') return value;
  return 'default';
}

export function CriarConta() {
  useForceTheme('light');

  const { t } = useTranslation('onboarding');
  const locale = useLocale();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const previewKind = import.meta.env.DEV ? searchParams.get('preview') : null;
  const isPreparingPreview = previewKind === 'preparing' || previewKind === 'preparing-page';
  const previewPace = getPreparingPreviewPace(searchParams.get('pace'));
  const queryClient = useQueryClient();
  const { user, token, isLoading: authLoading, updateUser, register } = useAuth();

  const formRef = useRef<HTMLFormElement | null>(null);
  const resumeAppliedRef = useRef(false);
  const reconstructAttemptedRef = useRef(false);
  const completeOnboardingRef = useRef<() => Promise<void>>(async () => undefined);

  const [step, setStep] = useState<StepId>('email');
  const [includeAccountStep, setIncludeAccountStep] = useState(true);
  const [accountPassword, setAccountPassword] = useState('');
  const [accountError, setAccountError] = useState<string | null>(null);
  const [isCreatingAccount, setIsCreatingAccount] = useState(false);
  const [interviewTurn, setInterviewTurn] = useState<InterviewTurn>('name');
  const [formData, setFormData] = useState<OnboardingFormData>(INITIAL_DATA);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorField, setErrorField] = useState<ValidationErrorField | null>(null);
  const [ideasOpen, setIdeasOpen] = useState(false);
  const [openTaskTopic, setOpenTaskTopic] = useState<FirstTaskTopicId | null>(null);

  const closeFirstTaskIdeas = useCallback(() => {
    setIdeasOpen(false);
    setOpenTaskTopic(null);
  }, []);

  const openFirstTaskIdeas = useCallback(() => {
    setIdeasOpen(true);
    setOpenTaskTopic(FIRST_TASK_TOPICS[0].id);
  }, []);
  const [draftTasks, setDraftTasks] = useState<OnboardingDraftTask[]>([]);

  const [preparingStatus, setPreparingStatus] = useState<PreparingStatus>('idle');
  const [isExiting, setIsExiting] = useState(false);
  const [authReady, setAuthReady] = useState(!authLoading);
  const enterSeedRef = useRef<OnboardingChatSeed | null>(null);
  const enterUserPatchRef = useRef<{ onboardingCompletedAt: string; name?: string } | null>(null);
  const enteringAppRef = useRef(false);
  const isPreparingPreviewRef = useRef(isPreparingPreview);
  isPreparingPreviewRef.current = isPreparingPreview;
  const [previewCycle, setPreviewCycle] = useState(0);
  const isPreparing = preparingStatus === 'pending' || preparingStatus === 'ready';

  useEffect(() => {
    trackPixel('InitiateCheckout');
  }, []);

  useEffect(() => {
    if (!ideasOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeFirstTaskIdeas();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [ideasOpen, closeFirstTaskIdeas]);

  useEffect(() => {
    if (!authLoading) setAuthReady(true);
  }, [authLoading]);

  useEffect(() => {
    if (authLoading) return;
    if (user?.onboardingCompletedAt && preparingStatus === 'idle' && !isExiting && !isPreparingPreview) {
      const hasSeed = Boolean(sessionStorage.getItem(ONBOARDING_CHAT_STORAGE_KEY));
      const consumed = sessionStorage.getItem(ONBOARDING_CHAT_CONSUMED_KEY) === '1';
      if (hasSeed || consumed) {
        navigate('/', { replace: true });
        return;
      }
      if (!token || reconstructAttemptedRef.current) return;
      reconstructAttemptedRef.current = true;
      void completeOnboardingRef.current();
      return;
    }
    if (!user || resumeAppliedRef.current) return;
    resumeAppliedRef.current = true;
    setFormData((prev) =>
      prev.name.trim() || !user.name || user.name === PLACEHOLDER_NAME_SENTINEL
        ? prev
        : { ...prev, name: user.name, email: user.email || '' },
    );
    if (startsAtInterview(user)) {
      setIncludeAccountStep(false);
      setInterviewTurn('name');
      setStep('interview');
    } else {
      setIncludeAccountStep(true);
      setStep('whatsapp');
    }
  }, [authLoading, user, token, navigate, preparingStatus, isExiting, isPreparingPreview]);

  useEffect(() => {
    if (!isPreparingPreview) return;
    setPreparingStatus('pending');
    const timer = window.setTimeout(() => {
      setPreparingStatus('ready');
    }, PREPARING_PREVIEW_BACKEND_MS[previewPace]);
    return () => window.clearTimeout(timer);
  }, [isPreparingPreview, previewPace, previewCycle]);

  const generatedMemory = useMemo(
    () => buildMemorySeed(formData, locale),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      locale,
      formData.name,
      formData.trackingMethods,
      formData.trackingMethodsOther,
      formData.painPoints,
      formData.painPointsOther,
      formData.idealOutcomeText,
    ],
  );

  const hasError = (field: ValidationErrorField) => errorField === field && !!errorMessage;
  const getInputClass = (field: ValidationErrorField) =>
    hasError(field) ? `${styles.input} ${styles.inputError}` : styles.input;
  const updateField = <T extends keyof OnboardingFormData>(field: T, value: OnboardingFormData[T]) => {
    if (errorField && errorField !== 'form') {
      setErrorMessage(null);
      setErrorField(null);
    }
    setFormData((prev) => ({ ...prev, [field]: value }));
  };

  const syncDraftTasks = (next: OnboardingDraftTask[]) => {
    setDraftTasks(next);
    updateField('firstTasksText', serializeDraftTasks(next, locale));
  };

  const appendFirstTaskExample = (example: string) => {
    const title = example.trim();
    if (!title) return;
    const alreadyInDrafts = draftTasks.some(
      (task) => task.title.trim().toLowerCase() === title.toLowerCase(),
    );
    const alreadyInText = formData.firstTasksText
      .split('\n')
      .some((line) => line.trim().toLowerCase() === title.toLowerCase());
    if (alreadyInDrafts && alreadyInText) return;

    if (!alreadyInDrafts) {
      syncDraftTasks([...draftTasks.filter((task) => task.title.trim()), createDraftTask(title)]);
      return;
    }
    updateField(
      'firstTasksText',
      formData.firstTasksText.trim() ? `${formData.firstTasksText.trim()}\n${title}` : title,
    );
  };

  const toggleSelection = (field: SelectionField, value: string, maxSelections?: number) => {
    if (errorField && errorField !== 'form') {
      setErrorMessage(null);
      setErrorField(null);
    }
    setFormData((prev) => {
      const current = prev[field];
      const has = current.includes(value);
      let next: string[];
      if (has) {
        next = current.filter((v) => v !== value);
      } else if (typeof maxSelections === 'number' && current.length >= maxSelections) {
        return prev;
      } else {
        next = [...current, value];
      }
      const nextState: OnboardingFormData = { ...prev, [field]: next };
      if (value !== 'other' || next.includes('other')) return nextState;
      if (field === 'trackingMethods') nextState.trackingMethodsOther = '';
      if (field === 'painPoints') nextState.painPointsOther = '';
      return nextState;
    });
  };

  const getInterviewError = (): StepValidationError | null => {
    if (interviewTurn === 'name') {
      const preferred = formData.name.trim();
      if (!preferred || preferred === PLACEHOLDER_NAME_SENTINEL) {
        return { field: 'name', message: t('validation.name') };
      }
    }
    if (interviewTurn === 'tracking') {
      if (!formData.trackingMethods.length) {
        return { field: 'trackingMethods', message: t('validation.selectOption') };
      }
      if (formData.trackingMethods.includes('other') && !formData.trackingMethodsOther.trim()) {
        return { field: 'trackingMethodsOther', message: t('validation.describeOther') };
      }
    }
    if (interviewTurn === 'pain') {
      if (!formData.painPoints.length) return { field: 'painPoints', message: t('validation.selectChallenge') };
      if (formData.painPoints.includes('other') && !formData.painPointsOther.trim()) {
        return { field: 'painPointsOther', message: t('validation.describeOther') };
      }
    }
    if (interviewTurn === 'first_tasks') {
      const hasDraftTasks = draftTasks.some((task) => task.title.trim());
      if (!hasDraftTasks) {
        return { field: 'firstTasksText', message: t('validation.firstTask') };
      }
    }
    return null;
  };

  const handleWhatsappAuthenticated = (nextUser: { onboardingCompletedAt?: string | null }) => {
    resumeAppliedRef.current = true;
    if (nextUser.onboardingCompletedAt) {
      navigate('/', { replace: true });
      return;
    }
    setInterviewTurn('name');
    setStep('interview');
  };

  const handleCreateAccount = async (e: ReactFormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isCreatingAccount) return;
    const email = formData.email.trim().toLowerCase();
    if (!EMAIL_REGEX.test(email)) {
      setAccountError(t('account.errors.invalidEmail'));
      return;
    }
    // Scored here, not read from the field's strength callback: that one
    // arrives a render late, so Enter right after an autofill would be refused.
    if (zxcvbn(accountPassword, [email]).score < MIN_PASSWORD_STRENGTH) {
      setAccountError(t('account.errors.weakPassword'));
      return;
    }
    setAccountError(null);
    setIsCreatingAccount(true);
    try {
      const { fbc, fbp } = getFbCookies();
      const eventId = generateEventId();
      // Browser Pixel event; the backend sends the same one through CAPI with
      // this eventId, so Meta counts the two as one.
      trackPixel('RegistrationSubmitted', { custom: true, eventId });
      // The name is the first question of the interview, after the email is
      // confirmed; until then the account carries the placeholder, like a
      // WhatsApp sign-up. `register` never resolves: a created account comes
      // back as a "pending verification" error, handled below.
      await register(email, PLACEHOLDER_NAME_SENTINEL, accountPassword, {
        fbc,
        fbp,
        eventId,
        eventSourceUrl: window.location.href,
      });
    } catch (err) {
      const pending = err as { pendingVerification?: boolean; email?: string };
      if (pending?.pendingVerification) {
        navigate('/verify-pending', { state: { email: pending.email || email } });
        return;
      }
      setAccountError(err instanceof Error ? err.message : t('account.errors.createFailed'));
    } finally {
      setIsCreatingAccount(false);
    }
  };

  const switchAccountMethod = (next: 'email' | 'whatsapp') => {
    setAccountError(null);
    setStep(next);
  };

  const enterApp = useCallback(() => {
    if (enteringAppRef.current) return;
    enteringAppRef.current = true;

    if (isPreparingPreviewRef.current) {
      const restart = () => {
        enteringAppRef.current = false;
        setIsExiting(false);
        setPreparingStatus('pending');
        setPreviewCycle((cycle) => cycle + 1);
      };
      const reduced =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduced) {
        restart();
        return;
      }
      setIsExiting(true);
      window.setTimeout(restart, 400);
      return;
    }

    const patch = enterUserPatchRef.current;
    if (patch) {
      updateUser({
        onboardingCompletedAt: patch.onboardingCompletedAt,
        name: patch.name,
        preferred_name: patch.name,
      });
    }

    const go = () => {
      const seed = enterSeedRef.current;
      if (seed) {
        navigate('/', { replace: true, state: { onboardingChat: seed } });
        return;
      }
      navigate('/', { replace: true });
    };

    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (reduced) {
      go();
      return;
    }

    setIsExiting(true);
    window.setTimeout(go, 400);
  }, [navigate, updateUser]);

  const handleCompleteOnboarding = async () => {
    if (!token) {
      setErrorMessage(t('errors.sessionExpired'));
      setErrorField('form');
      return;
    }
    setErrorMessage(null);
    setErrorField(null);
    setPreparingStatus('pending');
    try {
      const response = await fetch(`${API_URL}/api/onboarding/complete`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: formData.name.trim(),
          trackingMethods: formData.trackingMethods,
          painPoints: formData.painPoints,
          trackingMethodsOther: formData.trackingMethodsOther.trim(),
          painPointsOther: formData.painPointsOther.trim(),
          idealOutcomeText: formData.idealOutcomeText.trim(),
          firstTasksText: formData.firstTasksText.trim(),
          firstTasks: draftTasks
            .filter((task) => task.title.trim())
            .map((task) => ({
              title: task.title.trim(),
              dueDate: task.dueDate,
              time: task.time,
            })),
          memorySeedText: generatedMemory,
          locale: getCurrentLocale(),
          ...getTrafficAttribution(),
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        alreadyCompleted?: boolean;
        onboardingCompletedAt?: string;
        taskCount?: number;
        d1ReminderScheduled?: boolean;
        followUpMessage?: string;
        followUp?: {
          ack: string;
          question: string;
          choices: string[];
          taskTitle?: string;
          taskId?: string;
          field?: 'due_date' | 'time' | 'reminders';
          settled?: boolean;
        };
        createdTasks?: OnboardingCreatedTask[];
        firstName?: string;
      };
      if (!response.ok) {
        if (user?.onboardingCompletedAt) {
          navigate('/', { replace: true });
          return;
        }
        setErrorMessage(data.error || t('errors.completeFailed'));
        setErrorField('form');
        setPreparingStatus('error');
        return;
      }
      if (!data.alreadyCompleted) {
        captureStep('first_tasks');
        captureProductEvent('onboarding_completed', {
          task_count: data.taskCount ?? 0,
          d1_reminder_scheduled: Boolean(data.d1ReminderScheduled),
        });
      }
      const savedName = formData.name.trim() || user?.name;
      enterUserPatchRef.current = {
        onboardingCompletedAt: data.onboardingCompletedAt || new Date().toISOString(),
        name: savedName,
      };
      const firstTasksText = formData.firstTasksText.trim();
      const followUp = data.followUp;
      const followUpMessage = data.followUpMessage || followUp?.question || '';
      if (followUpMessage || followUp) {
        const firstName =
          formData.name.trim().split(/\s+/)[0] ||
          data.firstName?.trim() ||
          user?.name?.trim().split(/\s+/)[0] ||
          undefined;
        const seed = {
          userText: firstTasksText,
          followUpMessage,
          followUp,
          createdTasks: data.createdTasks ?? [],
          firstName,
        };
        enterSeedRef.current = seed;
        storeOnboardingChatSeed(seed);
      } else {
        enterSeedRef.current = null;
      }
      await queryClient.invalidateQueries({ queryKey: ['tasks'] });
      setPreparingStatus('ready');
    } catch {
      if (user?.onboardingCompletedAt) {
        navigate('/', { replace: true });
        return;
      }
      setErrorMessage(t('errors.completeFailed'));
      setErrorField('form');
      setPreparingStatus('error');
    }
  };
  completeOnboardingRef.current = handleCompleteOnboarding;

  const handleContinue = async () => {
    if (step !== 'interview' || isPreparing) return;

    const validationError = getInterviewError();
    if (validationError) {
      setErrorMessage(validationError.message);
      setErrorField(validationError.field);
      return;
    }
    setErrorMessage(null);
    setErrorField(null);

    if (interviewTurn === 'name') {
      captureStep('name', token);
      const preferredName = formData.name.trim();
      updateUser({ name: preferredName, preferred_name: preferredName });
      setInterviewTurn('tracking');
      return;
    }
    if (interviewTurn === 'tracking') {
      captureStep('tracking', token);
      setInterviewTurn('pain');
      return;
    }
    if (interviewTurn === 'pain') {
      captureStep('pain', token);
      setInterviewTurn('open');
      return;
    }
    if (interviewTurn === 'open') {
      captureStep('open', token);
      setInterviewTurn('first_tasks');
      return;
    }

    await handleCompleteOnboarding();
  };

  const handleFormSubmit = (e: ReactFormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void handleContinue();
  };

  const handleFormKeyDown = (e: ReactKeyboardEvent<HTMLFormElement>) => {
    if (e.key !== 'Enter') return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (isComposing(e) || e.repeat) return;
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.tagName === 'TEXTAREA' || target.tagName === 'A') return;
    if (target.closest('[data-skip-form-enter]')) return;
    e.preventDefault();
    formRef.current?.requestSubmit();
  };

  const flowSteps = includeAccountStep ? FLOW_STEPS : INTERVIEW_TURNS;
  const currentStepIndex = includeAccountStep
    ? step !== 'interview'
      ? 0
      : 1 + Math.max(0, INTERVIEW_TURNS.indexOf(interviewTurn))
    : Math.max(0, INTERVIEW_TURNS.indexOf(interviewTurn));

  const renderHaveAccountFooter = () => (
    <div className={styles.footer}>
      <span>{t('account.haveAccount')}</span>
      <button type="button" className={styles.footerLink} onClick={() => navigate('/login')}>
        {t('account.signIn')}
      </button>
    </div>
  );

  const renderWhatsappStep = () => (
    <WhatsAppPhoneAuth source="onboarding" onSuccess={handleWhatsappAuthenticated}>
      <div className={styles.footerGroup}>
        {renderHaveAccountFooter()}
        {/* Only someone without a session can still pick the email path. */}
        {!user && (
          <div className={styles.footer}>
            <button
              type="button"
              className={styles.footerLink}
              onClick={() => switchAccountMethod('email')}
            >
              {t('account.withEmail')}
            </button>
          </div>
        )}
      </div>
    </WhatsAppPhoneAuth>
  );

  const renderEmailStep = () => (
    <div className={styles.accountStep}>
      <div className={styles.questionBlock}>
        <h1>{t('account.title')}</h1>
      </div>

      <GoogleLogin
        buttonText={t('account.withGoogle')}
        onError={(error) => setAccountError(error)}
      />

      <div className={styles.dividerContainer}>
        <Divider />
        <span>{t('account.orContinueWith')}</span>
        <Divider />
      </div>

      <form className={styles.accountForm} onSubmit={(e) => void handleCreateAccount(e)} noValidate>
        <Input
          id="account-email"
          name="email"
          type="email"
          label={t('fields.email.label', { ns: 'auth' })}
          autoComplete="email"
          value={formData.email}
          onChange={(e) => {
            setAccountError(null);
            updateField('email', e.target.value);
          }}
          placeholder={t('fields.email.placeholder', { ns: 'auth' })}
        />
        <PasswordInput
          id="account-password"
          name="password"
          label={t('account.passwordLabel')}
          autoComplete="new-password"
          value={accountPassword}
          onChange={(e) => {
            setAccountError(null);
            setAccountPassword(e.target.value);
          }}
          placeholder={t('account.passwordPlaceholder')}
          showStrengthMeter
          minStrength={MIN_PASSWORD_STRENGTH}
          userInputs={[formData.email.trim().toLowerCase()]}
        />

        {accountError && <p className={styles.errorMessage}>{accountError}</p>}

        <Button
          type="submit"
          variant="primary"
          size="medium"
          fullWidth
          disabled={isCreatingAccount}
          loading={isCreatingAccount}
        >
          {t('account.submit')}
        </Button>
      </form>

      <div className={styles.footerGroup}>
        {renderHaveAccountFooter()}
        <div className={styles.footer}>
          <button
            type="button"
            className={styles.footerLink}
            onClick={() => switchAccountMethod('whatsapp')}
          >
            {t('account.withWhatsapp')}
          </button>
        </div>
      </div>
    </div>
  );

  const renderInterviewArtifacts = () => {
    if (interviewTurn === 'name') {
      return (
        <div className={styles.fieldBlock}>
          {hasError('name') && errorMessage && <p className={styles.questionError}>{errorMessage}</p>}
          <input
            className={getInputClass('name')}
            value={formData.name}
            onChange={(e) => updateField('name', e.target.value)}
            placeholder={t('interview.placeholders.name')}
            autoComplete="nickname"
            autoFocus
          />
        </div>
      );
    }

    if (interviewTurn === 'tracking') {
      return (
        <>
          {hasError('trackingMethods') && errorMessage && <p className={styles.questionError}>{errorMessage}</p>}
          <SelectionChips
            options={TRACKING_METHOD_OPTIONS}
            selectedValues={formData.trackingMethods}
            onToggle={(v) => toggleSelection('trackingMethods', v)}
            compact={formData.trackingMethods.includes('other')}
          />
          {formData.trackingMethods.includes('other') && (
            <div className={styles.fieldBlock}>
              {hasError('trackingMethodsOther') && errorMessage && (
                <label className={`${styles.label} ${styles.labelError}`}>{errorMessage}</label>
              )}
              <input
                className={getInputClass('trackingMethodsOther')}
                value={formData.trackingMethodsOther}
                onChange={(e) => updateField('trackingMethodsOther', e.target.value)}
                placeholder={t('interview.placeholders.trackingOther')}
              />
            </div>
          )}
        </>
      );
    }

    if (interviewTurn === 'pain') {
      return (
        <>
          {hasError('painPoints') && errorMessage && <p className={styles.questionError}>{errorMessage}</p>}
          <SelectionChecklist
            options={PAIN_POINT_OPTIONS}
            selectedValues={formData.painPoints}
            onToggle={(v) => toggleSelection('painPoints', v)}
            compact={formData.painPoints.includes('other')}
          />
          {formData.painPoints.includes('other') && (
            <div className={styles.fieldBlock}>
              {hasError('painPointsOther') && errorMessage && (
                <label className={`${styles.label} ${styles.labelError}`}>{errorMessage}</label>
              )}
              <input
                className={getInputClass('painPointsOther')}
                value={formData.painPointsOther}
                onChange={(e) => updateField('painPointsOther', e.target.value)}
                placeholder={t('interview.placeholders.painOther')}
              />
            </div>
          )}
        </>
      );
    }

    if (interviewTurn === 'open') {
      return (
        <div className={styles.fieldBlock}>
          <textarea
            className={styles.textarea}
            value={formData.idealOutcomeText}
            onChange={(e) => updateField('idealOutcomeText', e.target.value)}
            placeholder={t('interview.placeholders.open')}
          />
        </div>
      );
    }

    return (
      <div className={`${styles.fieldBlock} ${styles.fieldBlockFill} ${styles.firstTasksFields}`}>
        {hasError('firstTasksText') && errorMessage && (
          <p className={styles.questionError}>{errorMessage}</p>
        )}
        <div className={styles.composerShell}>
          <OnboardingTaskComposer tasks={draftTasks} onChange={syncDraftTasks} mode="idea" />
        </div>
        {SHOW_FIRST_TASK_IDEAS && (
        <div className={styles.suggestionBlock}>
          <button
            type="button"
            className={styles.suggestionToggle}
            aria-expanded={ideasOpen}
            aria-controls="first-task-ideas-sheet"
            onClick={() => {
              if (ideasOpen) {
                closeFirstTaskIdeas();
                return;
              }
              openFirstTaskIdeas();
            }}
          >
            <span>{t('ideas.toggle')}</span>
            <CaretDown
              size={12}
              weight="bold"
              className={styles.suggestionChevron}
              aria-hidden
            />
          </button>
        </div>
        )}
      </div>
    );
  };

  const renderInterviewStep = () => (
    <>
      <div
        className={
          interviewTurn === 'first_tasks'
            ? `${styles.questionBlock} ${styles.questionBlockInset}`
            : styles.questionBlock
        }
      >
        <h1>
          {interviewTurn === 'first_tasks' ? (
            <Trans t={t} i18nKey="interview.firstTasksTitle" components={{ br: <br /> }} />
          ) : (
            t(INTERVIEW_PROMPT_KEYS[interviewTurn])
          )}
        </h1>
        {interviewTurn === 'first_tasks' && (
          <p>{t('interview.firstTasksSubtitle')}</p>
        )}
      </div>
      {renderInterviewArtifacts()}
      {hasError('form') && errorMessage && <p className={styles.errorMessage}>{errorMessage}</p>}
    </>
  );

  const showFormChrome = step === 'interview';

  if (!authReady && !isPreparingPreview) {
    return (
      <div className={styles.container}>
        <div className={styles.panel}>
          <Logo className={styles.logo} />
          <p className={styles.stepSubtitle}>{t('status.loading', { ns: 'common' })}</p>
        </div>
      </div>
    );
  }

  if (isPreparing) {
    return (
      <div className={isExiting ? `${styles.preparingPage} ${styles.containerExiting}` : styles.preparingPage}>
        {isPreparingPreview && (
          <p className={styles.preparingPreviewBadge}>{t('preparing.previewBadge')}</p>
        )}
        <div className={styles.preparingPageInner}>
          <div className={styles.preparingPageLogoWrap} data-theme="dark">
            <Logo className={styles.preparingPageLogo} />
          </div>
          <OnboardingPreparing
            key={previewCycle}
            isBackendReady={preparingStatus === 'ready'}
            onReady={enterApp}
          />
        </div>
      </div>
    );
  }

  return (
    <div className={styles.container}>
      <div className={step === 'email' ? `${styles.panel} ${styles.panelAccount}` : styles.panel}>
        <Logo className={styles.logo} />
        {SHOW_FIRST_TASK_IDEAS && showFormChrome && interviewTurn === 'first_tasks' && ideasOpen && (
          <div
            className={styles.ideasSheetOverlay}
            onClick={(event) => {
              if (event.target === event.currentTarget) closeFirstTaskIdeas();
            }}
          >
            <div
              id="first-task-ideas-sheet"
              className={styles.ideasSheet}
              role="dialog"
              aria-modal="true"
              aria-label={t('ideas.title')}
              data-skip-form-enter="true"
              onClick={(event) => event.stopPropagation()}
            >
              <div className={styles.ideasSheetHeader}>
                <p className={styles.ideasSheetTitle}>{t('ideas.title')}</p>
                <button
                  type="button"
                  className={styles.ideasSheetClose}
                  onClick={closeFirstTaskIdeas}
                  aria-label={t('actions.close', { ns: 'common' })}
                >
                  <X size={20} weight="regular" />
                </button>
              </div>
              <div className={styles.ideasPanel}>
                <div className={styles.ideaTabs} role="tablist" aria-label={t('ideas.tabsLabel')}>
                  {FIRST_TASK_TOPICS.map((topic) => {
                    const isOpen = openTaskTopic === topic.id;
                    return (
                      <button
                        key={topic.id}
                        type="button"
                        role="tab"
                        aria-selected={isOpen}
                        className={isOpen ? styles.ideaTabActive : styles.ideaTab}
                        onClick={() => setOpenTaskTopic(isOpen ? null : topic.id)}
                      >
                        {t(topic.titleKey)}
                      </button>
                    );
                  })}
                </div>
                {FIRST_TASK_TOPICS.map((topic) => {
                  if (openTaskTopic !== topic.id) return null;
                  return (
                    <div
                      key={topic.id}
                      id={`first-task-topic-${topic.id}`}
                      className={styles.ideaList}
                      role="tabpanel"
                    >
                      {topic.exampleKeys.map((exampleKey) => (
                        <button
                          key={exampleKey}
                          type="button"
                          className={styles.ideaRow}
                          onClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            appendFirstTaskExample(t(exampleKey));
                            closeFirstTaskIdeas();
                          }}
                        >
                          <span>{t(exampleKey)}</span>
                          <Plus size={14} weight="bold" aria-hidden />
                        </button>
                      ))}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {showFormChrome ? (
          <form
            ref={formRef}
            className={styles.form}
            onKeyDown={handleFormKeyDown}
            onSubmit={handleFormSubmit}
          >
            <div className={styles.stepContent}>{renderInterviewStep()}</div>
            <Button
              type="submit"
              variant={
                interviewTurn === 'name' || interviewTurn === 'tracking' || interviewTurn === 'pain'
                  ? 'secondary'
                  : 'primary'
              }
              size="medium"
              fullWidth
              className={styles.formSubmit}
            >
              {interviewTurn === 'first_tasks'
                ? t('interview.createTasks')
                : t('actions.continue', { ns: 'common' })}
            </Button>
            <StepperDots totalSteps={flowSteps.length} currentStep={currentStepIndex} />
          </form>
        ) : (
          <div className={styles.form}>
            <div
              className={
                step === 'email' ? `${styles.stepContent} ${styles.stepContentScroll}` : styles.stepContent
              }
            >
              {step === 'email' ? renderEmailStep() : renderWhatsappStep()}
            </div>
            <StepperDots totalSteps={flowSteps.length} currentStep={currentStepIndex} />
          </div>
        )}
      </div>
    </div>
  );
}

export default CriarConta;
