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
