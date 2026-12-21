# Architecture

How the API is layered, where each kind of logic lives, and how to extend it. The short rules are in `CLAUDE.md`; this file holds the detail.

## Request flow

```
browser / Razorpay
      |
      v
 app.js: trace (X-Request-Id) -> 30 s timeout -> security headers -> CORS
      |      webhooks mount first (raw body, no cookies); then cookies, /api gate, JSON parser
      v
 routes/        path + method + guards: authenticate, authorize, requireCustomer,
      |          browserMutation (CSRF), rateLimit, jsonBody, upload readers
      v
 controllers/   read req, validate with utils/request-validation, call ONE service,
      |          send ApiResponse (throw ApiError on failure)
      v
 services/<domain>/   business rules, queries, transactions, lifecycles (*.state.js)
      |        |
      |        +--> container.js --> providers/  Razorpay, Resend/SMTP, shipping,
      |                                           photo storage (mongo | r2), error tracking
      v
 models/        schema, indexes, enums
      |
      v
 MongoDB (Atlas)        errors: global handler in app.js -> one envelope { success:false, message, errors }
```

Cross-cutting: `config.js` (the only reader of `process.env`), `utils/logger.js` (JSON lines in production, `LOG_LEVEL`), `middlewares/request-tracing.js` (`requestId`, route template, duration).

## Folder map

```
src/app.js  index.js  config.js  container.js   express app, boot, settings, provider choice
src/routes/        wiring only
src/controllers/   HTTP only
src/services/      one folder per domain (+ lifecycle.js, the state-machine template)
src/models/        Mongoose schemas
src/middlewares/   auth, CSRF, api gate, request tracing, timeout
src/utils/         pure helpers (errors, responses, validation, projections, logger)
scripts/           owner provisioning, catalogue import, maintenance, backup/restore, openapi build
tests/             node:test + mongodb-memory-server; helpers/ holds the Razorpay and R2 fakes
docs/              this file, decisions.md, go-live.md, launch-progress.md, openapi.json, API references
```

## Layers

```
routes  ->  controllers  ->  services  ->  models
```

Enforced by `npm run arch` (`.dependency-cruiser.cjs`, every rule an error):

| Rule | Forbids |
|---|---|
| `routes-only-wire` | a route importing a model or service |
| `providers-only-via-container` | anything but `src/container.js` importing a `services/*/providers/` file |
| `providers-no-http` | a provider importing a controller, route, middleware or express |
| `utils-stay-pure` | a util importing a service, controller, route or middleware |
| `middlewares-no-handlers` | a middleware importing a controller or route |
| `controllers-no-data-access` | a controller importing a model or `mongoose` |
| `services-no-http` | a service importing express, a controller or a route |
| `models-no-services` | a model importing a service, controller or route |
| `no-circular` | any import cycle |

`tests/architecture.test.js` adds two checks: only `src/config.js` reads `process.env`, and no file outside `*.state.js` `$set`s a lifecycle field. The second scan is line based, so a multi-line `$set` slips past it; keep status writes in the lifecycle and it never matters.

Middlewares (`src/middlewares/`) sit outside the layer rules: the authentication middleware reads sessions and users directly.

## Domains

One folder per domain under `src/services/`. A controller calls into its own domain; services call across domains where the business needs it (checkout uses cart, coupons, inventory and payments).

