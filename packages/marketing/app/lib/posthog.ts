'use client';

import posthog from 'posthog-js';
import { hasTrackingConsent } from './consent';
import { dropInAppBrowserExceptions } from './dropInAppBrowserExceptions';

const POSTHOG_KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY?.trim();

// Only a real PostHog project key (phc_…) enables analytics. Placeholder values
// shipped in local/dev configs are ignored so we never emit events to a bogus
// project.
const isValidKey =
  !!POSTHOG_KEY && POSTHOG_KEY.startsWith('phc_') && !POSTHOG_KEY.includes('SUBSTITUA');

/**
 * Starts PostHog. Only after the visitor accepted the trackers (lib/consent):
 * on load when the choice is already stored, or from the consent banner.
 */
export function startPostHog(): void {
  if (typeof window === 'undefined' || !isValidKey || posthog.__loaded) return;
  posthog.init(POSTHOG_KEY, {
    // Same-origin reverse proxy (see rewrites in next.config.mjs) so requests
    // are not blocked by ad/privacy blockers that block us.i.posthog.com.
    api_host: '/ingest',
    ui_host: 'https://us.posthog.com',
    capture_pageview: false,
    capture_pageleave: true,
    persistence: 'localStorage+cookie',
    cross_subdomain_cookie: true,
    before_send: dropInAppBrowserExceptions,
    loaded: (ph) => {
      ph.capture('$pageview', { $current_url: window.location.href });
    },
  });
  // `locale` follows the page language (<html lang>, set from the URL) so
  // funnels can be split by language.
  posthog.register({ platform: 'marketing', locale: document.documentElement.lang || undefined });
}

/** Stops PostHog before the page reloads after a refusal: no more events or cookies. */
export function stopPostHog(): void {
  if (!posthog.__loaded) return;
  posthog.set_config({ disable_persistence: true });
  posthog.opt_out_capturing();
}

if (typeof window !== 'undefined' && hasTrackingConsent()) {
  startPostHog();
}

export { posthog };
