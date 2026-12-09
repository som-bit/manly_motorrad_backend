# Manly Motorrad API

This is the Express and Mongoose API for Manly Motorrad’s carbon-fibre motorcycle parts. The PR base is `main`. The Next.js storefront (`manly-motorrad`) lives in a separate repository.

## How to work

- **Respect tool and execution boundaries:** Follow the task prompt’s execution rules first. When a task specifies file-reading and editing only, do not run shell commands, installs, tests, local servers, API requests, or Git commands—I will run them.
- **Stay code-only by default:** Put work in source files, `docs/openapi.json` (when routes or schemas change), and focused test code under `tests/`. Do not create standalone docs, plan files, or prose handoffs unless asked.
- **Preserve existing work:** Do not overwrite unrelated edits, untracked files, or existing routes. Do not create/switch branches, commit, push, or open PRs without explicit approval.
- **Reuse existing patterns:** Build on existing routers (`src/routes/`), auth and CSRF guards (`authenticate`, `requireCustomer`, `authorize`, `browserMutation`, `jsonBody`, `rateLimit`), validation helpers (`src/utils/request-validation.js`, `src/utils/customer-validation.js`), envelopes (`ApiResponse`, `ApiError`), and structured tracing (`src/middlewares/request-tracing.js`, `src/utils/logger.js`).
- **Keep contracts strict:** Match the exact endpoint paths, status codes, headers (`Cache-Control: no-store`, `X-Request-Id`), and JSON shapes specified for storefront compatibility. Ask before breaking an existing contract or changing role permissions beyond the task scope.
- **Keep tests disposable and isolated:** Confine all test fixtures and writes to `MongoMemoryServer` disposable databases under `tests/*.test.js`, never real or Atlas URIs, and restore any `process.env` changes in `finally` blocks. Cover auth (guest `401`, wrong-role `403`, CSRF `403`), validation (`400`), ownership (`404`), and `X-Request-Id` propagation.
- **Keep logs safe:** Use `log()` in `src/utils/logger.js` with `MANLY_DEBUG=1` for development debug events and suppress debug records in production. Never log PII, user/address IDs, phone numbers, PIN codes, cart contents, cookies, tokens, credentials, DB URLs, raw URLs, or request/response bodies.
- **Ask before high-risk actions:** Never run destructive operations, hosted deployments, migrations, real account provisioning, or external messages without explicit approval. If blocked by permissions or missing requirements, state the exact blocker concisely and complete any independent in-scope edits.
