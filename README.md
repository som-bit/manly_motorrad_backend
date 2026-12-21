# Manly Motorrad API

Express and Mongoose API for Manly Motorrad's carbon-fibre motorcycle parts. The Next.js storefront lives in a separate repository (`manly-motorrad`).

## Setup

1. Node.js 22.23.4 or later (22.23.5 in production) (`node -v`).
2. `npm ci`
3. Create `.env` from `.env.example` and fill in your own values. Never commit `.env*` files.

For a local API on MongoDB Atlas, follow [docs/atlas-local-setup.md](docs/atlas-local-setup.md). For a disposable database with seeded accounts, use `npm run account:demo` (see [docs/development-guide.md](docs/development-guide.md)).

## Run

```sh
npm run dev     # watch mode
npm start       # plain start
```

The API listens on `PORT` (default 8000). With `ENABLE_SWAGGER=1` outside production, Swagger UI is at `/api/docs`.

## Test

```sh
npm test                                   # all tests
node --test tests/checkout-orders.test.js  # one file
```

Tests run against a disposable in-memory MongoDB (`mongodb-memory-server`); the first run downloads a MongoDB binary.

## Notifications (email)

State changes (order paid, shipped, delivered; enquiries and quotes; custom-order payments and production; after-sales; refunds; payments needing a check) write a row to the `Notification` outbox in the same transaction. A worker started from `src/index.js` sends due rows, retries failures with backoff (30 s doubling to 15 min, 6 attempts) and marks the rest `failed`. Owner alerts go to `OWNER_ALERT_EMAIL`. Logs carry only the event and state, never addresses or bodies.

`NOTIFY_EMAIL_MODE` picks the channel:

| Mode | Behaviour |
| --- | --- |
| `local` (default) | Writes each email as an `.html` file in `tmp/outbox/` (gitignored). The API refuses to start with `local` in production. |
| `resend` | Sends through Resend. Needs `RESEND_API_KEY` and `NOTIFY_EMAIL_FROM`. |
| `none` | Keeps the outbox rows but sends nothing (they end `skipped`). |

### Setting up Resend later

1. Create a Resend account, add and verify your sending domain (the SPF, DKIM and DMARC records are in [docs/go-live.md](docs/go-live.md)), and create an API key.
2. Set `NOTIFY_EMAIL_MODE=resend`, `RESEND_API_KEY=re_...`, `NOTIFY_EMAIL_FROM="Manly Motorrad <orders@your-domain>"` and `OWNER_ALERT_EMAIL`.
3. Restart. Queued rows send on the next worker tick; no code change is needed.

