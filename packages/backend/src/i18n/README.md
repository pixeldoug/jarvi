# Server i18n

Contract: [docs/decisions/0005-i18n.md](../../../../docs/decisions/0005-i18n.md). Languages: `pt-BR` (default) and `en-US`.

| Need | Use |
|---|---|
| Text in the request language | `t(req.locale, 'errors.notFound')` from `src/i18n` |
| API error | `sendError(res, req, 404, 'USER_NOT_FOUND', 'errors.userNotFound')` from `src/i18n/http` → `{ error, code }` |
| Language with no request (schedulers, queues, e-mail, WhatsApp) | `await getUserLocale(userId)` from `src/i18n` |
| User known but `authenticateToken` did not run (login, OTP) | `await getRequestLocale(req, userId)` from `src/middleware/locale` |
| Dates, times, lists, money | `src/i18n/format.ts` (`formatDate`, `formatTime`, `formatWeekday`, `formatList`, `formatCurrency`, …) with the user's `timezone` |
| WhatsApp template per language | `pickTemplateSid('TWILIO_…_CONTENT_SID', locale, ptFallbackSid?)` from `src/i18n/templates` (reads `<NAME>_EN_US`) |

## Catalogs

`locales/<locale>/<namespace>.ts`, namespaces `common`, `errors`, `emails`, `whatsapp`, `notifications`, `agent`, `ai`. pt-BR is the source: add the key there, then in `locales/en-US/<namespace>.ts` (the build fails if en-US has a missing or extra key).

- Variables: `'Oi, {{name}}'` + `t(locale, 'ns.key', { name })`. Never concatenate sentences.
- Plurals: `key_one` / `key_other` (+ optional `key_zero`), called as `t(locale, 'ns.key', { count })`. pt-BR treats 0 as "one".
- Fallback: requested locale → pt-BR → the key itself.

## How `req.locale` is set

`localeMiddleware` (registered in `src/index.ts` before every route) reads `X-Jarvi-Locale`, then `Accept-Language`, else pt-BR. `authenticateToken` then replaces it with `users.locale` when the client did not send `X-Jarvi-Locale`. `users.locale` reads are cached in memory for 5 minutes; `saveUserLocale` / `invalidateUserLocale` keep the cache right.

`src/i18n/locale.ts` mirrors `packages/shared/src/i18n/locale.ts` (Railway builds only this package). Keep them in sync.
