import createMDX from '@next/mdx';
import createNextIntlPlugin from 'next-intl/plugin';

const withMDX = createMDX({});
// Locale routing + messages: i18n/routing.ts, i18n/request.ts, proxy.ts.
const withNextIntl = createNextIntlPlugin('./i18n/request.ts');

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  pageExtensions: ['js', 'jsx', 'ts', 'tsx', 'md', 'mdx'],
  // Required so PostHog's reverse-proxy paths (with/without trailing slash) work.
  skipTrailingSlashRedirect: true,
  experimental: {
    // app/global-not-found.tsx: 404 for requests outside any locale. There is
    // no root app/layout.tsx; the document lives in app/[locale]/layout.tsx.
    globalNotFound: true,
  },
  async redirects() {
    // The v2 preview became the site (v1 is archived at /v1).
    return [
      { source: '/v2', destination: '/', permanent: true },
      { source: '/v2/precos', destination: '/precos', permanent: true },
      { source: '/en/v2', destination: '/en', permanent: true },
      { source: '/en/v2/pricing', destination: '/en/pricing', permanent: true },
    ];
  },
  async headers() {
    // The two home pages at their own addresses: out of search even for crawlers
    // that skip the HTML. By URL, so whichever one `/` shows stays in search.
    return ['/v3', '/en/v3', '/home-v2', '/en/home-v2'].map((source) => ({
      source,
      headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }],
    }));
  },
  async rewrites() {
    // Same-origin reverse proxy for PostHog ingestion, to dodge ad/privacy
    // blockers that block us.i.posthog.com. Mirrors the web app's vercel.json.
    // proxy.ts skips /ingest, so these never get a locale prefix.
    return [
      {
        source: '/ingest/static/:path*',
        destination: 'https://us-assets.i.posthog.com/static/:path*',
      },
      {
        source: '/ingest/:path*',
        destination: 'https://us.i.posthog.com/:path*',
      },
      {
        // A missing top-level file (`/missing.png`) is skipped by proxy.ts and
        // would match `app/[locale]` as a bogus locale, whose `notFound()` only
        // sends an empty error shell. This afterFiles rewrite runs after
        // public files and static routes (robots.txt, sitemap.xml) are checked,
        // and sends it to a path no route matches, so app/global-not-found.tsx
        // renders the 404 on the server. Not `/pt-BR.rsc` and the like: on Vercel
        // that is the home page itself, being prefetched.
        source: '/:file((?!(?:pt-BR|en-US)\\.)[^/]*\\.[^/]*)',
        destination: '/pt-BR/:file',
      },
    ];
  },
};

export default withNextIntl(withMDX(nextConfig));
