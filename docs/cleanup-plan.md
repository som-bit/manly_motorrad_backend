# Backend cleanup and architecture plan

Status: **approved 2026-12-08, in progress.** Nothing is pushed at any point.
Branch: `chore/cleanup` (no new branch). Base before execution: `3ecd166`.

## Decisions (approved)

1. Plan approved.
2. Stay on `chore/cleanup`.
3. Add `zod` (dependency) and `dependency-cruiser` (devDependency).
4. Keep `scripts/provision-staging-owner.js`; add an npm script and document it in README. Script name: `owner:provision:staging` (confirmed).
5. Delete the 8 stale docs; list them in the commit message.
6. `Idempotency-Key` on payment endpoints and the Razorpay webhook. (Note: Razorpay sends `x-razorpay-event-id`, not `Idempotency-Key`; the webhook already dedupes on it via `payment-event`.)
7. (After step 4) `README.md` replaces the one-line `Readme.md`: setup, run, test, scripts, doc links.
8. `listAuditEntries` stays deleted; an audit endpoint is added later if needed.
9. The old refund `request_1` index is dropped by hand (see Manual steps for owner).
10. Invoice `from`/`to` list efficiency is left as is (see Known limits).
11. `.prettierrc` and `prettier`: removed (prettier, `.prettierrc`, `.prettierignore`); no formatter.

## Progress log (resume from the first unchecked item)

