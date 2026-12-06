import { useLocalSearchParams } from 'expo-router';

import { WhatsAppEntry } from '@/features/auth/whatsapp-entry';

/** WhatsApp sign-in or sign-up (`mode`), opened from the link under the e-mail form. */
export default function WhatsAppScreen() {
  const { mode } = useLocalSearchParams<{ mode?: string }>();
  return <WhatsAppEntry mode={mode === 'signUp' ? 'signUp' : 'signIn'} />;
}
