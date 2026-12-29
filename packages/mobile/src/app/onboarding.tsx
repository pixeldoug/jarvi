import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { errorMessage } from '@/api/client';
import { onboardingApi } from '@/api/endpoints';
import { useAuth, useCurrentUser } from '@/auth/auth-provider';
import { useConfirmSignOut } from '@/auth/use-confirm-sign-out';
import { setPendingChatSeed } from '@/features/chat/pending-seed';
import { FirstTasksStep } from '@/features/onboarding/first-tasks-step';
import {
  INTERVIEW_PROMPT_KEYS,
  INTERVIEW_STEPS,
  PAIN_POINT_OPTIONS,
  PLACEHOLDER_NAME,
  TRACKING_METHOD_OPTIONS,
  completionPayload,
  buildOnboardingChat,
  createDraftTask,
  skipAnswer,
  stepError,
  type InterviewStep,
  type OnboardingAnswers,
} from '@/features/onboarding/onboarding';
import { OptionList } from '@/features/onboarding/option-list';
import { useCancelTrial } from '@/features/subscription/use-cancel-trial';
import { useSubscription } from '@/features/subscription/use-subscription';
import { queryKeys } from '@/features/tasks/use-tasks';
import { useTheme } from '@/theme/theme-provider';
import { radius, spacing } from '@/theme/tokens';
import { Button } from '@/ui/button';
import { Screen } from '@/ui/screen';
import { Text } from '@/ui/text';
import { TextField } from '@/ui/text-field';

function CancelTrialButton() {
  const { t } = useTranslation('subscription');
  const subscription = useSubscription();
  const { canCancel, canceling, confirmCancel } = useCancelTrial(subscription);
  return canCancel ? <Button label={t('offer.cancel')} variant="ghost" loading={canceling} onPress={confirmCancel} /> : null;
}

