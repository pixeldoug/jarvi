import type ptBR from '../pt-BR/common';
import type { CatalogShape } from '../../types';

const common = {
  appName: 'Jarvi',
  you: 'You',
  yes: 'Yes',
  no: 'No',
  today: 'today',
  tomorrow: 'tomorrow',
  yesterday: 'yesterday',
  languages: {
    'pt-BR': 'Português (Brasil)',
    'en-US': 'English (US)',
  },
  messages: {
    auth: {
      accountCreated: 'Account created. Check your email to sign in.',
      emailVerified: 'Email verified! You can sign in now.',
      verificationCodeIfExists: "If that email exists, you'll get a verification code.",
      verificationCodeSent: 'Verification code sent!',
      resetLinkIfExists: "If that email exists, you'll get a link to reset your password.",
      passwordReset: 'Password reset! You can sign in now.',
      passwordCreated: 'Password created! Your account now uses email and password.',
      googleUnlinkedWhatsapp: "Google unlinked. From now on, you'll sign in with WhatsApp only.",
      googleUnlinked: 'Google unlinked. Next time, sign in with your email and password.',
      googleLinked: 'Google linked.',
      emailCodeSent: 'We sent a code to this email. Confirm it to turn it on.',
      emailDisconnected: "Email disconnected. From now on, you'll sign in with WhatsApp only.",
    },
    account: {
      avatarUpdated: 'Photo updated.',
      avatarRemoved: 'Photo removed.',
      profileUpdated: 'Profile updated.',
      confirmationEmailSent: 'We sent a confirmation email to your new address. Check your inbox.',
      passwordUpdated: 'Password updated.',
      whatsappCodeSent: 'Code sent on WhatsApp.',
      whatsappLocalCode: "WhatsApp isn't available here. Use the local code to continue.",
      whatsappLinked: 'WhatsApp connected.',
      whatsappUnlinked: 'WhatsApp disconnected.',
      memoryUpdated: 'Memory updated.',
      accountDeleted: 'Account deleted.',
    },
    earlyAccess: {
      received: "Got it! We'll be in touch soon.",
      updated: 'Your onboarding was updated.',
    },
    tasks: {
      subtaskDeleted: 'Subtask deleted.',
      reminderDeleted: 'Reminder deleted.',
    },
    notes: {
      shared: 'Note shared.',
      sharePermissionUpdated: 'Permission updated.',
      unshared: 'Note unshared.',
    },
    subscription: {
      created: 'Subscription created.',
      cancelled: 'Subscription canceled.',
      trialExtended: 'Your trial was extended by 1 day.',
    },
  },
  onboarding: {
    memorySeed: 'Your name is {{name}}. Ideal outcome: {{idealOutcome}}',
  },
  mcp: {
    defaultTokenName: 'Key',
  },
} satisfies CatalogShape<typeof ptBR>;

export default common;
