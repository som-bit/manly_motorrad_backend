# Launch progress (branch feat/launch-ready)

Read this first when resuming. Decisions live in `docs/decisions.md`.
Spec fragments for new routes live in `scripts/openapi/*.js`; run
`node scripts/openapi/merge.js` to rewrite `docs/openapi.json` from them.

Baseline (2026-12-07): 150/150 tests green. The owner-dashboard test passed in
every run and time zone tried; it was hardened against the IST-midnight race.

## Done
- M1 custom orders: status timeline (owner + customer), owner notes, owner cancel
  with refundDuePaise, list search `q`, audit log model/service (`recordAudit`)

## In progress
- M2 owner inventory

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
