import { useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';

/**
 * The terms for new accounts on the sign-in screens.
 *
 * Google and WhatsApp can also open an account there, but most people already
 * have one. So the terms of the official offer are held back until the API
 * answers that this login has no account yet: it never opens one for terms that
 * were not on screen. An experiment's visit fixes the offer of the account, so
 * its terms are on screen from the start.
 */
export function useNewAccountTerms() {
  const { signupVisit, user } = useAuth();
  const [noAccount, setNoAccount] = useState(false);
  const offer = !user && signupVisit?.variant !== 'A' ? signupVisit : undefined;
  const held = offer?.campaign === 'official' && !noAccount;
  return {
    /** The offer whose terms go on screen. */
    offer: held ? undefined : offer,
    /** There is an offer, but its terms are not on screen: the API must not take them as seen. */
    held,
    noAccount,
    showTerms: () => setNoAccount(true),
  };
}

export type NewAccountTermsState = ReturnType<typeof useNewAccountTerms>;