export default function OnboardingScreen() {
  const user = useCurrentUser();
  const { updateUser } = useAuth();
  const confirmSignOut = useConfirmSignOut();
  const { colors } = useTheme();
  const { t } = useTranslation(['onboarding', 'common']);
  const queryClient = useQueryClient();
  const initialName = user.preferred_name || user.name;
  const [stepIndex, setStepIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<'tasks' | 'empty' | null>(null);
  const [answers, setAnswers] = useState<OnboardingAnswers>({
    name: initialName && initialName !== PLACEHOLDER_NAME && !initialName.includes('@') ? initialName : '',
    trackingMethods: [],
    trackingMethodsOther: '',
    painPoints: [],
    painPointsOther: '',
    idealOutcomeText: '',
    tasks: [createDraftTask()],
  });

  const [skippedSteps, setSkippedSteps] = useState<InterviewStep[]>([]);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void onboardingApi.recordStep('name', 'started').catch(() => undefined);
  }, []);

  const step = INTERVIEW_STEPS[stepIndex]!;
  const isLast = stepIndex === INTERVIEW_STEPS.length - 1;
  const set = (patch: Partial<OnboardingAnswers>) => {
    setAnswers((current) => ({ ...current, ...patch }));
    if (error) setError(null);
  };
  const toggle = (field: 'trackingMethods' | 'painPoints', value: string) => {
    const current = answers[field];
    const next = current.includes(value) ? current.filter((v) => v !== value) : [...current, value];
    const otherField = field === 'trackingMethods' ? 'trackingMethodsOther' : 'painPointsOther';
    set({ [field]: next, ...(next.includes('other') ? {} : { [otherField]: '' }) });
  };

  const complete = async (finalAnswers: OnboardingAnswers, finalSkips: InterviewStep[]) => {
    const payload = completionPayload(finalAnswers, finalSkips);
    setSubmitting(payload.firstTasks.length ? 'tasks' : 'empty');
    try {
      const response = await onboardingApi.complete(payload);
      const firstName = payload.name.split(/\s+/)[0] || response.firstName?.trim() || undefined;
      setPendingChatSeed(buildOnboardingChat(response, firstName));
      await queryClient.invalidateQueries({ queryKey: queryKeys.tasks });
      // Flips the root guard to the signed-in stack.
      updateUser({
        onboardingCompletedAt: response.onboardingCompletedAt ?? new Date().toISOString(),
        ...(payload.name && { name: payload.name, preferred_name: payload.name }),
      });
    } catch (err) {
      setError(errorMessage(err, t('errors.completeFailed')));
      setSubmitting(null);
    }
  };

  const next = (skip = false) => {
    if (submitting) return;
    const invalid = skip ? null : stepError(step, answers);
    if (invalid) {
      setError(invalid);
      return;
    }
    setError(null);
    const patch = skip ? skipAnswer(step) : {};
    // Back can change the outcome. An empty optional answer is not a skip.
    const skips = skippedSteps.filter((previous) => INTERVIEW_STEPS.indexOf(previous) < stepIndex);
    if (skip) skips.push(step);
    if (isLast) {
      void complete({ ...answers, ...patch }, skips);
      return;
    }
    // `first_tasks` is recorded by /onboarding/complete.
    if (skip) set(patch);
    setSkippedSteps(skips);
    void onboardingApi.recordStep(step, skip ? 'skipped' : 'completed').catch(() => undefined);
    setStepIndex((index) => index + 1);
  };

  if (submitting && !error) {
    return (
      <Screen contentStyle={styles.preparing}>
        <ActivityIndicator color={colors.contentInfo} size="large" />
        <Text variant="heading-sm" align="center">
          {t('preparing.title')}
        </Text>
        {submitting === 'tasks' ? (
          <Text variant="body-md" color="contentSecondary" align="center">
            {t('preparing.body')}
          </Text>
        ) : null}
      </Screen>
    );
  }

  return (
    <Screen
      scroll
      footer={
        <>
          {/* Pinned above the buttons so it stays visible on long steps. */}
          {error ? (
            <View style={[styles.error, { backgroundColor: colors.surfaceSecondary }]} accessibilityLiveRegion="polite">
              <Text variant="body-sm" color="contentNegative">
                {error}
              </Text>
            </View>
          ) : null}
          <Button label={isLast ? t('interview.createTasks') : t('common:actions.continue')} onPress={() => next()} />
          <Button label={t('interview.skip')} variant="ghost" onPress={() => next(true)} />
          {user.hasOffer && <CancelTrialButton />}
          {stepIndex > 0 ? (
            <Button label={t('common:actions.back')} variant="ghost" onPress={() => setStepIndex((index) => index - 1)} />
          ) : (
            <Button label={t('common:actions.signOut')} variant="ghost" onPress={confirmSignOut} />
          )}
        </>
      }
    >
      <View style={styles.progress} accessibilityLabel={t('interview.progress', { current: stepIndex + 1, total: INTERVIEW_STEPS.length })}>
        {INTERVIEW_STEPS.map((id, index) => (
          <View
            key={id}
            style={[styles.progressBar, { backgroundColor: index <= stepIndex ? colors.contentInfo : colors.surfaceSecondary }]}
          />
        ))}
      </View>

      <Text variant="heading-lg">{t(INTERVIEW_PROMPT_KEYS[step])}</Text>

      {step === 'name' ? (
        <TextField
          value={answers.name}
          onChangeText={(name) => set({ name })}
          placeholder={t('interview.placeholders.name')}
          autoFocus
          autoCapitalize="words"
          textContentType="givenName"
          returnKeyType="next"
          onSubmitEditing={() => next()}
          accessibilityLabel={t('interview.nameLabel')}
        />
      ) : null}

      {step === 'tracking' ? (
        <>
          <OptionList
            options={TRACKING_METHOD_OPTIONS}
            selected={answers.trackingMethods}
            onToggle={(value) => toggle('trackingMethods', value)}
          />
          {answers.trackingMethods.includes('other') ? (
            <TextField
              value={answers.trackingMethodsOther}
              onChangeText={(trackingMethodsOther) => set({ trackingMethodsOther })}
              placeholder={t('interview.placeholders.trackingOther')}
              autoFocus
            />
          ) : null}
        </>
      ) : null}

      {step === 'pain' ? (
        <>
          <OptionList options={PAIN_POINT_OPTIONS} selected={answers.painPoints} onToggle={(value) => toggle('painPoints', value)} />
          {answers.painPoints.includes('other') ? (
            <TextField
              value={answers.painPointsOther}
              onChangeText={(painPointsOther) => set({ painPointsOther })}
              placeholder={t('interview.placeholders.painOther')}
              autoFocus
            />
          ) : null}
        </>
      ) : null}

      {step === 'open' ? (
        <TextField
          value={answers.idealOutcomeText}
          onChangeText={(idealOutcomeText) => set({ idealOutcomeText })}
          placeholder={t('interview.placeholders.open')}
          multiline
          autoFocus
          hint={t('interview.optional')}
          accessibilityLabel={t('interview.openLabel')}
        />
      ) : null}

      {step === 'first_tasks' ? <FirstTasksStep tasks={answers.tasks} onChange={(tasks) => set({ tasks })} /> : null}

    </Screen>
  );
}

const styles = StyleSheet.create({
  preparing: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    padding: spacing.xl,
  },
  progress: {
    flexDirection: 'row',
    gap: spacing.xs,
  },
  progressBar: {
    flex: 1,
    height: 4,
    borderRadius: radius.round,
  },
  error: {
    padding: spacing.md,
    borderRadius: radius.sm,
  },
});
