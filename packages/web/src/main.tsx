// First: picks the language, sets <html lang>/title and adds X-Jarvi-Locale
// to API requests before anything renders or fetches.
import { registerAnalyticsLocale } from './i18n';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/globals.css';
import App from './App';
import posthog from 'posthog-js';
import { PostHogProvider } from 'posthog-js/react';
import { restoreAttributionToUrl } from './lib/attribution';
import { initMetaPixel } from './lib/metaPixel';
import { initOpenAiPixel } from './lib/openaiPixel';
import { dropInAppBrowserExceptions } from './lib/dropInAppBrowserExceptions';
import { readSignupTasks, takeSignupTasks } from './lib/signupTasks';
import { takeUrlSecrets } from './lib/urlSecrets';

// Before any analytics init: reset/verification tokens and the Gmail OAuth
// handoff must not be captured with the page URL, nor what the person wrote on
// the site before signing up.
takeUrlSecrets();
// Also after a reload, until the sign-up is done with them.
const broughtTasks = takeSignupTasks() || readSignupTasks().length > 0;
restoreAttributionToUrl();

const posthogKey = import.meta.env.VITE_PUBLIC_POSTHOG_KEY;

if (posthogKey) {
  posthog.init(posthogKey, {
    // Same-origin reverse proxy (see rewrites in vercel.json) so requests are
    // not blocked by ad/privacy blockers that block us.i.posthog.com directly.
    api_host: '/ingest',
    ui_host: 'https://us.posthog.com',
    capture_pageview: true,
    capture_pageleave: true,
    persistence: 'localStorage+cookie',
    cross_subdomain_cookie: true,
    before_send: dropInAppBrowserExceptions,
    // The browser's own record of this page load keeps the first address, tasks
    // included, and session replays read it. Only here: a mask of our own turns
    // off PostHog's scrubbing, so nothing but the clean address and the timings stay.
    ...(broughtTasks && {
      session_recording: {
        maskCapturedNetworkRequestFn: (request) => ({
          ...request,
          name: request.name?.split('#')[0],
          requestHeaders: undefined,
          requestBody: undefined,
          responseHeaders: undefined,
          responseBody: undefined,
        }),
      },
    }),
  });
  posthog.register({ platform: 'app' });
  // i18n starts before PostHog; later changes register it on their own.
  registerAnalyticsLocale();
}

initMetaPixel();
initOpenAiPixel();

const AppWrapper = () => {
  if (posthogKey) {
    return (
      <PostHogProvider client={posthog}>
        <App />
      </PostHogProvider>
    );
  }
  return <App />;
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppWrapper />
  </StrictMode>
);
