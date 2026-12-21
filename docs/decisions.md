# Decisions

Defaults chosen during the autonomous launch work. Each entry: the decision, then why.

1. **OpenAPI fragments.** New routes are described in `scripts/openapi/<feature>.js`
   with shared helpers and merged into `docs/openapi.json` by `scripts/openapi/merge.js`.
   The spec is 600 KB of hand-expanded JSON; generating the repetitive parts (envelopes,
   error responses, X-Request-Id headers, CSRF headers) keeps new entries consistent.
2. **No new runtime dependencies unless unavoidable.** Security headers stay hand-set
   (helmet-equivalent values) and PDFs come from a small built-in PDF writer. This
   avoids supply-chain growth and keeps output deterministic for tests.
3. **Custom-order cancel.** Owner-only for now (customer cancellation arrives as an
   after-sales request). Allowed before shipping; blocked while a stage is `creating`
   or `processing` so a payment cannot land unnoticed. Paid stages become
   `cancellation.refundDuePaise`; the refund itself is recorded separately.
4. **Audit log.** `AuditLog` keeps owner actions for 730 days (TTL). Details hold only
   statuses, counts and paise amounts, never personal data or free text. Audit
   failures are logged and never fail the owner action.
5. **Stock semantics.** `Product.stock` stays the *available* count (checkout already
   decrements it on reservation). Reserved units are derived from orders with
   `reservationState: 'reserved'`; on hand = available + reserved. No migration needed.
6. **Gallery storage.** Photos stay in MongoDB (`ProductImage`, decoded and validated,
   4 MiB / 16 MP) like the existing catalogue photo, so there is no new storage
   dependency. The legacy photo appears in the gallery as id `legacy`. Photo
   responses stay `Cache-Control: no-store` to match the existing image route, so an
   unpublished product's photos disappear at once; put a CDN in front later if needed.
7. **Featured order.** `sort=featured` (the default) now lists featured products first
   by `featuredRank`, then by slug, which is the previous order when nothing is
   featured. `featured` was added to catalogue items; additive, not breaking.
8. **Collections** keep their slug when renamed, so storefront links stay stable.
   Categories nest one level deep and can be deleted only when unused.
9. **Guest checkout.** Orders still need an account: returns, reviews, invoices and order
   history all hang off the customer. Guest readiness means a guest can price the cart
   for a PIN (`POST /api/cart/quote`), check serviceability, then register or sign in,
   and the guest cart merges into the account. True accountless orders can come later
   with an email + order-token lookup.
10. **Buy Now** goes through the same reservation/payment path as cart checkout with
    `buyNow: { slug, quantity }` on quote and payment. The one-active-reservation rule
    still applies, so a Buy Now is refused while another unpaid order holds stock.
11. **Quote shape.** `discountPaise` and `coupon` are always present (0 / null) so
    clients can render them without feature detection.
12. **Coupons.** One coupon per order. The discount applies to the eligible lines'
    subtotal, before shipping, and never makes a line negative. Code, kind and value are
    fixed after creation (deactivate and make a new one instead) so past orders stay
    explainable. A rejected code is a 409 with a machine-readable reason; the quote does
    not silently drop it. "Offers" are public coupons listed at `/api/checkout/offers`;
    there are no automatic code-less promotions yet.
13. **Invoices are issued lazily** on first request for a paid order (or a fully paid
    custom order) rather than inside the payment transaction, which keeps the
    payment path unchanged. Issuing is idempotent (unique source index) and numbering
    is gap-free per financial year (counter + invoice in one transaction).
14. **GST.** Prices are tax-inclusive (`CHECKOUT_PRICE_MODE=final_inr`). The rate, HSN and
    SAC are owner settings and default to none: no tax rate is assumed, because the rate
    for these parts is the owner's call with their accountant. With no rate, invoices show
    no tax breakdown. Place of supply comes from the delivery state; an unrecognised
    state is treated as inter-state (IGST). Credit notes for refunds are not built yet.

## WhatsApp notifications

15. **Stacked on the merged email outbox.** The WhatsApp channel reuses the `Notification`
    outbox, worker, lease, backoff and `queueNotifications`. Every outbox event that has a
    WhatsApp template queues a second row (`channel: 'whatsapp'`) next to its email row.
