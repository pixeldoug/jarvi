import { z } from 'zod';
import { mailConfig } from '../providers';
import { fingerprint } from '../secrets';

export const pushPath = '/api/mail/gmail/notifications';
export const historyId = z.string().regex(/^[1-9]\d{0,19}$/);
export const hour = 3_600_000;
export const day = 24 * hour;

// No implicit fallback to an existing sign-in, Calendar or manual Gmail grant.
export function pushConfig() {
  const env = process.env;
  if (env.MAIL_GMAIL_PUSH_ENABLED !== 'true' || env.MAIL_GMAIL_PUSH_BUDGET_APPROVED !== 'true') return null;
  const mail = mailConfig('gmail');
  if (!mail || !mail.redirect.startsWith('https://')) return null;
  const audience = new URL(pushPath, mail.redirect).href;
  const project = env.MAIL_GMAIL_PUSH_PROJECT ?? '';
  const topicId = env.MAIL_GMAIL_PUSH_TOPIC ?? '';
  const subId = env.MAIL_GMAIL_PUSH_SUBSCRIPTION ?? '';
  const email = env.MAIL_GMAIL_PUSH_SERVICE_EMAIL ?? '';
  const subject = env.MAIL_GMAIL_PUSH_SERVICE_ID ?? '';
  const resource = /^[A-Za-z][A-Za-z0-9_.~-]{2,254}$/;
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) ||
      !resource.test(topicId) || !resource.test(subId) || !/^\d{10,30}$/.test(subject) ||
      !z.email().safeParse(email).success || !email.endsWith('@' + project + '.iam.gserviceaccount.com')) return null;
  const topic = 'projects/' + project + '/topics/' + topicId;
  const subscription = 'projects/' + project + '/subscriptions/' + subId;
  const policy = fingerprint(mail, 'policy', mail.clientId, topic, subscription, audience, email, subject);
  return { mail, policy, topic, subscription, audience, email, subject };
}

export type PushConfig = NonNullable<ReturnType<typeof pushConfig>>;
