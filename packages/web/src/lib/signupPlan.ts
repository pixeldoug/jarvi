import { isSignupPath } from './signupTasks';

/**
 * The plan the person was looking at on the site (`/criar-conta?plan=annual`,
 * see `withPlan` in packages/marketing/app/lib/appLinks.ts). The sign-up shows
 * its price and the plan screen puts it first; both plans stay there to choose.
 * Kept by this tab, because the plan screen comes after the account is created.
 */
export type SignupPlan = 'monthly' | 'annual';

const PARAM = 'plan';
const STORAGE_KEY = 'jarvi:signup-plan';

const known = (value: string | null): SignupPlan | undefined =>
  value === 'monthly' || value === 'annual' ? value : undefined;

export function readSignupPlan(): SignupPlan | undefined {
  const { pathname, search } = window.location;
  const asked = isSignupPath(pathname) ? known(new URLSearchParams(search).get(PARAM)) : undefined;
  try {
    if (asked) sessionStorage.setItem(STORAGE_KEY, asked);
    return asked ?? known(sessionStorage.getItem(STORAGE_KEY));
  } catch {
    // Blocked storage: only this address knows it.
    return asked;
  }
}

export function clearSignupPlan(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing was stored.
  }
}
