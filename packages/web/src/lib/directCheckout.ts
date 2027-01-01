/**
 * A new account goes from the sign-up straight to Stripe, once per tab. Whoever
 * comes back without confirming the card gets the plan screen, to choose.
 */
const STORAGE_KEY = 'jarvi:checkout-opened';

export function checkoutWasOpened(): boolean {
  try {
    return sessionStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    // Blocked storage: the plan screen, rather than sending the person to Stripe over and over.
    return true;
  }
}

export function rememberCheckoutOpened(): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, '1');
  } catch {
    // Nothing to remember it with.
  }
}

export function clearCheckoutOpened(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing was stored.
  }
}
