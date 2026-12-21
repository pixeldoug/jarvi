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
import { takeUrlSecrets } from './lib/urlSecrets';

// Before any analytics init: reset/verification tokens and the Gmail OAuth
// handoff must not be captured with the page URL.
takeUrlSecrets();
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
    session_recording: {
      // A mail preview or OAuth return must never appear in network replay.
      maskCapturedNetworkRequestFn: request =>
        /\/api\/(?:mail|gmail)\/|[?&]handoff=/i.test(request.name) ? null : request,
    },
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