16. **Consent is bound to the customer's own profile phone and checked when sending.** WhatsApp
    rows are queued for every customer so hot transactions need no extra user read; at send time
    the row is skipped with `no_consent` or `no_phone`, so a STOP between queueing and sending
    still stops the message. Opting in stores the normalised +91 profile phone as
    `whatsappOptInNumber` (an opt-in with no profile phone is a 400); the sender requires the
    current profile phone to still equal it, and changing the phone ends consent until the
    customer opts in again. Address phones are never used (a gift recipient never agreed). STOP
    matches `whatsappOptInNumber`, the same field the sender reads, so it cannot miss; a number
    shared by several accounts opts all of them out. (A security review flagged an earlier
    address-phone fallback; this replaced it.)
17. **Graph API version is pinned** in `whatsapp-cloud.provider.js` (`v23.0`). Bump it in one
    place when Meta retires it.
18. **One URL button per template**, registered as `<storefront origin>/{{1}}`. The variable
    carries the path (`orders/<id>`, `enquiries/<id>`, `custom-orders/<id>`, `admin`), because
    Meta only allows a dynamic part at the end of the URL. Changing the storefront origin means
    registering new templates.
19. **Template mapping.** Several events share a template and the data picks which:
    `payment_request` for an accepted quote (advance due) and for ready-for-dispatch while a
    balance is owed; `order_canceled` for a canceled custom order and an approved cancellation;
    `build_update` for the other custom-order steps; `request_update` for after-sales and a
    failed refund; `owner_alert` for every owner alert. A customer who declines a quote gets no
    WhatsApp (they just did it); the owner alert still goes out.
20. **Meta errors.** Only the numeric `error.code` is read (titles and details can echo phone
    numbers). Codes that can never succeed on a retry skip the message with a reason
    (`template_not_approved`, `template_mismatch`, `not_on_whatsapp`, `outside_window`); rate limits
    and server errors retry. "Not on WhatsApp" often arrives later as a webhook `failed` status:
    the webhook applies the same table.
21. **Delivery progress is its own field** (`deliveryState`: delivered, read, failed) so the send
    `state` never moves backward and out-of-order or replayed Meta callbacks are ignored by
    conditional updates.
22. **Quote reminders.** A sweep every 15 minutes (and at start) finds live quotes expiring in
    the next 48 h that were sent at least 24 h ago (so a short validity gets no reminder right
    after "quote ready"). The quote is marked `reminderQueuedAt` in the same transaction that
    queues the email and WhatsApp rows, so each quote is reminded once even with concurrent
    sweeps or several instances.
23. **Webhook.** Mounted before cookies, JSON parsing and the API gate (Meta sends none of
    those); the raw body (256 KB cap) is verified with HMAC-SHA256 and compared in constant
    time. Bad signatures and bad JSON are 403; unknown message ids and unrelated payloads are
    acknowledged 200 so Meta stops retrying. Rate limit is 1200 a minute per client because Meta
    sends several callbacks per message. Logs carry counts only.
24. **Templates and docs.** Variable descriptions live next to the template bodies and
    `docs/whatsapp-templates.md` is generated from them; a test fails if the doc and the code
    differ. The button URL is the storefront origin plus `/{{1}}`; moving the storefront domain
    needs templates re-registered.


## Go-live backend (feat/go-live-backend)

25. **Dependency audit: zero known vulnerabilities.** `npm audit fix` (no force) cleared the
    fixable items. The remaining critical advisories were the MongoDB driver (SRV validation,
    timeout reply leak), reachable only through a major upgrade, so I moved to mongoose 9.13.3
    and mongodb-memory-server 12.0.0 (dev only). All 358 tests, lint and arch pass. Mongoose 9
    needed two code changes: the user password hook no longer takes `next`, and pipeline
    updates (stock, refunds, reconciliation flag) pass `updatePipeline: true`. Because this is a
    major version of the production database layer, smoke-test checkout, refund and sign-up
    against a staging database before the live cut-over.
26. **Claude settings.** Broad interpreter permissions (`node *`, `npm run *`, `npx *`,
    `python *`, `python3 *`) now live in the gitignored `.claude/settings.local.json`, and
    `Bash(cat *)` moved there too after a review flagged it as a way around the `.env` deny
    rules. The shared file gained `Read(**/.env*)` and `Bash(cat *.env*)` deny rules.
