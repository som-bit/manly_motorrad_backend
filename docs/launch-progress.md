# Launch progress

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
