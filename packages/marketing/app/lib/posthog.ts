'use client';

import posthog from 'posthog-js';
import { dropInAppBrowserExceptions } from './dropInAppBrowserExceptions';

const POSTHOG_KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY?.trim();

// Only a real PostHog project key (phc_…) enables analytics. Placeholder values
// shipped in local/dev configs are ignored so we never emit events to a bogus
// project.
const isValidKey =
  !!POSTHOG_KEY && POSTHOG_KEY.startsWith('phc_') && !POSTHOG_KEY.includes('SUBSTITUA');

if (typeof window !== 'undefined' && isValidKey && !posthog.__loaded) {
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
    // What people type on the site stays out of the session recordings. Set
    // here, it wins over the project settings in PostHog.
    session_recording: { maskAllInputs: true },
    loaded: (ph) => {
      ph.capture('$pageview', { $current_url: window.location.href });
    },
  });
  // `locale` follows the page language (<html lang>, set from the URL) so
  // funnels can be split by language.
  posthog.register({ platform: 'marketing', locale: document.documentElement.lang || undefined });
}

export { posthog };
