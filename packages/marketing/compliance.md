# Marketing UI compliance

This is the **implementation contract** for `packages/marketing` (Next.js public site). It is not the Jarvi handbook — see [docs/README.md](../../docs/README.md).

## Status

The first rules are the locale/routing contract below. Add new must/must-not rules (layout, SEO chrome, marketing components) **here**.

## Languages and routing (must)

Decision: [docs/decisions/0005-i18n.md](../../docs/decisions/0005-i18n.md). Library: `next-intl`.

- **Locales**: `pt-BR` (default) and `en-US`, from `i18n/locale.ts`. That file copies `packages/shared/src/i18n/locale.ts` (marketing does not depend on `@jarvi/shared`): keep them equal.
- **URLs** (`i18n/routing.ts`): pt-BR has no prefix, en-US lives under `/en`. Localized pathnames:

  | Internal route (`app/[locale]/…`) | pt-BR | en-US |
  |---|---|---|
  | `/` | `/` | `/en` |
  | `/manifesto` | `/manifesto` | `/en/manifesto` |
  | `/termos-de-uso` | `/termos-de-uso` | `/en/terms` |
  | `/politica-de-privacidade` | `/politica-de-privacidade` | `/en/privacy` |
  | `/precos` | `/precos` | `/en/pricing` |
  | `/v1` (first home page, archived for internal reference; noindex, not in the sitemap) | `/v1` | `/en/v1` |
  | `/v3` (home page while the card offer is on; noindex, not in the sitemap) | `/v3` | `/en/v3` |
  | `/home-v2` (home page otherwise; noindex, not in the sitemap) | `/home-v2` | `/en/home-v2` |

  `/` shows one of two home pages (`app/[locale]/(site)/page.tsx`): `HomeV3` (`app/[locale]/v3/`), whose copy says that the trial takes a card, only while that is the official offer (`JARVI_OFFICIAL_OFFER=C`, confirmed by the API); else `HomeV2` (next to `/precos`, in the route group `app/[locale]/(site)/`). Do not show `HomeV3` at `/` with another offer without changing its copy. The old `/v2` preview URLs redirect to `/` (next.config.mjs).

  Do not rename the pt-BR URLs. A new page gets an entry in `pathnames`, in `PAGES` (app/sitemap.ts) and its own `generateMetadata`.
- **Detection** (`proxy.ts`, Next 16 proxy): the URL decides the language of every page; next-intl runs with `localeDetection: false` and `localeCookie: false`. Only `/`, on an arrival from outside the site (not `Sec-Fetch-Site: same-origin`), follows the `jarvi_locale` cookie, then `Accept-Language`, and may redirect to `/en`. Every other pt-BR URL (`/manifesto`, `/termos-de-uso`, …) always opens in pt-BR, whatever the cookie or browser language. The proxy matcher must keep skipping `/ingest` (PostHog proxy), `/api`, `/_next`, `/_vercel`, `*opengraph-image*` and every path with a file extension (`robots.txt`, `sitemap.xml`, `/assets/*`, favicons).
- **Cookie**: `jarvi_locale` (value `pt-BR` / `en-US`, 1 year). Only an explicit choice writes it: the footer `LanguageSwitcher` links carry `?lang=<locale>`, and `proxy.ts` saves the cookie and redirects to the same URL without the param (works without JS and from "open in new tab"). Viewing a page never writes it. On `jarvi.life` hosts it is set on `.jarvi.life` so app.jarvi.life opens in the same language; elsewhere it stays host-only.
- **Links to the app** go through `app/lib/appLinks.ts` and always carry `?lang=<locale>` next to the UTM/attribution params. The app route `/criar-conta` is the same in every language.
- **Copy**: every visible string lives in `messages/pt-BR.json` and `messages/en-US.json` (same keys; the TypeScript types come from pt-BR via `global.d.ts`, so a missing pt key fails the typecheck). No concatenation: use ICU placeholders and `t.rich` for inline links. Keep ids in constants and call `t()` at render time.
- **Shared chrome**: nav, footer (with the language switcher) and the closing CTA copy come from `app/components/SiteNav`, `app/components/SiteFooter` and the `cta` messages. Do not copy that markup or copy into a page again; pass the page's CSS-module classes instead.
- **Long-form content is per locale, not keys**: legal bodies in `content/legal/<locale>/{terms,privacy}.mdx`, the manifesto essay in `content/manifesto/<locale>.tsx` (wired in `content/*/index.ts`). The en-US legal texts are drafts until legal review.
- **SEO**: each page builds its metadata with `buildPageMetadata` (`app/lib/seo.ts`): own canonical, `hreflang` for every locale plus `x-default` (pt-BR), `og:locale` `pt_BR`/`en_US`, and the per-locale OG image (`app/[locale]/opengraph-image.tsx`). The `[locale]` layout must not set a canonical.
- `<html lang>` comes from the URL locale. There is no root `app/layout.tsx`: the document (`app/components/SiteDocument`) is rendered by `app/[locale]/layout.tsx` and by `app/global-not-found.tsx`.
- **404**: `app/global-not-found.tsx` (`experimental.globalNotFound`) is the only 404 page, in the URL's language (`/en/nope` in English). It must stay server-rendered: an unknown URL has to match no route, so `app/[locale]/layout.tsx` keeps `dynamicParams = false`, there is no `[...rest]` catch-all, and the afterFiles rewrite in `next.config.mjs` sends missing top-level files (`/missing.png`) to an unmatched path. Do not call `notFound()` for unknown URLs from a dynamic page: that only sends an empty error shell and draws the 404 on the client.
- Screenshots and videos on the landing still show the pt-BR app. Until there are English versions, en-US reuses them.

## Do not import web overlay rules

Do **not** apply [packages/web/compliance.md](../web/compliance.md) Dialog stacking rules to this package. Marketing is a different surface (pages, not the logged-in app `Dialog`).

## When you change marketing UI

1. Read this file.
2. Reuse existing marketing components and styles in this package.
3. Product voice: [docs/brand/README.md](../../docs/brand/README.md).
