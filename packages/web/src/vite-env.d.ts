/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_URL: string;
  readonly VITE_GOOGLE_CLIENT_ID: string;
  readonly VITE_APP_NAME: string;
  readonly VITE_PUBLIC_META_PIXEL_ID?: string;
  readonly VITE_PUBLIC_OPENAI_PIXEL_ID?: string;
  readonly VITE_PUBLIC_POSTHOG_KEY?: string;
  /** Stripe Payment Links for Pro (prices with BRL + USD, or BRL only) */
  readonly VITE_STRIPE_PAYMENT_LINK_URL?: string;
  readonly VITE_STRIPE_PAYMENT_LINK_YEARLY_URL?: string;
  /** Optional dollar links, when the dollar prices are separate in Stripe */
  readonly VITE_STRIPE_PAYMENT_LINK_URL_USD?: string;
  readonly VITE_STRIPE_PAYMENT_LINK_YEARLY_URL_USD?: string;
  readonly VITE_STRIPE_BILLING_PORTAL_URL?: string;
  /** Marketing site (Terms / Privacy links); defaults to https://jarvi.life. */
  readonly VITE_MARKETING_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