- [x] 0.1 Silent settlement failure + orders swept forever (commit: see git log "fix(checkout): report expiry settlement failures")
- [x] 0.2 503 rule + hostname redaction
- [x] 0.3 Recovery logging + repeat warning
- [x] 0.4 Race-ordering and linked-filter tests
- [x] 0.5 deleteReview atomic
- [x] Phase 3 step 2: security High/Med (engines + unhandled rejection, payment rate limits, simple query parser + no urlencoded, CSP + HSTS). helmet not added, by decision.
- [x] Phase 3 step 3: index pass. `explain()` on seeded skewed data, not empty collections: no list COLLSCANs, but owner orders by status or fulfillment and refunds by request read far more than they returned. Added two order indexes; replaced the refund `request` index (its `$type` partial filter made it unusable). `tests/query-indexes.test.js` pins the plans. Not changed: invoice `from`/`to` walks newer invoices (sort is `createdAt`, filter is `issuedAt`; fixing it changes the cursor contract); custom-order `balanceDue` reads about 15x rows (small collection). The old `request_1` index stays in Atlas until dropped by hand.
- [x] Phase 3 step 4: dead code (knip clean except `prettier`). Empty video model, `mongoose-aggregate-paginate-v2`, 31 exports (3 deleted: `listAuditEntries`, `terminalOrder`, `paise`), 8 stale docs, `openapi:build` and `owner:provision:staging` scripts, `knip.json`, `main` field. `mongodb` devDependency not needed: the test already uses `mongoose.mongo`. **Open:** `.prettierrc`: no config fits (99 of 109 `src` files differ even with single quotes, 4 spaces, width 130), so fixing it does not make `--check` useful; remove prettier and the config instead? README: `Readme.md` existed as one junk line; replaced by `README.md` (decision 7).
- [x] Phase 3 step 5: dep-cruiser + config. `npm run arch` (all rules `warn`; 29 warnings, all controllers importing models or mongoose). `src/config.js` is the only `process.env` reader in `src/`. Deviation from the plan: `config()` is not parsed once at import, because 17 test files change env between cases; it re-parses only when a raw value changes, and `startupConfig()` validates at boot. `dotenv.config({ path: './env' })` in `src/index.js` is kept (removing it could break a deployment that uses a file named `env`).
- [x] Phase 3 step 6: state machines. All 7 lifecycles in `src/services/**/*.state.js` on `src/services/lifecycle.js`: checkout order, fulfillment, custom order + payment stages, enquiry + quote, after-sales, refund, review moderation. Each has a `tests/*-state.test.js` pinning its table. `revision` added (default 0, legacy documents match null, no backfill) to custom orders, after-sales requests and refunds, each with a test first (`tests/revisions.test.js`). Template grew only as callers needed: current/stored, alsoStoredAs (legacy null), match(doc, to, ctx), ctx.anyFrom and ctx.from (reproduce existing `$in` filters), writeOptions (static or per write), select/read, transitionMany (lazy quote expiry). Audit: callers keep their existing audit actions; the lifecycle audits only when given an actor. No filter, option, populate, status code or response changed.
- [x] Phase 3 step 7: layer moves, one commit per domain in the planned order (owner, catalog, cart, shipping, orders, invoices, accounts, after-sales, custom-orders, checkout, payments). Every controller query, Razorpay call and business rule moved into `src/services/<domain>/`; controllers keep validation in its original order, so every status code and message is unchanged. Enums controllers validate against are re-exported through their services. Deviations: reviews moved with after-sales (plan's domain map), refunds with payments; `owner-product.service.js` was moved but not split; `invoice.service.js` split into issue/list and PDF only. New service tests: `tests/shipping.test.js`; the rest is covered by the existing endpoint suites. The serviceability endpoint no longer writes the `checkout.quote_config_checked` debug record.
- [x] Phase 3 step 8: providers. `razorpay.provider.js` (gateway of named calls; services never see the client or key secret), `notifications/providers/{smtp,local}.provider.js`, `shipping/providers/static-pincode.provider.js`, `src/container.js` (`getProviders`, `paymentGateway`, `createMailer`). Deviations: no `capture`, `refund` or `verifyWebhook` on the payment provider (nothing calls them); tests keep injecting the fake client with `setRazorpayClientForTests` rather than swapping the provider. `tests/container.test.js`.
- [x] Phase 3 step 9: lint. Every dep-cruiser rule, including `no-circular`, is `error` for all paths. `tests/architecture.test.js`: `process.env` only in `src/config.js`; no lifecycle `$set` outside `*.state.js` (line-based scan). eslint-plugin-promise added later with eslint (`npm run lint`, promise rules only, `next` exempt from no-callback-in-promise).
- [x] Phase 3 step 10: docs. `CLAUDE.md` (layer rules in practice, `npm run arch`, folder map) and `docs/architecture.md` (rules, domains, lifecycles, providers, known limits). Review follow-up: account and checkout services take `userId` instead of `req`.
- [x] Phase 3 step 11: final review (code reviewer and silent-failure hunter on the step 7-10 range). Fixed: enquiry create's photo-cleanup `try` had widened in the move; services took `req`. Not changed: `paymentOperation` and the webhook log provider failures without an error kind, and the webhook logs them at `debug` (pre-existing); the serviceability debug record (step 7).

## Manual steps for owner

Nothing here runs from the agent. Run each step yourself, against the database named.

1. **Drop the unused refund index** (after `44d6f32` is deployed). The app builds the replacement `request_1_createdAt_1__id_1` on boot (`autoIndex`); the old partial `request_1` index is never used by the planner but still costs every refund write. First confirm the replacement exists, then drop the old one. With `mongosh` connected to the target cluster (`mongosh "$MONGODB_URL"`, using the database user that owns the app's data):

   ```js
   use manly_motorrad_staging            // or the production database name
   db.refunds.getIndexes().map(i => i.name)   // must include request_1_createdAt_1__id_1
   db.refunds.dropIndex('request_1')
   ```

   Repeat per database (staging, then production). Rollback is not needed: no query uses `request_1`.

## Known limits (accepted)

- **Invoice date-range list:** `GET` owner invoices with `from`/`to` filters on `issuedAt` but pages newest-first on `createdAt`, so a range far in the past walks every newer invoice. A fix needs an `issuedAt` sort and cursor, which changes the paging contract. Left as is (decision 10).
- **Custom-order `balanceDue` list:** reads about 15 rows per row returned at 5,000 custom orders (`$nin` on balance state). The collection is small. Left as is.

## Ground rules for execution

- **Branch:** `chore/cleanup`.
- **Commits:** small and conventional, one concern each. After every commit: `npm test` (and `npm run arch` once it exists). A commit that turns either red is fixed or reverted before the next one.
- **API contract:** no response shape, status code or header changes without a test that pins the new behaviour first. Pure moves keep exported names stable or update every import in the same commit.
- **Style:** match the existing files (single quotes, 4 spaces). Never run `prettier --write` on whole files.

## Phase 0: open review findings (test first)

Each item is one commit: failing test first, then the fix.

| # | Item | Files | Test |
|---|------|-------|------|
| 0.1 | **Critical.** Per-order settlement failures in the expiry sweep are logged only at `debug`, which is off in production. A captured payment can stay in `payment_processing` with no log. Fix: `warn` with reason and kind (no IDs); set `reconciliationRequiredAt` when a captured payment fails validation; count failures for the health reporter. Same commit: orders with no captured payment (only authorized, failed or refunded) are released when every payment failed or was refunded, otherwise flagged and backed off instead of being retried every 5 minutes forever. | `src/utils/checkout-expiration.js`, `src/models/orders.model.js` (field, if missing) | `tests/checkout-recovery.test.js` |
| 0.2 | Only network, server-selection and timeout errors (plus `TransientTransactionError`) return 503. Error 11000 returns 409 and logs the index key names, not their values. Everything else, including `MongooseError`, `ValidationError`, `CastError` and BadValue, goes to 500. Hostname redaction: drop `mongoMessage` for network-class errors and redact every FQDN and IP in the rest. | `src/utils/mongo-errors.js`, `src/app.js` | `tests/database-errors.test.js` |
| 0.3 | The sweep returns `{ attempted, failed }`. It counts as recovered only when `attempted > 0 && failed === 0`. A persistent failure warns again every 15 minutes with a `consecutiveFailures` count. | `src/utils/checkout-expiration.js` | `tests/checkout-recovery.test.js`, `tests/database-errors.test.js` |
| 0.4 | Missing tests: the webhook settles first and the sweep runs second (revision moves by exactly 1, no extra stock movement, coupon count unchanged); a capture webhook arrives after the sweep canceled the order; an expired order that is `payment_processing` but not `linked` is left alone; `averageRating` is excluded for deleted reviews; the full 409 body is checked with `X-Request-Id` and `Cache-Control`. | tests only | same files |
| 0.5 | `deleteReview` runs its two writes in one transaction (or one read, then a branch). | `src/services/review.service.js` | `tests/reviews.test.js` |

## Phase 1: audit results

### Commands that ran

| Check | Result |
|---|---|
| `npm audit` | 0 vulnerabilities (all severities). |
| `gitleaks git . --redact -v` | 5 hits, all of type **generic-api-key**: `tests/enquiry-quotes.test.js:27`, `tests/enquiries.test.js:31` (test user password literals), `tests/catalog-publish.test.js:77,168` (catalogue filter `key:` fixtures), `docs/openapi.json:7165` (`attemptKey` example). All are test fixtures or doc examples, not real credentials. No `.env*` file has ever been committed. |
| `npx knip` | See the dead code table. |
| `/claude-security:claude-security scan --at medium` | **Not run.** The scan needs the Workflow tool, which this session does not have. Enable "Dynamic workflows" under `/config` and run it in a new session. `--at` is not a flag the scan knows; its effort flag is `--effort medium`. |
| Node runtime | `v22.13.0`. The Semgrep Guardian hook reports high-severity CVEs (including RCE in the Brotli decoder, CVE-2026-111497) and asks for 22.23.4 or later. Not verified independently. |

### Security (ranked)

| Rank | Finding | Where | Action |
|---|---|---|---|
| High | Mongo error messages can log the Atlas hostname (bare host, SRV lookup). | `src/utils/mongo-errors.js:12-23` | Phase 0.2 |
| High | Node 22.13.0 has a reported RCE (see above). | runtime | Upgrade Node (your machine and deploy target). Add `"engines": { "node": ">=22.23.4" }`. |
| Med | Payment verify and resume endpoints have no rate limit; CLAUDE.md requires one on payment endpoints. | `src/routes/user_routes/user.routes.js`: `/me/orders/:orderId/{verify,resume,cancel}`, `/me/custom-orders/:id/payments/:stage/{resume,verify}` | Add `rateLimit('payment-verify', 30, 60_000)` and test the 429. |
| Med | `express.urlencoded({ extended: true })` parses nested objects (`a[$ne]=1`) into bodies. No route accepts form bodies (`jsonBody` requires JSON), so this is attack surface without a use. | `src/app.js:68` | Remove it, or use `extended: false`. Test that a form body gets 415. |
| Med | Express 4's default `qs` query parser turns `?status[$ne]=x` into objects. Controllers I sampled reject non-strings (`queryKeys`, `typeof` checks, enum `includes`), but `owner-orders.controller.js:16` and `customer-orders.controller.js:124` destructure `req.query` by hand. | `src/app.js`, those two controllers | `app.set('query parser', 'simple')`, then move both controllers to `queryKeys`. Test with an object query. |
| Med | No HSTS or API CSP. Security headers are set by hand (nosniff, frame DENY, referrer, permissions) and there is no `helmet`. | `src/app.js:37-45` | Add `Strict-Transport-Security` in production, plus `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` for JSON responses. Either add the two headers by hand or add `helmet` (one new dependency). Recommended: by hand. |
| Low | No `process.on('unhandledRejection')` logging. Node 22 crashes, which is fine, but the log line has no event name. | `src/index.js` | Log `api.unhandled_rejection` with its kind, then exit 1. |
| Low | The `dotenv.config({ path: './env' })` second load path is undocumented. | `src/index.js:7` | Fold into the config module (Phase 2). |
| OK | Every `/api/owner/*` route has `authenticate` and `authorize()`, and writes add `browserMutation`. Every `/api/users/me/*` route has `requireCustomer`, with `browserMutation` router-wide. Uploads use multer limits (4 MiB, 1 file) and a Sharp decode with a pixel cap. The webhook verifies the signature on the raw body and dedupes in `payment-event`. CORS uses an exact-origin allowlist. Errors return no stack traces. | | No action |

### Runtime (ranked)

| Rank | Finding | Where |
|---|---|---|
| High | Silent per-order failures in the sweep, and orders swept forever. | Phase 0.1 |
| High | Non-transient Mongo errors return 503. | Phase 0.2 |
| Med | False "recovered" log; warn once, never again. | Phase 0.3 |
| Med | `deleteReview` race. | Phase 0.5 |
| Med | **Index review not yet done in detail.** 71 index declarations exist. During execution, `explain()` the list and cursor queries in the owner orders, enquiries, custom orders, reviews and invoices code under MongoMemoryServer, and add an index for any query that does a COLLSCAN. | `src/models/*` |
| Low | Missing-await sweep: a full pass with `eslint` `require-await` and `no-floating-promises` (needs the TypeScript parser). Recommended: `eslint-plugin-promise` only. | lint step (Phase 2) |

### Dead code (knip, verified by hand before deletion)

| Rank | Item | Action |
|---|---|---|
| High | `src/models/video.model.js`: unused model | Delete |
| High | `mongoose-aggregate-paginate-v2`: unused dependency | Remove |
| High | `tests/database-errors.test.js` imports `mongodb`, which is not in `package.json` (it works only as a transitive dependency) | Add `mongodb` to devDependencies, or import the error classes through `mongoose.mongo` |
| Med | `scripts/provision-staging-owner.js`: no npm script references it | Confirm with you: delete, or add an `owner:provision:staging` script |
| Med | 23 unused exports (list in the knip output: `findOrCreateCategory`, `gstRates`, `evaluateCheckout`, `listAuditEntries`, `discountFor`, `validateProviderOrder`, `createDurableMailAdapter`, ...) | Remove the `export` keyword where the symbol is used internally; delete it where it isn't. One commit per file group. |
| Low | `prettier` devDependency: unused, and `.prettierrc` contradicts the code style | Either remove both, or fix `.prettierrc` to single quotes and 4 spaces. Recommended: fix it, so `--check` is useful. |
| Keep | `scripts/openapi/**` (flagged unused) is the OpenAPI fragment build | Add `"openapi:build": "node scripts/openapi/merge.js"` so knip sees it |
| Med | Stale docs: `docs/m2-*.md`, `m3-verification.md`, `launch-progress.md`, `staging-review.md`, `release-review.md`, `checkout-readiness.md` are milestone handoffs | Delete. Keep the API references (`auth-api`, `catalog-*`, `customer-features-api`, `owner-*`, `store-settings-api`, `request-tracing`, `decisions`, `development-guide`, `atlas-local-setup`) and fold them into `docs/architecture.md` later where they overlap. Confirm the list. |

## Phase 2: target architecture

### Layers

```
routes  ->  controllers  ->  services  ->  repositories  ->  models
wiring      HTTP + validate   rules, tx    DB access only    schema
```

- **routes:** path, middleware, controller. Nothing else.
- **controllers:** parse and validate `req`, call one service, send `ApiResponse`. No model imports. Today 17 controllers import models directly; all 17 move.
- **services** (`src/services/<domain>/`): business rules, transactions, state transitions, provider calls. No `express`, `req` or `res`.
- **repositories** (`src/services/<domain>/<domain>.repository.js`): queries, projections and `.lean()` reads, kept next to the domain. Added only where a service's queries are reused or non-trivial. A one-line `findById` stays in the service. Recommended over a separate top-level `repositories/` folder, so each domain is one directory.
- **models:** schema, indexes, enums.

### Domains

`src/services/` gets one folder per domain:

| Domain | Moves in from |
|---|---|
| `catalog/` | `owner-product.service.js` (404 lines, split into product, pricing and publication), `category`, `collection`, `product-media`, `catalog-*` controller logic |
| `cart/` | `utils/cart-lines.js`, guest-cart controller logic, wishlist |
| `checkout/` | `utils/checkout-orders.js`, `checkout-quote.service.js`, `checkout-expiration.js`, `shelf-inventory.js` |
| `payments/` | `utils/checkout-payment.js`, `custom-order-payment.js`, `razorpay-checkout.js`, webhook controller logic, `refund.service.js` |
| `orders/` | owner and customer order controller queries, fulfillment |
| `custom-orders/` | `custom-order.service.js`, `utils/custom-orders.js`, `enquiry-quotes.js`, enquiry controller logic |
| `after-sales/` | `after-sales.service.js`, reviews (`review.service.js`) |
| `invoices/` | `invoice.service.js` (329 lines, split into numbering, document and PDF), `utils/gst.js`, `utils/pdf.js` |
| `owner/` | dashboard, store settings, coupons, inventory, audit |
| `notifications/` | `utils/recovery-delivery.js`, `recovery-mail.js` |
| `shipping/` | serviceability (today inside the guest-cart controller) |
| `accounts/` | `customer-account.service.js`, user controller logic, `auth-session.js` |

`utils/` keeps only pure helpers: `api_error`, `api_response`, `async_handler`, `logger`, `request-validation`, `customer-validation`, `cursor-page`, `slug`, the `*-projections` files, `mongo-errors`, `instagram-url`.

### Providers (dependency inversion)

- `src/services/payments/providers/razorpay.provider.js` implements `{ createOrder, fetchPayments, capture, refund, verifySignature, verifyWebhook }`.
- `src/services/notifications/providers/{smtp,local}.provider.js` implement `{ send }`.
- `src/services/shipping/providers/static-pincode.provider.js` implements `{ serviceability }`.
- `src/container.js` is a small factory that reads config and returns `{ payments, mailer, shipping }`. Services receive the provider as an argument or through `getProviders()`. Tests swap in `tests/helpers/razorpay-fake.js` through the same factory instead of patching the module.
- A new provider is a new file plus one line in the factory. No service changes.

Recommendation: a factory module, not a DI container library. Three providers do not justify a framework.

### State machines

One module per lifecycle, `src/services/<domain>/<thing>.state.js`, built the same way:

```js
export const transitions = { pending_payment: ['payment_processing', 'canceled', 'expired'], ... };
export const guards = { paid: (order, ctx) => ... };
export async function transition(doc, to, ctx)   // checks table + guard, CAS update on revision,
                                                  // writes audit-log entry, returns the saved doc or null
```

Lifecycles: checkout order (payment status plus reservation), fulfillment, custom order (stages and payments), enquiry and quote, after-sales request, refund, review moderation. `transitionOrder` in `checkout-orders.js` is already close to this shape and becomes the template. After the move, a test greps `src/` for writes to `status:` outside `*.state.js` and fails on any it finds.

### Consistency

- A transaction for every write that spans payment, order and stock. Today `checkoutTransaction` covers checkout; after-sales refunds and custom-order payments get audited and the same helper.
- Idempotency: the webhook already dedupes on `payment-event`. Add an `Idempotency-Key` header (optional, stored 24 hours) to `POST /me/checkout/payment` and the custom-order payment verify endpoints. This adds request-contract surface, so it is documented in `openapi.json` and tested.
- Optimistic concurrency: the `paymentRevision` compare-and-set pattern extends to custom orders, refunds and after-sales through `transition()`.

### Cross-cutting

- **Config:** `src/config.js` validates env once at startup with `zod` (new dependency) and exports a frozen object. `process.env` reads anywhere else are replaced and linted against.
- **Errors:** `ApiError` subclasses `ValidationError(400)`, `AuthError(401)`, `ForbiddenError(403)`, `NotFoundError(404)`, `ConflictError(409)` and `UnavailableError(503)`. The central handler stays in `app.js`, moves to `middlewares/error-handler.js`, and keeps the current JSON shape.
- **Logging:** keep `log()` and request IDs. No change beyond the Phase 0 fixes.
- **Validation:** the current helper functions (`queryKeys`, `pageLimit`, `invalid`) become the one approach, and every controller uses them. Recommended over moving everything to zod schemas: rewriting about 60 endpoints' validation is a large contract risk with little gain. Zod is for config only.
- **Pagination:** cursor paging (`cursor`, `limit`, response `nextCursor`) is the standard. Catalogue and review page-number paging stays as is, because changing it breaks the storefront contract.

### Enforcement

- `dependency-cruiser` (new devDependency) with rules: `routes` must not import `models`, `services` or `repositories`; `controllers` must not import `models` or `mongoose`; `services` must not import `express` or `controllers`; `models` must not import `services`; no circular imports.
- `npm run arch` runs `depcruise src --config .dependency-cruiser.cjs`.
- The rules start as `warn`. Each domain's move turns its own paths to `error`, so the check is green at every commit.

## Phase 3: execution order

1. **Phase 0:** 0.1, then 0.2, 0.3, 0.4 and 0.5. About 5 commits.
2. **Security High and Med:** `engines` field, payment rate limits, `query parser` and `urlencoded`, two headers, unhandled-rejection log. About 4 commits.
3. **Runtime:** index `explain()` pass and any indexes it needs. 1 or 2 commits.
4. **Dead code:** model, dependency, exports, stale docs, `mongodb` devDependency, `openapi:build` script, `.prettierrc`. About 4 commits.
5. **Tooling first:** add `dependency-cruiser` with `warn` rules and `npm run arch`; add `src/config.js`. 2 commits.
6. **State machines:** one lifecycle per commit (order first, as the template), with transition-table tests. About 7 commits.
7. **Layer moves:** one domain per commit, in risk order: owner, catalog, cart, shipping, orders, invoices, accounts, after-sales, custom-orders, checkout, payments. Each commit moves the domain's logic, makes its paths `error` in dep-cruiser, and leaves `npm test` and `npm run arch` green. About 12 commits.
8. **Providers:** payments, notifications, shipping, plus `container.js`. Tests use the factory. About 3 commits.
9. **Lint:** all dep-cruiser rules at `error`, the `process.env` and `status:` write checks, and `eslint-plugin-promise`. 1 or 2 commits.
10. **Docs:** update `CLAUDE.md` (it no longer says there is no `src/services/`, and gains new folder map, layer rules and `npm run arch`), and add `docs/architecture.md` with a diagram. 1 commit.
11. **Final:** `/pr-review-toolkit:review-pr` on the branch and a 10-line summary.

About 40 commits in total. Stop points where I check back with you: after step 4 (cleanup done, nothing structural yet) and after the first state machine and the first domain move (template review).

