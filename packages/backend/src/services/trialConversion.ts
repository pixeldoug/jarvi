import type Stripe from 'stripe';
import { getDatabase, getPool, isPostgreSQL } from '../database';
import { allowsAdConversionEvents, clientPlatformProperties } from '../utils/clientPlatform';
import { firstNameForMatching } from '../utils/placeholderName';
import { OFFER } from './chatgptOffer';
import { sendMetaEvent } from './metaCapiService';
import { campaignForAccount, campaignProperties } from './onboardingAttribution';
import { sendOpenAiTrialStarted } from './openaiCapiService';
import { captureServer } from './posthogService';
import { postTrialStartedNotification } from './slackApprovalService';
import { getPublicPrices } from './stripeService';

interface TrialAccount {
  id: string;
  email: string;
  name: string;
  whatsapp_phone: string | null;
  meta_fbc: string | null;
  meta_fbp: string | null;
  openai_oppref: string | null;
  openai_obref: string | null;
  signup_attribution_json: string | null;
  locale: string | null;
}

const COLUMNS = 'id, email, name, whatsapp_phone, meta_fbc, meta_fbp, openai_oppref, openai_obref, signup_attribution_json, locale';

const readAccount = async (userId: string): Promise<TrialAccount | undefined> =>
  isPostgreSQL()
    ? (await getPool().query<TrialAccount>(`SELECT ${COLUMNS} FROM users WHERE id = $1`, [userId])).rows[0]
    : getDatabase().get<TrialAccount>(`SELECT ${COLUMNS} FROM users WHERE id = ?`, [userId]);

/**
 * The card was confirmed and the 7 days began: the conversion of the card
 * offer. Reported once per account, by the Stripe webhook, so it does not
 * depend on the person coming back to the app. Never throws.
 */
export async function reportTrialStarted(trial: {
  userId: string;
  session: Stripe.Checkout.Session;
  subscription: Stripe.Subscription;
  startedMs: number;
  plan: string | null;
}): Promise<void> {
  try {
    const user = await readAccount(trial.userId);
    if (!user) return;
    const { session, subscription, startedMs } = trial;
    const plan = trial.plan ?? undefined;
    const currency = (session.currency ?? 'brl').toUpperCase();
    const quote = await getPublicPrices(user.locale).catch(() => null);
    const amount = quote?.prices.find((price) => price.plan === plan && price.currency === currency)?.amount;
    const endsAt = subscription.trial_end ? new Date(subscription.trial_end * 1000) : null;
    const saved = campaignForAccount(user.signup_attribution_json);
    const campaign = !saved.utmSource && user.openai_oppref ? { ...saved, utmSource: 'chatgpt', utmMedium: 'cpc' } : saved;
    const userAgent = session.metadata?.userAgent;

    captureServer(user.id, 'trial_started', {
      source: 'backend',
      [OFFER]: session.metadata?.variant,
      plan,
      currency,
      price: amount == null ? undefined : amount / 100,
      trial_ends_at: endsAt?.toISOString(),
      ...campaignProperties(campaign),
      ...clientPlatformProperties(userAgent),
    }, user.email);

    const reports: Promise<unknown>[] = [
      postTrialStartedNotification({
        userId: user.id,
        name: user.name,
        email: user.email,
        contactValue: user.whatsapp_phone ?? '',
        utmSource: campaign.utmSource ?? null,
        utmMedium: campaign.utmMedium ?? null,
        utmCampaign: campaign.utmCampaign ?? null,
        referringDomain: campaign.referringDomain ?? null,
        planLabel: [
          plan === 'annual' ? 'Anual' : plan === 'monthly' ? 'Mensal' : 'Pro',
          amount != null && new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(amount / 100),
        ].filter(Boolean).join(' · '),
        firstCharge: endsAt?.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) ?? '—',
      }),
    ];
    if (allowsAdConversionEvents(userAgent)) {
      const eventId = `trial_${user.id}`;
      const firstName = firstNameForMatching(user.name);
      const sourceUrl = 'https://app.jarvi.life/criar-conta';
      reports.push(
        sendMetaEvent({
          eventName: 'StartTrial',
          eventId,
          eventSourceUrl: sourceUrl,
          eventTime: Math.floor(startedMs / 1000),
          userData: {
            email: user.email, externalId: user.id, firstName, clientUserAgent: userAgent,
            fbc: user.meta_fbc, fbp: user.meta_fbp,
          },
          // Nothing is paid today.
          customData: { value: 0, currency, content_name: plan },
        }),
        sendOpenAiTrialStarted({
          eventId, timestampMs: startedMs, sourceUrl, planId: plan, oppref: user.openai_oppref,
          user: {
            email: user.email, phone: user.whatsapp_phone, externalId: user.id, firstName,
            obref: user.openai_obref, userAgent,
          },
        }),
      );
    }
    for (const result of await Promise.allSettled(reports)) {
      if (result.status === 'rejected') console.error('[trial_started] Report failed:', result.reason);
    }
  } catch (error) {
    console.error('[trial_started] Could not report the trial:', error);
  }
}
