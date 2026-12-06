import type ptBR from '../pt-BR/emails';
import type { CatalogShape } from '../../types';

const emails = {
  greeting: 'Hi, {{name}}!',
  greetingNoName: 'Hi!',
  linkFallback: "If the button doesn't work, copy and paste this link into your browser:",
  verification: {
    subject: 'Verify your email - Jarvi',
    title: 'Verify your email',
    preheader: 'Your Jarvi verification code',
    heading: 'Confirm your account',
    intro: 'Hi, {{name}}! To start using the app, confirm your email with the code below.',
    introNoName: 'Hi! To start using the app, confirm your email with the code below.',
    expiry:
      "This code expires in 24 hours. If you didn't create a Jarvi account, you can ignore this email.",
  },
  passwordReset: {
    subject: 'Reset your password - Jarvi',
    title: 'Reset your password',
    preheader: 'Your Jarvi password reset link',
    body: 'We got a request to reset the password for your account. Click the button below to create a new one:',
    button: 'Reset password',
    expiry:
      "This link expires in 1 hour. If you didn't ask to reset your password, you can ignore this email.",
  },
  emailChange: {
    subject: 'Confirm your new email - Jarvi',
    title: 'Confirm your new email',
    preheader: 'Confirm your new email on Jarvi',
    body: 'You asked to change your account email to <strong>{{email}}</strong>. Click the button below to confirm:',
    button: 'Confirm new email',
    expiry:
      "This link expires in 24 hours. If you didn't ask for this change, you can ignore this email.",
  },
  googleAccount: {
    subject: 'Your Jarvi account - Sign in with Google',
    title: 'Your Jarvi account - Sign in with Google',
    preheader: 'Sign in to Jarvi with Google',
    body: 'We got a request to reset the password for your account, but <strong>your account was created with Google sign-in</strong>.',
    instructions: 'To get into your account, use the "Continue with Google" button on the sign-in screen:',
    button: 'Go to sign in',
    footer:
      "Your password is managed by Google. If you didn't ask to reset your password, you can ignore this email. Your account is still secure.",
  },
  earlyAccess: {
    subject: 'Your early access is approved - Jarvi',
    title: 'Early access approved - Jarvi',
    preheader: 'Your early access to Jarvi is approved',
    heading: 'Good news, {{name}}!',
    body: 'Your early access to Jarvi is approved. You can now sign in and create your account.',
    button: 'Create account / Sign in',
    footer: "If you didn't request early access, you can ignore this email.",
  },
} satisfies CatalogShape<typeof ptBR>;

export default emails;
