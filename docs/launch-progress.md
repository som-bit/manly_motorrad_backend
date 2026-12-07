# Launch progress (branch feat/launch-ready)

Read this first when resuming. Decisions live in `docs/decisions.md`.
Spec fragments for new routes live in `scripts/openapi/*.js`; run
`node scripts/openapi/merge.js` to rewrite `docs/openapi.json` from them.

Baseline (2026-12-07): 150/150 tests green. The owner-dashboard test passed in
every run and time zone tried; it was hardened against the IST-midnight race.

## Done
- M1 custom orders: status timeline (owner + customer), owner notes, owner cancel
  with refundDuePaise, list search `q`, audit log model/service (`recordAudit`)

- M2 owner inventory: draft create, extended editor (SKU, fitment entries, specs:
  weave/finish/dimensions/warranty, installation notes, featured + rank, per-product
  low-stock threshold), gallery (ProductImage, max 10, order, alt, remove), stock
  history (StockMovement: owner_set, order_reserved, order_released), reserved vs
  on-hand, categories CRUD + public list, collections CRUD + public pages, owner
  settings (`/api/owner/settings`, lowStockThreshold). Logic moved to
  `owner-product.service.js`, `inventory.service.js`, `category.service.js`,
  `collection.service.js`, `product-media.service.js`. Test harness:
  `tests/helpers/harness.js` (`withApi`, guard helpers).

- M3 Buy Now (`buyNow` on quote/payment, `Order.source`, cart untouched), wishlist
  move-to-cart, guest cart quote (`POST /api/cart/quote`), public PIN serviceability
  (`GET /api/checkout/serviceability`). Quote logic in `checkout-quote.service.js`
  (`quoteLines`, `evaluateCheckout` with an `adjust` hook for coupons); account CAS
  helpers in `customer-account.service.js`.

- M4 coupons: `Coupon` model (percent/fixed, cap, min subtotal, start/expiry, total
  and per-customer limits, eligible products/categories, active, public), owner CRUD
  + redemption totals, `couponCode` on quote/payment/guest quote, usage claimed in the
  reservation transaction and released on cancel, `Order.discountPaise` + `coupon`,
  public `GET /api/checkout/offers`.

- M5 invoices: `Invoice` (immutable, numbered PREFIX/FY/000001 via `Counter` in a
  transaction, no gaps), GST lines (CGST+SGST intra-state, IGST otherwise, from
  `utils/gst.js`), discount allocation, shipping line, invoice settings under
  `PATCH /api/owner/settings { invoice }`, JSON + PDF for customers and owner, packing
  slips, owner invoice list. PDF writer `utils/pdf.js` (no dependency).
- Security fix: coupon attempts rate limited; private coupon windows hidden.

## In progress
- M6 after-sales

## Next (priority order)
1. Custom orders: status history, owner notes, owner cancel (+refund record), search
2. Owner inventory: product editor (gallery, fitment entries, SKU, weave, finish,
   dimensions, warranty), categories/collections, featured flag, stock history,
   low-stock threshold, reserved vs available
3. Buy Now, wishlist-to-cart, guest checkout readiness
4. Coupons and offers in the checkout quote
5. Invoices: numbering, GST fields, PDF, packing slip
6. After-sales: cancellation requests, returns/exchange/warranty claims with
   photos, refunds (manual, recorded), verified reviews, replies, moderation
7. Owner reporting + CSV, customer history
8. CMS: banners, featured collections, FAQs, policy pages, store settings
9. Hardening, notifications/shipping adapters + outbox, Dockerfile, README
10. Security review, fix, gap pass
