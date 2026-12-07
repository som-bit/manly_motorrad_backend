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