27. **Production boot checks.** Production now also refuses to start without `MONGODB_URL`,
    `MONGODB_DB_NAME`, the three Razorpay values and `TRUST_PROXY` (the error lists the missing
    names only). Payment settings were feature-level 503s before; failing at boot beats
    discovering a dead checkout from a customer. `TRUST_PROXY` is required because Render sits
    behind a proxy and every rate limit would otherwise see one shared client address. Mail and
    WhatsApp stay optional (`none` is valid), and `CORS_ORIGIN` is not required.
28. **render.yaml.** Every variable the config reads is listed with `sync: false` and no value;
    a test fails if the file and `src/config.js` drift. `autoDeploy: false` and the `starter`
    plan are my defaults: change them in the dashboard if you want push-to-deploy or a bigger
    instance. `ENABLE_SWAGGER` and the debug flags are listed but ignored in production.
29. **Storefront origins.** `STOREFRONT_ORIGINS` is a comma list of exact origins; both
    `https://<domain>` and `https://www.<domain>` must be listed. A test proves both pass CORS
    and the CSRF check while lookalikes (`.evil.example`, http, subdomains, trailing slash) fail.
30. **Workshop endpoint audit.** Every owner screen's endpoint exists, is guarded (owner session,
    CSRF on writes) and is in `docs/openapi.json` (`tests/openapi.test.js` fails on any
    undocumented route): enquiries (list, detail, photos, notes, close, quotes), custom orders
    (list, detail, status, notes, cancel), order and custom-order invoices (JSON, PDF) and packing
    slips, the invoice list, after-sales (list, detail, photos, decision, receive, complete),
    refunds (list, create, update) and review moderation (list, update). One gap found and
    fixed: the custom-orders list had no `reconciliationRequired` filter although the dashboard
    counts them. Not built (not asked): an owner action to clear a payment-check flag by hand.
    Flags clear when the payment reconciles, so a flag the owner has already checked against
    Razorpay stays until the system settles it.

31. **(Superseded by 48.) Customer returns reuse after-sales.** Returns are `AfterSalesRequest` rows of kind `return`, so they
    appear in the existing owner queue (`/api/owner/after-sales?kind=return`), use the same state machine,
    refunds and `after_sales.requested` email/WhatsApp hook. New endpoints: `return-eligibility`,
    `POST .../returns`, `GET /me/returns[/:id]`. The older generic `POST .../after-sales` with
    `kind: return` stays (no contract break) and keeps its looser rules (photos optional, 4 MiB).
32. **(Superseded by 48.) Return rules.** The window is the owner's `returnWindowDays` setting, which defaults to 7; the delivered
    date is the fulfillment `delivered` timestamp and no date means not eligible. Photos are required (1 to
    5, 5 MB, decoded by content), `packagingAcknowledged` must be true, and `returnShippingPaidBy` is stored
    as `shop`. Custom orders answer 409 `custom_order_not_returnable`. Reason `damaged_in_transit` was added
    to the shared reason enum (additive).
33. **(Superseded by 48.) One open return per order, not per item.** The existing unique index allows one open request per order,
    which is stricter than one per item and covers it; one request can carry several items. Units in an open or
    completed return cannot be returned again (`already_returned`); rejected and withdrawn ones free their units.
34. **Coupon field names stay as built** (`kind: percent|fixed`, `maxDiscountPaise`, `minSubtotalPaise`,
    `usageLimit`, `usedCount`) rather than renamed to `type/flat/maxDiscount/minOrderValue`, because the
    storefront and OpenAPI already use them. `DELETE /api/owner/coupons/:id` works only when `usedCount` is 0 and
    no order, even a canceled one, cites the code; otherwise 409 `coupon_used` and the owner deactivates it.


## Launch polish (feat/launch-polish)

35. **Product photos are re-encoded at upload.** Both upload paths (owner gallery and quick publish) auto-rotate,
    resize to at most 1600 px wide (never enlarged), convert to WebP at quality 80 and also store a 600 px
    thumbnail and a 16-character sha256 hash. `sharp` was already installed, so nothing new is needed. The 4 MiB
    upload limit and the decode checks are unchanged. Originals are not kept.