| Domain | Owns |
|---|---|
| `accounts/` | registration, login, sessions, profile, password reset and change, addresses, wishlist, the account cart |
| `after-sales/` | returns, exchanges, warranty and cancellation requests; product reviews and moderation |
| `cart/` | shared cart line rules (`cart-lines.js`), the guest cart and its merge at sign-in |
| `catalog/` | public catalogue, products, categories, collections, media, quick publish |
| `checkout/` | quotes, reservation and stock, the checkout order lifecycle, expiry sweep, payment start |
| `custom-orders/` | enquiries, quotes, custom orders and their production and payment stages |
| `invoices/` | invoice issue and numbering, GST, PDFs and packing slips |
| `notifications/` | password-recovery mail (settings check, delivery worker, mail providers) and the email outbox: `queueNotifications` in each state change's transaction, templates, delivery worker, `resend` and `local` channels |
| `orders/` | owner and customer order reads, fulfillment |
| `observability/` | error reporting (`reportError`), the optional Sentry-compatible provider |
| `owner/` | dashboard, store settings, coupons, inventory, audit log |
| `payments/` | Razorpay checkout and custom-order payments, the webhook, refunds |
| `shipping/` | serviceability and the flat shipping rate |
| `storage/` | product photo storage: `saveImage`, `readImage`, `removeImage`, the in-memory photo cache, the `mongo` and `r2` providers (SigV4 over fetch) |

## Lifecycles

Every status change goes through a table built with `defineLifecycle` (`src/services/lifecycle.js`; its header documents every option). Each table has a `tests/*-state.test.js` that pins it.

| Lifecycle | File |
|---|---|
| checkout order (payment status) | `checkout/order.state.js` |
| fulfillment | `orders/fulfillment.state.js` |
| custom order, advance and balance stages | `custom-orders/custom-order.state.js` |
| enquiry and quote | `custom-orders/enquiry.state.js` |
| after-sales request | `after-sales/after-sales.state.js` |
| refund | `after-sales/refund.state.js` |
| review moderation | `after-sales/review.state.js` |

To change what a status may do, edit the table and its state test. A transition is a compare-and-set: `transition` returns `null` when a guard refuses or a concurrent write won, and the caller turns that into its 409. Custom orders, after-sales requests and refunds carry a `revision`; documents stored before it existed have none and match as `null`, so no backfill is needed.

## Providers

External systems sit behind a provider in `src/services/<domain>/providers/`, chosen in `src/container.js`:

| Provider | Interface | Used through |
|---|---|---|
| `payments/providers/razorpay.provider.js` | `connect()` returns a gateway: `keyId`, `listOrders`, `createOrder`, `fetchOrder`, `fetchOrderPayments`, `fetchPayment`, `verifySignature` | `paymentGateway()` |
| `shipping/providers/static-pincode.provider.js` | `rules()`, `shipsTo(rules, pincode)`, `serviceability(pincode)` | `shipping.service.js` |
| `notifications/providers/{smtp,local}.provider.js` | `sendPasswordReset(message)`; the SMTP queue adds `processNext()` | `createMailer()` in `app.js` |
| `notifications/providers/{resend,local-outbox}.provider.js` | `send({ to, template, data })` returning `{ providerMessageId }` | `notificationChannels()` |
| `storage/providers/{mongo,r2}.provider.js` | `store`, `fetch`, `discard`, `publicUrl`; chosen per photo by its recorded provider, new uploads by `STORAGE_PROVIDER` | `storageProvider(name)`, `activeStorage()` |
| `observability/providers/sentry.provider.js` | `capture(error, context)`; allowlisted events, off without `SENTRY_DSN` | `errorReporter()` |

A new provider is a new file implementing the same interface plus one line in `src/container.js`. Tests inject a fake Razorpay client with `setRazorpayClientForTests` (`tests/helpers/razorpay-fake.js`), a fake R2 with `setStorageProvidersForTests` (`tests/helpers/fake-r2.js`) and a fake error reporter with `setErrorReporterForTests`; production refuses all three.

## Adding an endpoint

Model, then service in its domain folder, then controller, route, `docs/openapi.json` and tests, as `CLAUDE.md` lists. A controller that needs an enum to validate input imports it from the domain service, which re-exports it from the model.

## Known limits

- `utils/auth-session.js` holds the session cookie helpers; session writes are in `accounts/session.service.js`.
- Two owner lists read more rows than they return: invoices filtered by date range and custom orders filtered by `balanceDue` (accepted; see "Known limits" in `docs/cleanup-plan.md`).