Password-reset mail uses SMTP (`AUTH_MAIL_MODE=smtp`) and can use the same Resend account, per [Resend's SMTP docs](https://resend.com/docs/send-with-smtp):

```
SMTP_HOST=smtp.resend.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=resend
SMTP_PASSWORD=<the same RESEND_API_KEY>
SMTP_FROM="Manly Motorrad <accounts@your-domain>"
```

Production deploys must set `NOTIFY_EMAIL_MODE` to `resend` or `none`; the default `local` stops the API from booting, and so does a `NOTIFY_EMAIL_FROM` on `resend.dev` (Resend's test sender delivers only to the account owner).

## Notifications (WhatsApp)

**Not part of the launch.** The code stays, but it is off unless configured: in production an unset `NOTIFY_WHATSAPP_MODE` means `none`, no WhatsApp variable is required to boot, and customers are never messaged. Leave every `WHATSAPP_*` variable unset until Meta approves the templates.

The same outbox also sends WhatsApp messages through the Meta WhatsApp Cloud API (plain `fetch`, no SDK). Every event maps to one of 13 utility templates, listed with body text, variables, samples and button in [docs/whatsapp-templates.md](docs/whatsapp-templates.md). Customers are messaged only after opting in (`whatsappOptIn` on sign-up, profile, checkout or the enquiry form), at the +91 number on their profile. Owner alerts go to `OWNER_ALERT_WHATSAPP`. Quotes expiring within 48 hours get one reminder by email and WhatsApp.

| `NOTIFY_WHATSAPP_MODE` | Behaviour |
| --- | --- |
| `local` (default outside production) | Writes each message as a `.txt` file in `tmp/outbox/`. The API refuses to start with `local` set explicitly in production. |
| `cloud` | Sends through Meta. Needs `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET` and `WHATSAPP_WEBHOOK_VERIFY_TOKEN` (`WHATSAPP_WABA_ID` is for your records). |
| `none` (default in production) | Sends nothing. |

`GET/POST /api/webhooks/whatsapp` takes Meta's callbacks: the handshake, signed delivery statuses (delivered, read, failed) and STOP replies, which opt the customer out. Messages Meta can never deliver (template not approved, number not on WhatsApp, outside the 24 h window) are marked `skipped`, not retried. In production the mode is `none` unless you set `cloud`.

## Deploy (Render)

`render.yaml` is a Render Blueprint: a web service in Singapore, built with `npm ci --omit=dev`, started with `npm start`, health-checked on `/healthz`. Node is pinned in `.node-version` (22.23.5). Every variable is `sync: false`, so Render asks for the values in its dashboard; none are stored in the repo. Auto-deploy is off: deploy by hand after checking staging.

The API refuses to boot in production unless these are set (the error names only the missing keys): `MONGODB_URL`, `MONGODB_DB_NAME`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `TRUST_PROXY`, plus `STOREFRONT_ORIGINS` as exact HTTPS origins and `NOTIFY_EMAIL_MODE` set to something other than `local`. The boot error names the settings missing from the first failing group (origins, email, storage, then the core keys), so a first deploy may need a couple of tries. When `STORAGE_PROVIDER=r2` the five `R2_*` settings are required too; an invalid `LOG_LEVEL` also stops the boot. WhatsApp is not required.

| Variable | Production value |
| --- | --- |
| `NODE_ENV` | `production` |
| `PORT` | Render sets it; leave unset or use `10000` |
| `TRUST_PROXY` | `1` (Render sits behind one proxy; rate limits need the real client IP) |
| `STOREFRONT_ORIGINS` | `https://<domain>,https://www.<domain>`, exact origins, no trailing slash. Used for CORS and the CSRF origin check. |
| `CORS_ORIGIN` | Optional. Comma-separated origins allowed to read the public catalogue from a browser. Unset in production means the `STOREFRONT_ORIGINS` list; the API never answers `*` in production. |
| `MONGODB_URL`, `MONGODB_DB_NAME` | Atlas connection string and the production database name |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Live keys (`rzp_live_...`) |
| `RAZORPAY_WEBHOOK_SECRET` | The secret you set on the live webhook (below) |
| `CHECKOUT_SERVICEABLE_PINCODES`, `CHECKOUT_FLAT_SHIPPING_PAISE`, `CHECKOUT_PRICE_MODE`, `CHECKOUT_RESERVATION_MINUTES` | Checkout settings; see [docs/customer-features-api.md](docs/customer-features-api.md) |
| `AUTH_MAIL_MODE`, `PASSWORD_RESET_URL`, `AUTH_MAIL_ENCRYPTION_KEY`, `SMTP_*` | Password-reset mail (see the SMTP example above); `PASSWORD_RESET_URL` is the storefront reset page |
| `NOTIFY_EMAIL_MODE`, `RESEND_API_KEY`, `NOTIFY_EMAIL_FROM`, `OWNER_ALERT_EMAIL` | Order and enquiry email; `resend` in production |
| `NOTIFY_WHATSAPP_MODE`, `WHATSAPP_*`, `OWNER_ALERT_WHATSAPP` | Out of scope for launch: leave unset (off in production) |
| `STORAGE_PROVIDER`, `IMAGE_CACHE_MB`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_PUBLIC_BASE_URL` | Product photo storage (see Product photos below). Default is MongoDB; `r2` needs all five `R2_*` |
| `LOG_LEVEL` | `debug`, `info`, `warn` or `error`; default `info` in production (see Logging) |
| `SENTRY_DSN` | Optional error tracking (see Error tracking) |
| `ENABLE_SWAGGER`, `MANLY_LOG_FORMAT`, `MANLY_DEBUG` | `ENABLE_SWAGGER` and `MANLY_LOG_FORMAT` are ignored in production (no Swagger; logs are always JSON). `MANLY_DEBUG=1` is the older alias of `LOG_LEVEL=debug`; leave unset |

### Going live with Razorpay (a key swap, no code change)

Test and live differ only in the values you set on the host:

1. In Razorpay, switch the dashboard to **Live mode**, complete activation, and generate live API keys.
2. Set `RAZORPAY_KEY_ID` (`rzp_live_...`) and `RAZORPAY_KEY_SECRET` from those keys.
3. Create the live webhook (below) and set `RAZORPAY_WEBHOOK_SECRET` to its secret. Test and live webhooks have different secrets.
4. Redeploy, then place a small real payment and refund it.

The API accepts `rzp_live_` keys **only when `NODE_ENV=production`**; `rzp_test_` keys work everywhere. A live key on a developer machine or in a test run answers `503` on payment routes, so real money cannot move by accident. Staging that runs with `NODE_ENV=production` should keep `rzp_test_` keys. Rolling back is the same swap in reverse. Orders and refunds already created in test mode do not exist in live mode, so do not point a database that holds test payments at live keys: clean staging first (`scripts/cleanup-test-data.js`) or use a fresh database.

### Logging

Every log line is one record: in production single-line JSON with `timestamp`, `level`, `event`, `requestId` and, for request lines, `method`, `route` (the template, never the URL), `status` and `duration` (milliseconds); locally a readable line. `LOG_LEVEL` picks the lowest level written (`debug`, `info`, `warn`, `error`). It defaults to `info` in production and `debug` on a developer machine (`warn` under `NODE_ENV=test`). Logs never carry personal data (emails, phones, addresses, PIN codes, payment ids, cart contents, tokens, bodies); `tests/log-hygiene.test.js` fails if one appears.

**To turn debug on temporarily in production:** in the Render dashboard set `LOG_LEVEL=debug` for the service and save (Render restarts it), reproduce the problem, read the logs, then remove the variable (or set it back to `info`) and save again. Every request writes one `http.completed` line at `info` (5xx at `error`); debug adds database and domain detail. `MANLY_DEBUG=1` does the same as `LOG_LEVEL=debug`.

### Error tracking (optional)

Set `SENTRY_DSN` (the https DSN from Sentry, or any Sentry-compatible server) and 5xx responses and crashes are reported with the `requestId`, method, route template and status. Nothing personal is sent: events are built from an allowlist (error type and stack frames only, never the message, URL values, headers, cookies, bodies or IP). It uses the plain Sentry HTTP API, so it adds no dependency. Unset, nothing is sent.

### Product photos

Photos are re-encoded at upload (WebP, at most 1600 px, plus a 600 px thumbnail) and served with an `ETag`, `304` and a year-long `immutable` cache on `?v=<hash>` URLs. Reads select only the bytes needed and a small in-memory cache (`IMAGE_CACHE_MB`, default 64) holds hot photos. Every photo response carries `Server-Timing: db;dur=<ms>, cache;desc="hit|miss"`; to measure a slow photo in production run `curl -s -o /dev/null -D - -w 'total %{time_total}s\n' '<photo url>'` and compare the `db` time with the total.

`STORAGE_PROVIDER` chooses where **new** uploads go: `mongo` (default, photos inside the database) or `r2` (Cloudflare R2, S3-compatible, served from `R2_PUBLIC_BASE_URL`). Each photo remembers where it lives, so switching never breaks an existing photo. For an R2 photo the media `url` and `thumbnailUrl` are CDN URLs (immutable; the storefront must allow that host for images), and the API photo route answers `302` to the CDN. Move existing photos with `scripts/migrate-images-to-r2.js` (below); setup steps are in [docs/go-live.md](docs/go-live.md).

### Health checks

| Path | What it answers | Use |
| --- | --- | --- |
| `/healthz` | `200 {"status":"ok"}` while the process runs. No database. | Render health check (`render.yaml`) |
| `/readyz` | `200` or `503` after a MongoDB ping. | Readiness probe |
| `/api/health` | `{"status","database","uptimeSeconds"}`, `200` with the database up, `503` with it down. Cached 5 s, no error text. | Uptime monitor, dashboards |

### Shutdown, timeouts and limits

- **Graceful shutdown:** on `SIGTERM` or `SIGINT` the API stops accepting connections, lets in-flight requests finish, stops the background workers, closes MongoDB and exits 0. It gives up after 25 s and exits 1, inside Render's default 30 s shutdown window. Do not lengthen the work a request can do past that.
- **Timeouts:** a request that has not begun answering within 30 s gets a JSON `503` instead of a proxy `502`. Node's keep-alive is 65 s. Node's own default is 5 s, shorter than the idle time most proxies keep a connection, which causes sporadic `502`s on reused connections; the longer value avoids that. Check your host's documented proxy keep-alive and keep this above it. A request body must arrive within 120 s.
- **Rate limits** (per client IP, stored in MongoDB so they hold across restarts and instances): login 10 per 15 min, register 5 per hour, forgot and reset password, checkout quote 120 per minute, checkout payment 20 per minute, order payment steps 30 per minute, after-sales and enquiries 10 per hour, review writes 30 per hour, owner uploads 60 per minute, owner CSV export 30 per minute, and every other customer write (addresses, wishlist, cart, profile, withdrawals, quote decisions) 120 per minute. This needs `TRUST_PROXY=1` so the real client IP is seen.

### Razorpay live webhook

In the Razorpay dashboard (live mode) add a webhook:

- **URL:** `https://<api host>/api/webhooks/razorpay`
- **Secret:** the value of `RAZORPAY_WEBHOOK_SECRET`
- **Events:** `payment.captured`, `order.paid`, `payment.authorized`, `payment.failed`

Other events are acknowledged and ignored. Replays are safe.

### First deploy checklist

1. **Drop the old refund index** once, per database (staging first): in `mongosh`, confirm `db.refunds.getIndexes().map(i => i.name)` includes `request_1_createdAt_1__id_1` (the app builds it on boot), then run `db.refunds.dropIndex('request_1')`. Details in [docs/cleanup-plan.md](docs/cleanup-plan.md).
2. **Create the owner:** sign up the owner's account on the storefront, then from your own machine run `OWNER_MONGODB_URI=... OWNER_DB_NAME=... npm run owner:provision -- '<user-id>'` (see [docs/owner-provisioning.md](docs/owner-provisioning.md)). It never reads the app's `.env`.
3. **Import the catalogue** if needed: `npm run catalog:import` (see [docs/development-guide.md](docs/development-guide.md)).
4. **Re-encode existing product photos** once per database (dry run first, then `--apply`; take a `mongodump` of `productimages` and `products` before applying). See Maintenance scripts below.
5. Check `https://<api host>/healthz` returns `{"status":"ok"}` and `/api/health` returns `"database":"up"`, then place a small live payment and refund it.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` / `npm start` | Start the API (watch mode / plain). |
| `npm test` | Run every `tests/*.test.js`. |
| `npm run openapi:build` | Merge `scripts/openapi/fragments` into `docs/openapi.json`. |
| `npm run account:demo` | Disposable API with seeded accounts and catalogue. |
| `npm run catalog:demo` | Disposable catalogue demo. |
| `npm run catalog:import` | Import catalogue entries into the configured database. |
| `npm run owner:provision` | Grant owner access to one account ([docs/owner-provisioning.md](docs/owner-provisioning.md)). |
| `npm run owner:provision:staging` | Same, for the `staging-owner` account on Atlas staging, using `.env.atlas.local` ([docs/owner-workshop.md](docs/owner-workshop.md)). |

## Maintenance scripts

Run by hand from your machine, never by the app. Each takes an explicit database (`MAINTENANCE_MONGODB_URI`, `MAINTENANCE_DB_NAME`), never falls back to the app's database, loads no dotenv file, and is a dry run unless given `--apply`.

| Script | What it does |
| --- | --- |
| `node scripts/image-sizes.js` | Read-only: prints every stored product photo with its size, largest first. |
| `node scripts/reencode-images.js [--apply]` | Re-encodes stored photos as WebP (at most 1600 px), adds 600 px thumbnails and the `?v=` hash. Idempotent; keeps photo ids. |
| `node scripts/migrate-images-to-r2.js [--apply [--delete-source]]` | Copies gallery photos to R2, verifies each by SHA-256, then points the product at the CDN. Dry run by default; never deletes MongoDB copies unless `--delete-source`. Needs the `R2_*` variables for `--apply`. |
| `node scripts/backup-db.js [--out backups]` | Read-only export of every collection to `backups/<db>-<date>/` with a checksummed manifest (the folder holds customer data; it is gitignored). |
| `node scripts/restore-db.js --from <folder> [--apply [--replace]]` | Verifies a backup against its manifest (dry run), then restores into empty collections. Refuses a non-empty target unless `--replace`. |
| `node scripts/cleanup-test-data.js [--apply]` | Staging only: removes test reviews, enquiries, returns, orders, refunds and invoices, and the test products `2test`, `test`, `test25` and `test-product-delete-me` with their photos (see the script header for the rules). |

## Architecture

Requests flow one way: `routes` (path, auth, CSRF, rate limit) → `controllers` (parse and validate the request, call one service, send the response) → `services/<domain>` (all business rules, queries and transactions) → `models` and `*.state.js` (schema, indexes, allowed status transitions). Outside systems (Razorpay, Resend/SMTP, shipping, photo storage, error tracking) sit behind `services/<domain>/providers/` and are chosen in `src/container.js`. Only `src/config.js` reads `process.env`. `npm run arch` enforces these rules. The folder map, request flow diagram and rules are in [docs/architecture.md](docs/architecture.md).

## Docs

- [Go-live guide](docs/go-live.md): payment, email, photo and backup steps, and the final checklist in [docs/launch-progress.md](docs/launch-progress.md)
- [Architecture](docs/architecture.md)

- API contract: [docs/openapi.json](docs/openapi.json)
- [Development guide](docs/development-guide.md) and [decisions](docs/decisions.md)
- API references: [auth](docs/auth-api.md), [catalogue](docs/catalog-api.md), [catalogue publishing](docs/catalog-publish-api.md), [customer features](docs/customer-features-api.md), [owner dashboard](docs/owner-dashboard.md), [store settings](docs/store-settings-api.md)
- [Request tracing](docs/request-tracing.md)
- Agent and contributor rules: [AGENTS.md](AGENTS.md), [CLAUDE.md](CLAUDE.md)