36. **Versioned URLs, cached for a year.** The hash is stored on the media entry (`publicCatalog.media[].version`)
    and API responses append `?v=<hash>` to internal photo URLs (catalogue, owner, cart lines); the stored `url`
    stays unversioned so gallery edits and fixtures are unaffected. Absolute external URLs and photos without a
    hash are left alone. A new `thumbnailUrl` (`&w=600`) is added to public media. The photo routes send a strong
    ETag (`"<hash>"`, `"<hash>-600"`) and Express answers 304. `Cache-Control` is `public, max-age=31536000,
    immutable` only when `?v` equals the current hash, otherwise `public, no-cache`, so stale links never freeze.
    The photo routes no longer send `no-store`; no other route changed. `?w` accepts only 600 and `?v` only a
    hash; anything else is 400.
    Cost to accept: once a browser or CDN has a versioned URL, unpublishing the product does not evict it before
    the year is up. Photos are public marketing images, so this is acceptable.
37. **Old photos keep working before migration.** A photo stored without hash or thumbnail is served as stored,
    hashed on the fly, with `no-cache` and no `?v=`; `?w=600` returns the full image for it. Run
    `scripts/reencode-images.js --apply` to convert them. It is idempotent, keeps every photo id and only changes
    the stored bytes, thumbnail, hash and media `version`. Take a `mongodump` of `productimages` and `products`
    first because it overwrites the originals.
38. **Maintenance scripts take explicit connection variables** (`MAINTENANCE_MONGODB_URI`,
    `MAINTENANCE_DB_NAME`), no fallback to the app database, no dotenv, like `provision-owner.js`.
39. **Staging cleanup is conservative.** `scripts/cleanup-test-data.js` matches the whole word `test` (so
    "contest" and "attest" are safe), `Claude smoke`, `ZZTEST...`, courier "Test courier" and tracking
    TEST123456, case-insensitively, on reviews, enquiries, after-sales requests, orders, custom orders, refunds and
    invoices. Dependents (photos, refunds, invoices, returns of a matched order) are deleted with it. It prints
    collection, id, field and reason only, never customer text. Invoice numbers must not have gaps, so the invoice
    counter is rewound only when the deleted invoices were the last numbers of their financial year; otherwise the
    script says so and leaves it. Shelf stock and stock movements are not touched; correct stock in the owner
    editor. Orders that still hold reserved stock (unpaid checkouts) are skipped and listed, because deleting one
    loses those units for good; an enquiry and its custom order are deleted together whichever matched; coupon use
    counts are recomputed from the remaining orders for every coupon a deleted order used. Dry run is the default.
40. **Owner reports (M10).** `GET /api/owner/reports/sales-summary`, `/top-products`, `/orders.csv`. Ranges are whole
    India (IST) calendar days, both ends inclusive, `YYYY-MM-DD`, at most 366 days, default the last 30 days; the
    server converts to UTC (+05:30) once, in `src/utils/ist-range.js`, and groups daily buckets in `Asia/Kolkata`.
    Revenue is the total of `paid` checkout orders (shipping included, after coupons), counted on `paidAt`. Refunds
    are processed refunds on orders, counted on `processedAt`, shown beside revenue and netted only in
    `netRevenuePaise`. A paid order voided after payment keeps `status: paid` (only `canceledAfterPaymentAt` is
    set), so its revenue stays in the day it was paid and its processed refund is subtracted once in the net; a test
    pins this. Custom orders are not in these reports (not asked; say if you want them added). The CSV lists
    every checkout order created in the range with amounts in rupees and IST times, leaves out customer names,
    phones and addresses, and prefixes cells starting with `= + - @` so a spreadsheet will not run them as formulas.
    The export is rate limited at 30 a minute.
41. **Site content is its own endpoint, not store settings.** `/api/store-settings` is an exact public allowlist the
    storefront already depends on, so it is unchanged. New: `GET /api/site-content` (public, `Cache-Control: public,
    max-age=60`) and `PUT /api/owner/site-content` (owner, CSRF). Sections: `hero {title, subtitle}`, `announcement
    {enabled, text, linkUrl}`, `about {text}`, `contact {email, phone, address}`, `social {instagram, youtube,
    facebook}`. PUT replaces the whole document (send what GET returned, edited; every section and field required,
    null clears), so the dashboard form and the API match and a partial save cannot half-apply. All text is plain
    text, validated for length and control characters; announcement links are https or a storefront path, never
    `javascript:` or protocol-relative; social URLs must be https on the network's own domain.
