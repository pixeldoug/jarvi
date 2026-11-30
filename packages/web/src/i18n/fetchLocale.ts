/**
 * Adds `X-Jarvi-Locale` to every request the app makes to its own API, so
 * the server answers (errors, AI, e-mails it triggers) in the UI language.
 *
 * Many features call `fetch` directly instead of `apiClient`, so the header
 * is added once here, by wrapping `window.fetch`:
 *   - only for the API (`VITE_API_URL`, or same-origin `/api/…`); third-party
 *     calls (PostHog, Stripe, Google) are left untouched;
 *   - a header the caller already set wins;
 *   - works with string / URL / Request inputs and `Headers` objects, and
 *     does not touch bodies, so uploads and streaming keep working.
 */

import { LOCALE_HEADER, type Locale } from '@jarvi/shared';

const WRAPPED = Symbol.for('jarvi.localeFetch');

type FetchFn = typeof window.fetch;

function apiBaseUrl(): URL | null {
  try {
    return new URL(import.meta.env.VITE_API_URL ?? 'http://localhost:3001', window.location.href);
  } catch {
    return null;
  }
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/** True for URLs that hit the Jarvi API. */
export function isApiRequestUrl(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl, window.location.href);
  } catch {
    return false;
  }
  if (url.origin === window.location.origin && (url.pathname === '/api' || url.pathname.startsWith('/api/'))) {
    return true;
  }
  const base = apiBaseUrl();
  if (!base || url.origin !== base.origin) return false;
  const basePath = base.pathname.replace(/\/+$/, '');
  return basePath === '' || url.pathname === basePath || url.pathname.startsWith(`${basePath}/`);
}

/**
 * Wraps `window.fetch` once (safe to call again, e.g. on HMR).
 * `getLocale` is read on every request, so a language change applies to
 * the next call without reinstalling anything.
 */
export function installLocaleFetch(getLocale: () => Locale): void {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  const current = window.fetch as FetchFn & { [WRAPPED]?: boolean };
  if (current[WRAPPED]) return;

  const originalFetch: FetchFn = current.bind(window);

  const localeFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    let nextInit: RequestInit | undefined;
    try {
      if (isApiRequestUrl(requestUrl(input))) {
        // `init.headers` replaces a Request's own headers, so start from
        // whichever one fetch would actually send.
        const source = init?.headers ?? (input instanceof Request ? input.headers : undefined);
        const headers = new Headers(source);
        if (!headers.has(LOCALE_HEADER)) {
          headers.set(LOCALE_HEADER, getLocale());
          nextInit = { ...init, headers };
        }
      }
    } catch {
      nextInit = undefined;
    }
    return nextInit ? originalFetch(input, nextInit) : originalFetch(input, init);
  }) as FetchFn & { [WRAPPED]?: boolean };

  localeFetch[WRAPPED] = true;
  window.fetch = localeFetch;
}
