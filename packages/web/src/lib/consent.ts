/**
 * Consent for the non-essential trackers (PostHog, Meta Pixel, OpenAI Ads
 * Pixel). Nothing of theirs loads, sends or writes a cookie before the person
 * accepts; a refusal keeps them off.
 *
 * One cookie, `jarvi_consent` (`granted` / `denied`, 6 months), shared on
 * `.jarvi.life` so the choice made on the site also holds here.
 * Keep this contract in sync with `packages/marketing/app/lib/consent.ts`.
 */

export type ConsentChoice = 'granted' | 'denied';

export const CONSENT_COOKIE = 'jarvi_consent';
const CONSENT_MAX_AGE_SECONDS = 180 * 24 * 60 * 60;

/** Fired on `window` after the person chooses (detail: the choice). */
export const CONSENT_CHANGE_EVENT = 'jarvi:consent-change';

/** Cookies (and PostHog's localStorage key) the trackers write; removed on a refusal. */
const TRACKER_COOKIES = ['_fbc', '_fbp', '__jarvi_attr', '__oppref', '__obref'];
const TRACKER_COOKIE_PREFIXES = ['ph_', '__ph_'];

function isJarviHost(hostname: string): boolean {
  return hostname === 'jarvi.life' || hostname.endsWith('.jarvi.life');
}

export function readConsent(): ConsentChoice | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(new RegExp(`(?:^|; )${CONSENT_COOKIE}=([^;]*)`));
  const value = match ? decodeURIComponent(match[1]) : '';
  return value === 'granted' || value === 'denied' ? value : null;
}

export function hasTrackingConsent(): boolean {
  return readConsent() === 'granted';
}

export function writeConsent(choice: ConsentChoice): void {
  if (typeof document === 'undefined') return;
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  const domain = isJarviHost(window.location.hostname) ? '; Domain=.jarvi.life' : '';
  document.cookie = `${CONSENT_COOKIE}=${choice}; Path=/; Max-Age=${CONSENT_MAX_AGE_SECONDS}; SameSite=Lax${secure}${domain}`;
  window.dispatchEvent(new CustomEvent<ConsentChoice>(CONSENT_CHANGE_EVENT, { detail: choice }));
}

/** Calls `start` now if the person already accepted, or once they do. */
export function whenTrackingAllowed(start: () => void): void {
  if (hasTrackingConsent()) {
    start();
    return;
  }
  const onChange = (event: Event) => {
    if ((event as CustomEvent<ConsentChoice>).detail !== 'granted') return;
    window.removeEventListener(CONSENT_CHANGE_EVENT, onChange);
    start();
  };
  window.addEventListener(CONSENT_CHANGE_EVENT, onChange);
}

/**
 * Deletes what the trackers stored: their cookies on this host and its parent
 * domains, and PostHog's localStorage entries.
 */
export function clearTrackerStorage(): void {
  if (typeof document === 'undefined') return;
  const isTracker = (name: string) =>
    TRACKER_COOKIES.includes(name) || TRACKER_COOKIE_PREFIXES.some((prefix) => name.startsWith(prefix));
  const names = document.cookie
    .split('; ')
    .map((pair) => pair.split('=')[0])
    .filter(isTracker);
  // Host-only, and every parent domain: PostHog's cross-subdomain cookie sits
  // on the registrable domain (`.jarvi.life`), the pixels' on `.jarvi.life`.
  const labels = window.location.hostname.split('.');
  const domains = [''];
  for (let i = 0; i < labels.length - 1; i += 1) {
    domains.push(`; Domain=.${labels.slice(i).join('.')}`);
  }
  for (const name of names) {
    for (const domain of domains) {
      document.cookie = `${name}=; Path=/; Max-Age=0${domain}`;
    }
  }
  try {
    for (const key of Object.keys(window.localStorage)) {
      if (isTracker(key)) window.localStorage.removeItem(key);
    }
  } catch {
    // Storage can be blocked (private mode); the cookies are gone already.
  }
}

/**
 * Records the choice. Storage is cleared first: an acceptance then starts
 * clean, and on a refusal the running trackers stop themselves (main.tsx,
 * PostHog keeps its opt-out marker until the reload). A refusal after an
 * acceptance reloads, since scripts already running cannot be unloaded.
 */
export function chooseTracking(choice: ConsentChoice): void {
  const wasRunning = hasTrackingConsent();
  clearTrackerStorage();
  writeConsent(choice);
  if (choice === 'denied' && wasRunning) window.location.reload();
}
