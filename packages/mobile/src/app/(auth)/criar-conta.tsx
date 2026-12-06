import { EmailEntry } from '@/features/auth/email-entry';

/** "Criar conta": e-mail sign-up, with WhatsApp as the extra link. */
export default function SignUpScreen() {
  return <EmailEntry mode="signUp" />;
}