42. **Defaults are read-time, not seeded.** With no stored document, GET returns the storefront's current contact
    details (manlymotorrad@gmail.com, +91 70477 24530, Basirhat, North 24 Parganas, West Bengal 743411). I could not
    see the frontend's hero, announcement or about wording, and did not invent any: those are null, which the
    storefront should treat as "keep my own copy" until the owner saves. A stored null is an explicit clear and
    does not fall back to the default. Social links default to null for the same reason.
43. **Razorpay live mode is a key swap.** The provider used to accept `rzp_test_` keys only, so going live needed a
    code change. It now accepts `rzp_live_` keys when `NODE_ENV=production` and still only `rzp_test_` elsewhere, so a
    live key on a laptop or in a test run cannot take real money. Nothing else in the payment code depends on the key
    mode: signatures use the key and webhook secrets you set. Staging that runs as production can keep test keys.
44. **Public catalogue CORS never falls back to `*` in production.** An unset `CORS_ORIGIN` used to leave the `cors`
    package's default (`*`). `CORS_ORIGIN` is now a comma list; unset in production it means `STOREFRONT_ORIGINS`;
    only an unconfigured development setup is open. Every other `/api` path was already an exact allowlist.
    Behaviour change: the catalogue now answers with `Access-Control-Allow-Origin` only to a listed origin, where a
    single configured value used to be sent to everyone.
45. **Health, shutdown and timeouts.** `/api/health` (public, plain JSON, 5 s cache, 200 or 503, no error text) sits beside
    `/healthz` (process only, used by Render so a database blip does not restart the service) and `/readyz`. Shutdown
    now drains requests before stopping workers and closing MongoDB, never hangs on keep-alive sockets, and force-exits
    1 after 25 s; repeat signals are ignored. Node's keep-alive is 65 s (its 5 s default is shorter than most proxies'
    idle time, which gives sporadic 502s on reused connections) and a request that has not begun answering in 30 s
    gets a JSON 503. The 503 does not cancel the handler: it only stops the client waiting, so a retry of a write
    can race the original. For that reason multipart uploads are exempt (a phone on a slow link can need longer than
    30 s to send its photos); the 120 s request-body limit bounds them instead. The 30 s is fixed in code, not an
    env var, so `render.yaml` and `.env.example` need no new keys.
46. **Rate limits audited.** Login, register, password flows, checkout quote and payment, order payment steps, returns,
    after-sales, enquiries, review writes, uploads and the CSV export were already limited. Added one shared
    `customer-write` budget (120 a minute) for the customer writes that had none: addresses, wishlist, cart, profile,
    withdrawals, quote accept and decline, review delete.
47. **Dependency audit:** `npm audit` reports 0 vulnerabilities, so nothing needs approval. Patch updates are available
    (mongoose 9.13.6, razorpay 2.9.9, sharp 0.35.6, nodemailer 10.6.10, cors 2.8.6, dotenv 16.6.1); none is
    security-related and none was installed.

## No customer returns (feat/no-returns)

48. **No customer returns, in any case.** Policy: the shop does not take goods back. A refund is issued only when the
    shipment never reaches the customer, and only by the owner. Removed: `GET /api/users/me/orders/:orderId/return-eligibility`,
    `POST /api/users/me/orders/:orderId/returns`, `GET /api/users/me/returns` and `GET /api/users/me/returns/:requestId`
    (they now answer 404), with the eligibility, create and list code, the `returns` rate limit, the upload reader and
    `tests/returns.test.js`. The older generic `POST /api/users/me/orders/:orderId/after-sales` would otherwise have been
    a back door, so `kind: return` there now answers 409 `returns_not_accepted` before any other check and stores
    nothing. Kept: the owner after-sales queue, decision, receive, complete and refund endpoints. `POST /api/owner/refunds`
    refunds any paid order directly, with no customer request, which is how the owner refunds a lost parcel (a test
    covers a shipped, never delivered order). Requests of kind `return` made before this change stay in the database, in
    the owner queue and readable by their customer, and the owner can still approve, receive and complete them; the
    `return` kind, the `returnShippingPaidBy` and `packagingAcknowledged` fields and the `damaged_in_transit` reason
    stay in the schema for that reason. Not changed, so tell me if the policy covers them: customer **exchange** and
    **warranty** requests and pre-shipment **cancellations** still work, and the owner setting `returnWindowDays`
    (default 7) now only bounds exchanges. Frontend: remove the return form, the eligibility check and the returns
    list; show the no-returns policy instead.

