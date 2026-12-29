'use client';

import { posthog } from '../lib/posthog';
import { PostHogProvider as PHProvider, usePostHog } from 'posthog-js/react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useRef, Suspense } from 'react';

function PostHogPageView() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const ph = usePostHog();
  const skippedInitial = useRef(false);

  useEffect(() => {
    if (!pathname || !ph) return;
    // First pageview is captured in posthog.init `loaded` so it isn't delayed
    // by React hydration / Suspense around searchParams.
    if (!skippedInitial.current) {
      skippedInitial.current = true;
      return;
    }
    // Before the visitor accepts, PostHog is not started: nothing to send. When
    // it starts later, its `loaded` callback records the page shown then.
    if (!ph.__loaded) return;
    let url = window.origin + pathname;
    if (searchParams?.toString()) {
      url += `?${searchParams.toString()}`;
    }
    ph.capture('$pageview', { $current_url: url });
  }, [pathname, searchParams, ph]);

  return null;
}

export function PostHogProvider({ children }: { children: React.ReactNode }) {
  return (
    <PHProvider client={posthog}>
      <Suspense fallback={null}>
        <PostHogPageView />
      </Suspense>
      {children}
    </PHProvider>
  );
}
