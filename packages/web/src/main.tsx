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
import { trackPixelPage } from './lib/metaPixel';
import { initOpenAiPixel } from './lib/openaiPixel';
import { dropInAppBrowserExceptions } from './lib/dropInAppBrowserExceptions';
import { readSignupPlan } from './lib/signupPlan';
import { takeSignupTasks } from './lib/signupTasks';
import { takeUrlSecrets } from './lib/urlSecrets';

// Before any analytics init: reset/verification tokens and the Gmail OAuth
// handoff must not be captured with the page URL, nor what the person wrote on
// the site before signing up.
takeUrlSecrets();
takeSignupTasks();
restoreAttributionToUrl();
// Kept from the start: the sign-up may go on without the prices on screen.
readSignupPlan();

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
    // Tasks, notes and chats are the person's own words: PostHog gets where they
    // click and how the screen moves, never what is written there. These win over
    // the project settings in PostHog.
    mask_all_text: true,
    autocapture: {
      element_attribute_ignorelist: ['title', 'aria-label', 'alt', 'placeholder', 'value'],
      // A link the person pasted would go with the click, so those clicks stay out.
      css_selector_ignorelist: ['a[href]:not([href^="/"])', '.ph-no-autocapture', '[data-ph-no-autocapture]'],
    },
    enable_recording_console_log: false,
    session_recording: {
      maskAllInputs: true,
      maskTextSelector: '*',
      maskAllElementAttributes: true,
      blockSelector: 'img, video',
      // The browser's own record of a page load keeps the first address, tasks
      // brought from the site included. A mask of our own turns off PostHog's
      // scrubbing, so nothing but the clean address and the timings stay.
      maskCapturedNetworkRequestFn: (request) => ({
        ...request,
        name: request.name?.split(/[?#]/)[0],
        requestHeaders: undefined,
        requestBody: undefined,
        responseHeaders: undefined,
        responseBody: undefined,
      }),
    },
  });
  posthog.register({ platform: 'app' });
  // i18n starts before PostHog; later changes register it on their own.
  registerAnalyticsLocale();
}

trackPixelPage(window.location.pathname);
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
