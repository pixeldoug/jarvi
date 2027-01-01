/**
 * Tasks written on the home page before signing up ("Guardar na Jarvi"). The
 * site hands them over in the URL fragment (`/criar-conta#task=…&task=…`, see
 * `withSignupTasks` in packages/marketing/app/lib/appLinks.ts): a fragment never
 * reaches a server. main.tsx moves them out of the address before any analytics
 * loads, and this tab keeps them until the account is ready, when they are created.
 * With the interview on (signupInterview.ts), they show up there to edit first.
 */
const PARAM = 'task';
const STORAGE_KEY = 'jarvi:signup-tasks';
/** The site sends up to 10 notes and the task of a poster. */
const MAX_TASKS = 11;
const MAX_LENGTH = 200;

const clean = (values: unknown[]): string[] =>
  values
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.replace(/\s+/g, ' ').trim().slice(0, MAX_LENGTH))
    .filter(Boolean)
    .slice(0, MAX_TASKS);

/** Every spelling the router takes: `/Criar-Conta` and `/criar-conta/` too. */
export const isSignupPath = (pathname: string): boolean => /^\/criar-conta\/*$/i.test(pathname);

/** True when this address brought tasks. */
export function takeSignupTasks(): boolean {
  const url = new URL(window.location.href);
  const params = new URLSearchParams(url.hash.slice(1));
  if (!isSignupPath(url.pathname) || !params.has(PARAM)) return false;
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(clean(params.getAll(PARAM))));
  } catch {
    // Blocked storage: the sign-up starts without them.
  }
  url.hash = '';
  window.history.replaceState(window.history.state, '', url.toString());
  return true;
}

export function readSignupTasks(): string[] {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(stored) ? clean(stored) : [];
  } catch {
    return [];
  }
}

export function clearSignupTasks(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing was stored.
  }
}
