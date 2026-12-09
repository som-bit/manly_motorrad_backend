# Manly Motorrad API

Express and Mongoose API for Manly Motorrad's carbon-fibre motorcycle parts. The Next.js storefront lives in a separate repository (`manly-motorrad`).

## Setup

1. Node.js 22.23.4 or later (`node -v`).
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

1. Create a Resend account, add and verify your sending domain (DNS records), and create an API key.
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

Production deploys must now set `NOTIFY_EMAIL_MODE` to `resend` or `none`; the default `local` stops the API from booting.

## Notifications (WhatsApp)

The same outbox also sends WhatsApp messages through the Meta WhatsApp Cloud API (plain `fetch`, no SDK). Every event maps to one of 13 utility templates, listed with body text, variables, samples and button in [docs/whatsapp-templates.md](docs/whatsapp-templates.md). Customers are messaged only after opting in (`whatsappOptIn` on sign-up, profile, checkout or the enquiry form), at the +91 number on their profile. Owner alerts go to `OWNER_ALERT_WHATSAPP`. Quotes expiring within 48 hours get one reminder by email and WhatsApp.

| `NOTIFY_WHATSAPP_MODE` | Behaviour |
| --- | --- |
| `local` (default) | Writes each message as a `.txt` file in `tmp/outbox/`. The API refuses to start with `local` in production. |
| `cloud` | Sends through Meta. Needs `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET` and `WHATSAPP_WEBHOOK_VERIFY_TOKEN` (`WHATSAPP_WABA_ID` is for your records). |
| `none` | Sends nothing. |

`GET/POST /api/webhooks/whatsapp` takes Meta's callbacks: the handshake, signed delivery statuses (delivered, read, failed) and STOP replies, which opt the customer out. Messages Meta can never deliver (template not approved, number not on WhatsApp, outside the 24 h window) are marked `skipped`, not retried. Production deploys must set `NOTIFY_WHATSAPP_MODE` to `cloud` or `none`.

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

## Docs

- API contract: [docs/openapi.json](docs/openapi.json)
- [Development guide](docs/development-guide.md) and [decisions](docs/decisions.md)
- API references: [auth](docs/auth-api.md), [catalogue](docs/catalog-api.md), [catalogue publishing](docs/catalog-publish-api.md), [customer features](docs/customer-features-api.md), [owner dashboard](docs/owner-dashboard.md), [store settings](docs/store-settings-api.md)
- [Request tracing](docs/request-tracing.md)
- Agent and contributor rules: [AGENTS.md](AGENTS.md), [CLAUDE.md](CLAUDE.md)