## Launch ready (chore/launch-ready)

49. **Part A found little to do.** Layers, lifecycles, providers and the single `process.env` reader already existed
    (`docs/architecture.md`). This branch removed six exports used only in their own file and `knip.json` (knip is not
    installed, so the config did nothing), moved `whatsapp-errors.js` out of `providers/` (it is a pure table used by the
    provider and the webhook service), and added four dependency-cruiser rules, all errors: `providers-only-via-container`
    (only `src/container.js` imports a provider file), `providers-no-http`, `utils-stay-pure` (no services, controllers,
    routes or middlewares; reading a model enum stays allowed because projections are shaped by it) and
    `middlewares-no-handlers`. Not split: `owner-product.service.js` (405 lines, one cohesive domain; splitting it
    would only scatter helpers it shares). Middlewares reading models stays the documented exception.
50. **One error envelope.** `errorBody(message, errors)` in `src/utils/api_error.js` builds `{ success:false, message,
    errors }`; the global handler and the request-timeout middleware use it. Wire format unchanged.
51. **LOG_LEVEL replaces the debug switch; MANLY_DEBUG=1 stays as an alias for `debug`.** Default: `info` in
    production, `warn` under `NODE_ENV=test` (quiet test output), `debug` otherwise. AGENTS.md says to suppress debug
    records in production; the owner's launch brief overrides that: debug can now be switched on temporarily in
    production with `LOG_LEVEL=debug` (and off again), and is off by default there. An unknown `LOG_LEVEL` stops the
    boot. Records are `{ timestamp, service, level, event, requestId, ... }`; every request writes one `http.completed` line at
    `info` (5xx at `error`) with `method, route, status, duration` (milliseconds), so the production default shows them. Renamed from `time` and `durationMs`: nothing in the repo or the tests read the old names;
    anything that parses production logs outside the repo must follow. Production stays single-line JSON, local stays
    the readable format. `tests/log-hygiene.test.js` scans every log line of a sign-up/login/recovery/address/checkout
    flow for emails, phones, PIN codes, street text and Razorpay ids.

### Product photo storage (B1)

52. **Measurement, local only.** On a disposable in-memory MongoDB on the same machine, one re-encoded 221 KB photo
    (129 KB thumbnail) takes a median 1.2 ms end to end when read cold (0.4 ms of it the database) and 0.7 ms
    from the cache (30 requests each, `Server-Timing` read from the response). The old query (full and thumbnail
    together) and the new one (only the variant asked for) differ by 0.1 ms here, because there is no network.
    So in code a photo takes about a millisecond and its size is not the cause of 2-8 s or a 502. I did not
    measure production and will not invent numbers for it. Unverified production hypotheses, most likely first:
    (a) the Render instance sleeping or restarting (a 502 is the proxy giving up on a process that is not
    answering; the Starter plan does not sleep, a free one does), (b) the Atlas cluster in a region other than
    Singapore (every uncached photo pays the round trip, and a gallery page asks for several), (c) a shared Atlas
    tier throttling reads of large documents, (d) the browser asking for photos before the first `?v=` URL was
    cached. **To measure production:** `curl -s -o /dev/null -D - -w 'total %{time_total}s\n' '<photo url>'` twice
    in a row; the `Server-Timing: db;dur=..., cache;desc="hit|miss"` header splits database time from the rest,
    and a large gap between `total` and `db` points at the network or the instance, not the code.
