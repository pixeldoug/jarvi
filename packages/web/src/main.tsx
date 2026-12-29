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
import {
  CONSENT_CHANGE_EVENT,
  clearTrackerStorage,
  readConsent,
  whenTrackingAllowed,
  type ConsentChoice,
} from './lib/consent';

// Before any analytics init: reset/verification tokens and the Gmail OAuth
// handoff must not be captured with the page URL.
takeUrlSecrets();

const posthogKey = import.meta.env.VITE_PUBLIC_POSTHOG_KEY;

/**
 * PostHog, Meta Pixel and OpenAI Pixel start only after the person accepts
 * (lib/consent): on load when the choice is already stored (here or on the
 * site), otherwise from the ConsentBanner.
 */
function startTracking(): void {
  restoreAttributionToUrl();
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
    });
    posthog.register({ platform: 'app' });
    // i18n starts before PostHog; later changes register it on their own.
    registerAnalyticsLocale();
  }
  initMetaPixel();
  initOpenAiPixel();
  // A later refusal (Settings) reloads the app without them; until then,
  // nothing more is sent or stored (no $pageleave, no re-saved cookie).
  window.addEventListener(CONSENT_CHANGE_EVENT, (event) => {
    if ((event as CustomEvent<ConsentChoice>).detail !== 'denied') return;
    if (posthog.__loaded) {
      posthog.set_config({ disable_persistence: true });
      posthog.opt_out_capturing();
    }
    window.fbq?.('consent', 'revoke');
  });
}

// After a refusal, drop what is left (PostHog's opt-out marker from the
// reload, cookies from before the choice).
if (readConsent() === 'denied') clearTrackerStorage();
whenTrackingAllowed(startTracking);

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
