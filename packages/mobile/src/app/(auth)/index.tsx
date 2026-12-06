import { EmailEntry } from '@/features/auth/email-entry';

/** First screen of the app: e-mail sign-in, with the other ways in below it. */
export default function SignInScreen() {
  return <EmailEntry mode="signIn" />;
}
