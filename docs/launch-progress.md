# Launch progress

## GO-LIVE CHECKLIST (branch `chore/launch-ready`)

Status: the code side is finished. `npm test` (450 tests), `npm run lint` and `npm run arch` pass. Nothing is pushed. Step-by-step instructions for the items below are in [go-live.md](go-live.md); the reasoning is in [decisions.md](decisions.md) (49 onwards).

### Done in code

- [x] **Clean architecture, enforced:** layers, lifecycles and providers were already in place; this branch added `providers-only-via-container`, `providers-no-http`, `utils-stay-pure` and `middlewares-no-handlers` rules (`npm run arch`), one `errorBody` helper for every error response, removed dead exports and the unused `knip.json`.
- [x] **Photos:** projection (only the bytes asked for), size-capped in-memory cache, ETag/304 and immutable `?v=` URLs verified, `Server-Timing` on photo routes, a `mongo` and an `r2` storage provider (no package: SigV4 over `fetch`, tested against AWS vectors), CDN URLs in API responses, API route redirects R2 photos, quick publish follows `STORAGE_PROVIDER`, `scripts/migrate-images-to-r2.js` (dry run by default, verifies, never deletes unless `--delete-source`). Fake-R2 tests.
- [x] **Logging:** `LOG_LEVEL` (default `info` in production, `debug` locally), `MANLY_DEBUG` kept as an alias, JSON lines with `timestamp, level, event, requestId, route, status, duration` in production, a test that scans log lines for emails, phones, PIN codes, street text and Razorpay ids.
- [x] **Error tracking:** `SENTRY_DSN` turns on allowlisted 5xx and crash reports over plain `fetch` (no `@sentry/node`).
- [x] **Payments:** live mode is a key swap (`rzp_live_` accepted only with `NODE_ENV=production`); the webhook verifies the signature on the raw body and is idempotent; the four events and the ₹1 live test are in go-live.md.
- [x] **Email:** sender from `NOTIFY_EMAIL_FROM`; production refuses to boot with a `resend.dev` sender; DNS steps (SPF, DKIM, DMARC) documented.
- [x] **Production config:** boot names every missing required setting; R2 and `LOG_LEVEL` are validated; **WhatsApp is no longer required** (unset means off in production); `render.yaml` lists every variable `sync: false`, Singapore, `/healthz`, Node pinned by `.node-version`; `STOREFRONT_ORIGINS` must be exact https origins (apex and www); `TRUST_PROXY` required; graceful shutdown (25 s, inside Render's 30 s) is tested.
- [x] **Data safety:** `scripts/backup-db.js` and `scripts/restore-db.js` (checksummed, dry run by default, refuse non-empty targets); routine documented.
- [x] **Test data:** `scripts/cleanup-test-data.js` now also removes the test products `2test`, `test`, `test25`, `test-product-delete-me` (exact slugs) with their photos, reviews and stock history, sparing any product an order still refers to.
- [x] **Security:** `npm audit` reports 0 vulnerabilities; gitleaks over all 148 commits finds only test-fixture passwords and an OpenAPI sample field (no real secret); no `.env*` file is tracked except `.env.example`; CSP, HSTS (production), `nosniff`, frame-deny on every response; session cookie `HttpOnly`, `SameSite=Lax`, `Secure` in production; rate limits on login, register, forgot/reset password, change password, checkout quote and payment, coupon attempts, enquiries, after-sales, reviews and uploads.

### Needs Somnath (accounts, DNS, keys, decisions)

1. **Apply `.env.example`:** `cp docs/env.example.proposed .env.example` (I may not edit `.env*`), then delete the proposed file. Nothing else reads it.
2. **Run the test-data dry run** (I have no database credentials), read the list, then apply:
   ```sh
   export MAINTENANCE_MONGODB_URI='<atlas uri>' MAINTENANCE_DB_NAME='<database>'
   node scripts/backup-db.js                        # first: a backup you can restore
   node scripts/cleanup-test-data.js                # dry run: prints what would be deleted
   node scripts/cleanup-test-data.js --apply        # only after reading the list
   ```
   Matches are by whole word "test", so read the list; a test product that a real order refers to is skipped and named.
3. **Render:** create the service from `render.yaml`, set every required variable (README table), `NODE_ENV=production`, `TRUST_PROXY=1`, `STOREFRONT_ORIGINS=https://<domain>,https://www.<domain>`; leave all `WHATSAPP_*` unset. Deploy by hand (auto-deploy is off).
4. **Atlas:** same region as Render (Singapore) if you can; confirm continuous backup is on; allow Render's outbound IPs (or 0.0.0.0/0 with a strong user) in Network Access; drop the old refund index once (`docs/cleanup-plan.md`, "Manual steps").
5. **Razorpay:** activation and live keys; the live webhook and the four events; the ₹1 test and its refund (go-live.md section 1).
6. **Resend:** account, verified domain (SPF, DKIM, DMARC at your DNS host), API key, `NOTIFY_EMAIL_FROM` on that domain (section 2).
7. **Password-reset mail:** `AUTH_MAIL_MODE=smtp` with the SMTP values (Resend SMTP works) and `AUTH_MAIL_ENCRYPTION_KEY` (`openssl rand -hex 32`); without these, password reset is unavailable.
8. **Cloudflare R2 (optional, recommended):** bucket, token, public domain, the `R2_*` variables, then the migration (section 3). Tell the storefront which host to allow for images.
9. **DNS and domain:** apex and www to the storefront, an `api` host to Render; keep the storefront and API on the same registrable domain so the session cookie is sent.
10. **Measure the slow photos in production** with the `curl` and `Server-Timing` recipe (decision 52) before and after moving to R2, so the cause is known, not assumed.
11. **Optional:** `SENTRY_DSN`; an uptime monitor on `/api/health`.
12. **Business facts to confirm on the site (the API does not hold them):** support email manlymotorrad@gmail.com, phone +91 70477 24530, Basirhat, North 24 Parganas, West Bengal 743411, not GST registered (invoices follow the store settings; check them in the owner dashboard).

### Remaining risks

- The cause of the 2-8 s photo loads is **not** proven. In code a photo takes about a millisecond (decision 52); the suspects are infrastructure. Do step 10.
- R2 photos are public from upload, including drafts, to anyone with the URL (decision 59).
- Unpublishing does not evict a photo already cached by a browser or CDN (decisions 36 and 55).
- The backup scripts are plain exports: restoring a large database is slow, and the copy holds customer data; Atlas backup is the primary net.
- `LOG_LEVEL=debug` in production writes request lines; no personal data, but leave it on only while needed.
- The renamed log fields (`timestamp`, `duration`) break any external parser written for `time` and `durationMs`.

---

## History: WhatsApp channel (`feat/notifications-whatsapp`)

Work log for the WhatsApp channel (`feat/notifications-whatsapp`). Nothing is pushed.

## Summary

**Status: all items finished, none stuck.** `npm test` (358 tests), `npm run arch` and `npm run lint` pass.

### Done
- Config: `NOTIFY_WHATSAPP_MODE` (cloud|local|none, default local; production refuses local) and the WhatsApp variables, only in `src/config.js`; `.env.example` updated.
- Channels: Meta Cloud API via `fetch` (no dependency) and a local channel that writes `.txt` files to `tmp/outbox/`.
- Consent: `whatsappOptIn` on sign-up, profile, checkout and the enquiry form, bound to the profile phone; openapi updated.
- 13 utility templates, every outbox event mapped, `docs/whatsapp-templates.md` (generated from the code, drift-tested).
- Quote reminder: one per quote, 48 h before expiry, email and WhatsApp.
- Webhook `GET/POST /api/webhooks/whatsapp`: signature on the raw body, delivered/read/failed by message id, STOP opt-out, rate-limited and idempotent.
- Meta errors for template not approved, not on WhatsApp and outside the window skip the message without retrying. Logs never carry phones or text.
- README section; decisions 15-24 in `docs/decisions.md`.

### Decisions worth a look (details in `docs/decisions.md`)
- Consent covers only the customer's own profile phone; address phones are never messaged, and changing the phone ends consent.
- Customers who decline a quote get no WhatsApp.
- Reminders skip quotes sent less than 24 h earlier.
- Webhook limit is 1200 requests a minute.

### What you need to do
1. **Meta account:** create a Meta Business account and a WhatsApp Business Account (WABA); add and verify a phone number.
2. **Credentials:** make a permanent system-user token (`whatsapp_business_messaging` permission), then note the phone number ID, WABA ID and the app secret.
3. **Templates:** register the 13 templates from `docs/whatsapp-templates.md` (category Utility, language English, dynamic URL button `<storefront origin>/{{1}}`) and wait for approval.
4. **Env vars on the host:** `NOTIFY_WHATSAPP_MODE=cloud`, `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_WABA_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN` (any long random string), `OWNER_ALERT_WHATSAPP`. Production needs `cloud` or `none`; the API will not boot with `local`.
5. **Webhook:** in the Meta app set the callback to `https://<api host>/api/webhooks/whatsapp` with your verify token and subscribe to `messages`.
6. **Storefront:** add the WhatsApp opt-in checkbox (`whatsappOptIn`) to sign-up, profile, checkout and enquiry forms.
7. **Review and push:** `.claude/settings.json` has an uncommitted change that I left alone. Push the branch and open the PR yourself.

---

# Go-live backend (`feat/go-live-backend`)

Nothing is pushed. All six items are finished; `npm test` (369), `npm run arch` and `npm run lint` pass after the last commit. This branch was cut from `main` after the WhatsApp PR (#6) merged.

## Done
1. **Health:** tests, lint and arch were green on `main`.
2. **Security:** `npm audit` now reports 0 vulnerabilities. `npm audit fix` took care of most; the rest (critical MongoDB driver advisories) needed mongoose 9.13.3 and mongodb-memory-server 12. Two code changes were needed for mongoose 9 (password hook, `updatePipeline: true` on pipeline updates). Decision 25.
3. **Payment-check flag:** `reconciliationRequired` and `reconciliationRequiredAt` on owner order list and detail; `?reconciliationRequired=true|false` on owner orders (and on custom orders); `needsAttention.reconciliationRequired` (orders plus custom orders) on the dashboard; partial index for the filter; tests first; openapi rebuilt.
4. **Claude settings:** the five broad permissions moved to the gitignored `settings.local.json`. A security review also flagged `Bash(cat *)`, which moved there too, and `.env` deny rules were widened (decision 26).
5. **Deploy prep:** `.node-version` (22.23.5), `render.yaml`, production boot now fails fast without MongoDB, Razorpay and `TRUST_PROXY` settings, apex and www origins tested, README "Deploy" section (decisions 27-29).
6. **Workshop endpoints:** audited, all present and documented; added the custom-order filter (decision 30).

## Decisions to review
- Mongoose 9 is a major upgrade of the live database layer (decision 25).
- Production now also requires `TRUST_PROXY` and the Razorpay values at boot (decision 27).
- `render.yaml` uses plan `starter` and `autoDeploy: false`.

## What you must do by hand
1. **Staging smoke test of mongoose 9** against a staging database before going live: sign-up, checkout and payment, refund, after-sales restock, owner stock change. The in-memory test suite passes, but it is not Atlas.
2. **Render:** create the service from `render.yaml` (Blueprint), fill every env var in the dashboard (list and production values in README "Deploy"), set `STOREFRONT_ORIGINS=https://<domain>,https://www.<domain>`, `TRUST_PROXY=1`, `NODE_ENV=production`. Set `NOTIFY_EMAIL_MODE=resend` (or `none`) and `NOTIFY_WHATSAPP_MODE=none` until Meta approves the templates.
3. **Razorpay live webhook:** URL `https://<api host>/api/webhooks/razorpay`, events `payment.captured`, `order.paid`, `payment.authorized`, `payment.failed`, secret equal to `RAZORPAY_WEBHOOK_SECRET`; switch to live keys.
4. **Atlas:** drop the old refund index per database (`db.refunds.dropIndex('request_1')` after confirming `request_1_createdAt_1__id_1` exists), allow Render's outbound IPs in Atlas network access, create a least-privilege database user.
5. **Owner account:** sign up, then `npm run owner:provision` from your machine against production (docs/owner-provisioning.md).
6. **Domain/DNS** for the API host and the storefront; verify `/healthz`.
7. **Meta/WhatsApp steps** from the section above still apply.
8. **Review and push:** push `feat/go-live-backend` and open the PR yourself. I also did not read `.env.example` (blocked by the new deny rule), so please check it lists every variable in `src/config.js` (`render.yaml` is test-checked; `.env.example` is not).
9. **Frontend:** show the payment-check flag and the dashboard `needsAttention` count. There is no owner action to clear a flag by hand (decision 30); say if you want one.

---

# Returns and coupons (`feat/go-live-backend`)

Nothing is pushed. `npm test` (391), `npm run arch` and `npm run lint` pass.

- **Customer returns (removed again, see decision 48):** eligibility, create (photos, packaging acknowledgement, shop-paid shipping), list and detail; shown in the owner after-sales queue; decisions 31-33.
- **Owner coupons:** list (with `usedCount`), create, update, activate/deactivate (`active`), and new delete-if-never-used; decision 34.
- **Frontend:** superseded: do not build the return form; the shop takes no returns (decision 48).

---

# Pre-launch hygiene (`feat/go-live-backend`, PR #7)

- **npm audit:** 0 vulnerabilities (all severities). The old node-tar alert is gone; nothing to install.
- **Secrets scan:** gitleaks over 126 commits reports 6 generic-api-key hits, all false positives (test fixture passwords built from parts, a UUID `attemptKey` in the OpenAPI example, a model slug). No real secret found.
- **Ignore rules:** `.env*` is now ignored except `.env.example`; only `.env.example` is tracked. `public/temp/Screenshot (2).png` is tracked by mistake (see below).
- **`.env.example`:** could not be edited here (blocked by the deny rule). A complete template with all 38 config variables plus `OWNER_MONGODB_URI` and `OWNER_DB_NAME` is ready to copy over it.


---

# Launch polish (`feat/launch-polish`)

Nothing is pushed. `npm test` (428), `npm run arch` and `npm run lint` pass. Decisions 35-47 in `docs/decisions.md`.

## Done
1. **Fast product images.** Uploads (gallery and quick publish) are auto-rotated, resized to at most 1600 px, stored as WebP (quality 80) with a 600 px thumbnail and a content hash. Image URLs in API responses carry `?v=<hash>`; with a matching `v` the photo is `public, max-age=31536000, immutable`, otherwise `public, no-cache`; ETag and 304 work; `?w=600` serves the thumbnail (`thumbnailUrl` on public media). Scripts: `image-sizes.js` (read-only) and `reencode-images.js` (dry run by default). Not done: I could not profile the live endpoints because I have no access to Atlas; run `image-sizes.js` to see which photos are large.
2. **Staging cleanup.** `scripts/cleanup-test-data.js`, dry run by default.
3. **Owner reports.** Sales summary, top products, orders CSV (IST, INR).
4. **Site content.** Public `GET /api/site-content`, owner `PUT /api/owner/site-content`. Hero, announcement and about wording default to null because I cannot see the frontend's copy (decision 42).
5. **Go-live hardening.** `/api/health`, graceful shutdown, request and keep-alive timeouts, CORS allowlist, customer write rate limits, Razorpay live keys by key swap, `npm audit` clean, README and `render.yaml` updated.

## Behaviour changes to review
- Photos are re-encoded at upload and the 4 MiB limit is unchanged; originals are not kept (decision 35).
- Photo routes no longer send `no-store` (decision 36).
- `rzp_live_` keys now work in production (decision 43).
- Catalogue CORS no longer answers `*` in production (decision 44).

## Run by hand
Use your own connection string and database name. Run each dry run first and read it. Never run `cleanup-test-data.js` against the live database.

```sh
export MAINTENANCE_MONGODB_URI='<atlas connection string>' MAINTENANCE_DB_NAME='<database name>'

# 1. See which photos are large (read-only). This is the profile I could not run myself.
node scripts/image-sizes.js

# 2. Back up before changing photos
mongodump --uri="$MAINTENANCE_MONGODB_URI" --db="$MAINTENANCE_DB_NAME" --collection=productimages --out=./backup-photos
mongodump --uri="$MAINTENANCE_MONGODB_URI" --db="$MAINTENANCE_DB_NAME" --collection=products --out=./backup-photos

# 3. Re-encode stored photos: dry run, then apply (staging first)
node scripts/reencode-images.js
node scripts/reencode-images.js --apply

# 4. Staging only: remove test data. Dry run, read the list, then apply
node scripts/cleanup-test-data.js
node scripts/cleanup-test-data.js --apply
```

Razorpay go-live (README "Going live with Razorpay"): live keys into `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`, the live webhook secret into `RAZORPAY_WEBHOOK_SECRET`, `NODE_ENV=production`, redeploy, one small real payment and refund.

`.env.example` could not be edited here. Describe `CORS_ORIGIN` there as "comma-separated origins allowed to read the public catalogue; unset in production means STOREFRONT_ORIGINS". No other variable was added.

## For the frontend
- Product `media[].url` now ends in `?v=<hash>`: use it as given. New `media[].thumbnailUrl` (600 px) for grids. Photos are WebP. If the storefront proxies photo URLs it must forward the query string and `ETag`, `If-None-Match` and `Cache-Control`.
- `GET /api/site-content` (public) and `PUT /api/owner/site-content` (owner, replaces the whole document). Plain text only. Null hero, announcement and about text means keep the storefront's own copy.
- Owner reports: `GET /api/owner/reports/sales-summary`, `/top-products`, `/orders.csv`, with `from` and `to` as `YYYY-MM-DD` India dates.
- `GET /api/health` for uptime monitors.
- Contact email and social links exist in both `/api/store-settings` and `/api/site-content`; decide which the storefront reads (I suggest site-content, and leaving store-settings for the business name).
