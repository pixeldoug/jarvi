/**
 * The front ends this API trusts: the ones CORS answers, and the only places
 * Stripe Checkout may send a buyer back to. One list for both, read from the
 * environment on each call.
 */

export const FIRST_PARTY_FRONTENDS = [
  'https://app.jarvi.life',
  'https://staging.jarvi.life',
  'https://dev.jarvi.life',
];

export const DEV_FRONTENDS = ['http://localhost:3000', 'http://localhost:5173', 'http://localhost:4173'];

const VERCEL_PREVIEW = /^https:\/\/[a-zA-Z0-9-]+-[a-zA-Z0-9]+-stridesdigitals-projects\.vercel\.app$/;

const splitOrigins = (value?: string): string[] =>
  (value || '')
    .split(',')
    .map((item) => item.trim().replace(/\/$/, ''))
    .filter(Boolean);

/** Production origins: ours plus FRONTEND_ORIGINS / FRONTEND_URL / CORS_ORIGIN. */
export function productionFrontendOrigins(): string[] {
  return [
    ...new Set([
      ...FIRST_PARTY_FRONTENDS,
      ...splitOrigins(process.env.FRONTEND_ORIGINS),
      ...splitOrigins(process.env.FRONTEND_URL),
      ...splitOrigins(process.env.CORS_ORIGIN),
    ]),
  ];
}

/** The fixed list for this environment (Vercel previews are matched apart). */
export function allowedFrontendOrigins(): string[] {
  return process.env.NODE_ENV === 'production' ? productionFrontendOrigins() : DEV_FRONTENDS;
}

export function isAllowedFrontendOrigin(origin: string | undefined | null): boolean {
  return Boolean(origin) && (allowedFrontendOrigins().includes(origin as string) || VERCEL_PREVIEW.test(origin as string));
}