53. **Fixes in code.** Photo reads select only the bytes the request needs (thumbnail or full, never both; the
    product check never loads photo bytes; `catalogueImage` stays `select: false` and is read only through explicit
    sub-field projections). A size-capped in-memory LRU cache (`IMAGE_CACHE_MB`, default 64, 0 turns it off; one photo
    may take at most a quarter of it; entries expire after 10 minutes) holds photo bytes only. Whether the product is
    published is checked on every request, so unpublishing hides a cached photo at once (tested). ETag/304 and
    `?v=` immutable caching from decision 36 are unchanged and verified by the existing tests.
54. **Storage providers.** `STORAGE_PROVIDER=mongo|r2` (default `mongo`) chooses where *new* uploads go. Each photo
    records where it lives (`ProductImage.storage`, absent meaning MongoDB, and the same descriptor on its product
    media entry), so switching the setting never breaks a photo already stored: reads follow the record, not the
    setting. R2 is spoken to with plain `fetch` and an AWS Signature V4 signer built on `node:crypto`
    (`src/services/storage/providers/sigv4.js`, tested against AWS's published vectors), so **no package is
    needed** (no `@aws-sdk/*`). The provider interface is `store`, `fetch`, `discard`, `publicUrl`; the Mongo provider
    keeps the bytes in the ProductImage document as before.
55. **What the frontend sees.** For a photo in R2 the media `url` is the public CDN URL
    (`R2_PUBLIC_BASE_URL/products/<productId>/<imageId>/<hash>.webp`) and `thumbnailUrl` the `-600.webp` object; the
    hash is in the key, so these never change for a photo and carry no `?v=`. Photos still in MongoDB keep
    `/api/catalog/products/:slug/images/:id?v=...`. The API route still works for an R2 photo and answers 302 to the CDN
    (`Cache-Control: public, max-age=60`, and 404 once the product is unpublished). The frontend must treat `url`
    as opaque and allow the CDN host in its image config. R2 objects are `public, max-age=31536000, immutable`.
    Unpublishing does not evict a CDN copy (same accepted cost as decision 36).
56. **Legacy catalogue photo** (`/api/catalog/products/:slug/image`, stored on the product). Stays in MongoDB and
    benefits from the projection and cache. Quick publish (`POST /api/products/publish`) keeps that behaviour with
    `STORAGE_PROVIDER=mongo`; with `r2` it stores the photo as a gallery photo (media `url` on the CDN) so no new bytes
    land in MongoDB. The migration script does not move the legacy photo.
57. **Migration.** `scripts/migrate-images-to-r2.js`: dry run by default (MongoDB only, no network), `--apply` uploads
    the photo and its thumbnail, downloads both and compares SHA-256 with the MongoDB copy, and only then switches the
    record and the product media entry. Idempotent. MongoDB copies are removed only with `--delete-source`, per photo,
    after that photo verified. Photos that were never re-encoded are skipped with a hint to run
    `scripts/reencode-images.js` first. That script now ignores photos that live in R2.
58. **Failure behaviour.** If R2 is unreachable an upload answers 503 `Photo storage is unavailable`, leaves no
    ProductImage record and no half-written object (the full photo is deleted if its thumbnail fails). Warnings carry
    the operation and HTTP status only, never keys or URLs.
59. **R2 photos are public from the moment they are uploaded (accepted, flagged by the automated review).** Keys are
    `products/<productId>/<imageId>/<hash>.webp`: unguessable (two 24-hex ids and a content hash), never listed by the
    bucket, and only the owner API shows the URL of a draft's photo. But the bucket serves them to anyone who has the
    URL, so a draft or unpublished product's photo is reachable by URL before launch and after unpublishing, and the
    API's publication check (which does protect Mongo photos and the API redirect) cannot recall it. Chosen because
    the brief wants CDN URLs and these are marketing photos. Do not upload anything confidential as a product photo.
    If that ever matters: keep the bucket private and serve through the API (`provider.fetch` exists for this), or
    delete a photo's objects when its product is unpublished.

### Error tracking (B3)

60. **Optional Sentry-compatible reporting with no package.** `SENTRY_DSN` (https DSN) turns it on; without it
    nothing is sent and nothing is required. It uses the Sentry envelope endpoint over `fetch`, like the WhatsApp
    channel, so `@sentry/node` was **not installed** and no install approval was needed; it remains an optional
    upgrade (breadcrumbs, source maps, performance) that would replace `providers/sentry.provider.js`. Captured:
    5xx responses (the 500 handler, 5xx `ApiError`s such as a 503 from a provider, database errors that map to
    5xx) and uncaught exceptions/unhandled rejections (the process still exits). Scrubbing is by allowlist, not by
    filtering: an event holds only the error type, stack frames (file, function, line), `requestId`, method, the route
    *template*, status and environment. The error message, URL values, query, headers, cookies, bodies, user and IP are
    never put in it (`tests/error-reporting.test.js` feeds an error whose message is full of an email, phone, address,
    PIN and payment id and checks none appears). At most 30 events a minute; a failed send logs only the error type.
    `index.js` now has an `uncaughtException` handler that logs the type, reports and exits 1 after one second; it no
    longer prints the raw stack (which could quote data) to stderr.

### Launch configuration, safety and review follow-ups

61. **WhatsApp is off, and not required, in production.** An unset `NOTIFY_WHATSAPP_MODE` is `none` in production and `local`
    elsewhere; an explicit `local` in production still refuses to boot; `cloud` still needs its four settings. The code is
    unchanged. This is the business rule (WhatsApp out of scope) applied to boot. It changed one existing test: the case
    "unset mode is refused in production" was dropped because that behaviour is now the opposite on purpose.
62. **Resend test sender refused in production (B5).** With `NOTIFY_EMAIL_MODE=resend` and `NODE_ENV=production` a
    `NOTIFY_EMAIL_FROM` ending in `@resend.dev` stops the boot with a message to use the verified domain; it is allowed
    outside production. A guard, not a verification: DNS still has to be done (go-live.md).
63. **Backups are plain exports, not mongodump (B7).** mongodump is not installed here and may not be on a laptop, so
    `scripts/backup-db.js` writes canonical Extended JSON lines per collection (ObjectIds, dates and photo bytes survive
    exactly), indexes, and a manifest with counts and SHA-256; `scripts/restore-db.js` verifies it, is a dry run by default,
    restores only into empty collections and recreates indexes. `--replace` is the only way to overwrite. Atlas continuous
    backup stays the primary safety net. Backup folders hold customer data, are mode 0700 and gitignored.
64. **Test products are cleaned by exact slug (B8).** `scripts/cleanup-test-data.js` also removes the products
    `2test`, `test`, `test25` and `test-product-delete-me`, with their photos, reviews and stock history. A product an order that
    stays still refers to is skipped and named (deleting it would break that order). Photos in R2 are not removed from the
    bucket (the script says how many). Nothing was run against any database from this branch: dry run is the default and the
    owner must run it.
65. **Security check results (B9).** `npm audit`: 0 vulnerabilities. gitleaks over all 148 commits: 6 findings, all false
    positives (test-fixture passwords in four tests, a sample `attemptKey` field in `docs/openapi.json`); no real secret in
    history, and only `.env.example` of the `.env*` files is tracked. `helmet` is still not used (decision in
    `docs/cleanup-plan.md`): `app.js` sets the same headers by hand (CSP `default-src 'none'`, `frame-ancestors 'none'`,
    `nosniff`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, HSTS in production, no `X-Powered-By`), which is
    enough for a JSON/image API. Both cookies (`manly_session`, `manly_guest_cart`) are `HttpOnly`, `SameSite=Lax` and `Secure`
    when `NODE_ENV=production`.
66. **R2 rollback safety.** `publicUrl` returns nothing when `R2_PUBLIC_BASE_URL` is unset, so no redirect to a junk URL;
    media URLs fall back to the API URL; the photo route serves the MongoDB copy when one is kept, and answers 503 when
    neither a base URL nor a copy exists. After `--delete-source`, `R2_PUBLIC_BASE_URL` (and the `R2_*` credentials)
    must stay set: those photos exist only in R2.
67. **Log hygiene test covers a real payment.** It asserts a success status at every step (sign-up, login, recovery with the
    in-memory mailer, address, cart, quote, payment, verify, signed webhook), then scans every line for emails, phones,
    quoted or pin-labelled PIN codes and Razorpay ids, plus the fixture street, name and ids. The same scan runs over
    `tests/checkout-orders.test.js`. A bare six-digit number is not flagged because it is an amount in paise.
