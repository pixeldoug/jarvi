# AGENTS.md

## Cursor Cloud specific instructions

### Architecture

Jarvi is an npm workspaces monorepo with 6 packages:

| Package | Path | Dev command | Port |
|---------|------|-------------|------|
| Backend (Express + TS) | `packages/backend` | `npm run dev:backend` | 3001 |
| Web (React + Vite) | `packages/web` | `npm run dev:web` | 3000 |
| Marketing (Next.js) | `packages/marketing` | `npm run dev:marketing` | 3002 |
| Handbook (VitePress) | `packages/handbook` | `npm run dev:handbook` | 3003 |
| Mobile (Expo, own lockfile) | `packages/mobile` | `npm run dev:mobile` | 8081 |
| Shared (types/tokens) | `packages/shared` | `npm run build:shared` | N/A |

Run backend + web together: `npm run dev` from the root.

### Documentation (orchestrator-agnostic)

Do not put product doctrine only in `.cursor/rules`. Markdown in git is the source of truth. The VitePress site (`npm run dev:handbook`, port 3003) is a **view** of those files — do not treat the URL as canonical.

- Handbook (what Jarvi is, why we decided X): [docs/README.md](docs/README.md)
- Web UI — read [packages/web/compliance.md](packages/web/compliance.md) before changing UI in `packages/web`
- Marketing UI — [packages/marketing/compliance.md](packages/marketing/compliance.md) (stub; do not import web Dialog rules)
- Mobile UI — [packages/mobile/compliance.md](packages/mobile/compliance.md) (stub; do not import web Dialog rules)

### Modern Web Guidance

For browser UI changes in web or marketing, read the package compliance file first. Then use the project's pinned [Modern Web Guidance](https://github.com/GoogleChrome/modern-web-guidance) CLI from the repo root.

- Search for one capability at a time with a short English query (`npm run web:guidance -- search "autosize textarea"`). Read the matching guide with `npm run web:guidance -- retrieve <id>` before choosing an implementation.
- Keep the shared components and the package's browser targets. Check support, preserve working fallbacks, and verify keyboard and reduced-motion behavior where relevant.
- For a broader modernization pass, run `npm run --silent audit:web -- --json`. Review each finding against its `keepWhen` and `dropWhen` criteria before editing, then rerun the scan. It covers a subset of the guides. For example, the web app targets ES2020, so ES2023 array methods are not a drop-in replacement.

### Environment variables

Backend requires a `.env` at `packages/backend/.env` with at minimum:
- `JWT_SECRET` – any 64+ hex chars
- `RESEND_API_KEY` – even a dummy value like `re_dev_placeholder` is required or the backend crashes at startup (the Resend SDK throws if the key is missing)
- `GOOGLE_CLIENT_ID` – placeholder is fine for API-only testing; real OAuth requires valid credentials
- `JARVI_LOCAL_OTP_BYPASS=true` – returns WhatsApp/email login codes in the API response (`devCode`) so local sign-in works without Twilio. Ignored when `NODE_ENV=production`. Never set it on a hosted environment: anyone could then log in as any WhatsApp user.

Plans (Grátis / Pro, see `packages/backend/src/services/planService.ts`):
- `JARVI_FORCE_PLAN=free|pro` – outside production, forces every account onto one plan to test limits and Pro-only features. The 7-day trial counts as Pro; monthly Grátis usage lives in `plan_usage`.
- `STRIPE_PRICE_ID` / `STRIPE_PRICE_ID_ANNUAL` – may list several price ids separated by commas (old and new prices). Prices with both BRL and USD (Stripe currency options) are one id.

Google Calendar (see `packages/backend/src/services/googleCalendar/`):
- The app stays "Em breve" and the sync scheduler stays off until `GOOGLE_CLIENT_ID_OAUTH`, `GOOGLE_CLIENT_SECRET` and `GOOGLE_CALENDAR_REDIRECT_URI` (`…/api/google-calendar/callback`, registered on the OAuth client) are set. The Google Cloud project also needs the Calendar API enabled and the `calendar.events` scope on the consent screen.
- Optional: `GOOGLE_CALENDAR_TOKEN_KEY` (encrypts stored tokens; falls back to `JWT_SECRET`, so changing either one makes users reconnect), `GOOGLE_CALENDAR_IMPORT_DAYS` (1–60, default 14), `GOOGLE_CALENDAR_SYNC_CRON` (default every 10 minutes).

Web requires a `.env` at `packages/web/.env` with:
- `VITE_API_URL=http://localhost:3001/api`

### Database

Dev uses SQLite (auto-created at `packages/backend/jarvi.db`). No external database needed. Migrations run automatically on startup.

### Important caveats

- **Redis not required for core dev**: The WhatsApp/Gmail queue workers will log `ECONNREFUSED` to Redis (port 6379) on startup but the app runs fine without Redis. These are non-blocking background workers.
- **Shared must be built before web/backend**: Run `npm run build:shared` if you change code in `packages/shared`. The update script handles this.
- **Mobile is not an npm workspace**: `packages/mobile` (Expo SDK 58, React 19) has its own `package-lock.json`, because the web is on React 18 and hoisting would mix the two. Install it with `cd packages/mobile && npm install`; add packages with `npx expo install`. Checks: `npm run check` inside `packages/mobile`. See [packages/mobile/README.md](packages/mobile/README.md).
- **ESLint config is broken**: The `.eslintrc.js` files reference `@typescript-eslint/recommended` (v8 style) but use `@typescript-eslint/eslint-plugin` v6 which expects `plugin:@typescript-eslint/recommended`. Use `npx tsc --noEmit` for type checking instead.
- **Few automated tests**: `packages/backend` has `npm test` (node:test via ts-node, `src/**/*.test.ts`; not run in CI yet) and `packages/mobile` has `npm run check` (run in CI). Other workspace packages have no `test` script.
- **Web interactions**: After `npm run build:web`, run `npm run check:interactions -w @jarvi/web` with Playwright Chromium installed. This uses local fixtures for tasks, chat, and notes.
- **Build verification**: `npx tsc --noEmit` in `packages/backend` and `packages/web` are the best static verification checks.

### Quick start for future agents

1. The update script handles `npm install` and `npm run build:shared && npm run build:backend`.
2. Create env files if missing (see above).
3. Start services with `npm run dev` (backend + web concurrently).
4. Health check: `curl http://localhost:3001/health`

### Auth for API testing

You can register a user via POST `/api/auth/register` with `{email, name, password}`, then manually verify in SQLite:
```
cd packages/backend && node -e "
const sqlite3 = require('sqlite3');
const { open } = require('sqlite');
(async () => {
 const db = await open({ filename: './jarvi.db', driver: sqlite3.Database });
 await db.run('UPDATE users SET email_verified = 1 WHERE email = ?', ['YOUR_EMAIL']);
})();
"
```
Then login via POST `/api/auth/login` with `{email, password}` to get a JWT token.

### Local onboarding tests (avoid polluting prod analytics)

Outside `NODE_ENV=production`, the backend skips Slack onboarding alerts, PostHog server events, and Meta CAPI by default. The web app skips PostHog/Meta Pixel lifecycle events when running via Vite dev (`import.meta.env.DEV`).

Override when you need to test integrations locally:
- Backend: `JARVI_EMIT_EXTERNAL_INTEGRATIONS=true` in `packages/backend/.env`
- Web: `VITE_EMIT_PRODUCT_ANALYTICS=true` in `packages/web/.env`

Test accounts still persist in SQLite (`jarvi.db`). Delete test rows manually if needed.
