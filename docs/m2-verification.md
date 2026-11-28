# Milestone 2 review handoff

Branch: `feat/m2-customer-owner-auth`, created from the existing dirty
`feat/m1-public-catalog` worktree. No commit, push, PR, live database access,
production migration, owner provisioning against a real database, or real email
send was performed.

Frontend handoff: [auth-api.md](auth-api.md). It includes all endpoint paths,
request fields, response envelopes, status codes, local URLs, the same-origin
proxy, cookie/header forwarding, Next.js /admin session checks, exact 401/403
ordering, and email delivery boundaries.

Private operator instructions: [owner-provisioning.md](owner-provisioning.md).
Do not forward that runbook as part of the frontend contract.

## Milestone 2 changed files

Modified:

- package.json — combined test command, auth test and private provisioning scripts.
- src/app.js — local mail adapter bootstrap, auth CORS policy, sanitized error
  handling, malformed JSON/body-size errors; preserves M1 catalogue routing/CORS.
- src/controllers/user_controllers/user.controllers.js — registration, login,
  logout, current user, profile and password recovery; explicit public user shape.
- src/controllers/product_controllers/product.controllers.js — correct
  ApiResponse arguments/statuses and throw ApiError instead of returning it;
  accepts legitimate zero/false values in required-field checks.
- src/controllers/categories_controller/categories.controller.js — correct
  ApiResponse arguments/statuses and throw ApiError instead of returning it.
- src/middlewares/authentication_middleware/authentication.middleware.js —
  hashed session lookup and current database account/role/version enforcement.
- src/models/user.model.js — private session/reset version fields, hidden legacy
  refresh token, no trimming of new passwords, removal of unused JWT generation.
- src/routes/user_routes/user.routes.js — all seven auth endpoints and guards.
- src/routes/product_routes/product.routes.js — mutation guards; /all owner-only.
- src/routes/categories_routes/categories.routes.js — mutation guards.
- tests/catalog.test.js — real customer-session protection checks, independent
  public CORS regression; existing public catalogue assertions retained.

Added:

- src/models/session.model.js — hashed session secret, user/version, expiry/TTL.
- src/models/auth-rate-limit.model.js — shared fixed-window attempt counters/TTL.
- src/middlewares/authentication_middleware/browser-security.middleware.js —
  Origin/custom-header/content-type checks and shared rate limits.
- src/utils/auth-session.js — explicit public user mapper and cookie lifecycle.
- src/utils/recovery-mail.js — local in-memory outbox and configuration guard.
- scripts/provision-owner.js — private, explicit-database, existing-account
  provisioning; multiple-admin detection before constraint enforcement.
- tests/auth.test.js — real HTTP/proxy/MongoDB auth and provisioning checks.
- docs/auth-api.md — complete copy-ready frontend contract.
- docs/owner-provisioning.md — private operator runbook.
- docs/m2-verification.md — this report.

## Existing Milestone 1 work preserved

package-lock.json and src/models/product.models.js retain their original
pre-task diffs (570 additions/37 deletions, and 68 additions respectively).
Existing catalogue controller/routes, fixture helper, demo script and
catalog-api.md were not edited. M1 changes in package.json and src/app.js were
retained while extending those files for M2. Existing unrelated .DS_Store,
.codex/, .serena/ and AGENTS.md remain untouched. Nothing was staged or discarded.

## Commands and results

Read-only inspection used git status --short --branch, git branch --show-current,
git remote -v, git diff --stat, git diff --numstat, targeted git diff, cat and rg.
Caller searches covered the backend and adjacent Projects/manly-motorrad and
Projects/codex-learning trees, excluding dependencies, builds and secret files.
No external bearer/API-list consumer was found; the catalogue test was the sole
bearer caller. No deployment traffic/client inventory was available.

`git switch -c feat/m2-customer-owner-auth` created the branch after sandbox
approval; the initial sandbox attempt could not write the Git reference.

Syntax checks (all exit 0):

```sh
node --check src/controllers/user_controllers/user.controllers.js
node --check src/controllers/product_controllers/product.controllers.js
node --check tests/auth.test.js
node --check src/app.js
```

`node --version`: v22.13.0.

`npm test` runs `node --test tests/*.test.js`, covering both suites in separate
processes. Initial sandbox execution could not bind loopback sockets. Approved
execution outside the sandbox used MongoMemoryServer disposable databases
`auth_m2_test` and `catalog_m1_test`, ignoring MONGODB_URL and all owner URI
variables. Test APIs/proxy used random loopback ports and were stopped afterward.

The first unrestricted run found four overly broad test assertions (validation
field names and owner-only record __v were mistakenly treated as credential
leaks). Correcting the assertions produced 28/28 passing reported tests. Final
CORS compatibility and additional request-validation coverage produced:

```text
# tests 29
# pass 29
# fail 0
# cancelled 0
# skipped 0
# todo 0
```

This count includes two parent tests: 18 auth subtests and 9 catalogue subtests.
Final run duration was about 3.8 seconds. Auth coverage includes registration,
normalized and concurrent duplicate signup, login and bad credentials, session
rotation, logout/replay, customer denial on every owner route, owner CRUD/error
responses, profile allowlisting, preservation of legacy IDs/hashes, database role
changes, expired/deleted/version-revoked sessions, secret exclusion, CSRF/CORS,
rate limiting, Secure cookie options, recovery replacement/expiry/concurrent
single-use/reset/session revocation, unavailable delivery, single-owner
provisioning/idempotency/uniqueness and multiple-admin conflict detection.

Final `git diff --check`: exit 0. Final source search found no ApiResponse(true),
returned ApiError, or old token-generation methods remaining in src.

## What remains outside this verification

The tests exercise an actual local HTTP forwarding proxy, including Cookie,
Set-Cookie, Origin and X-Requested-With, plus a server-side /me fetch with forwarded
cookie. They do not run a Next.js app or browser cookie engine. Frontend Codex must
integrate the supplied proxy/server-check examples and verify them in its own
Next.js version and production hosting environment. No frontend files were edited.

The local mail adapter verifies recovery in process but sends no email. Real
mail requires a provider adapter, durable queue/worker, credentials, verified
sender/domain, configured HTTPS reset page, and delivery/bounce verification.
Recovery returns generic 503 when no supported delivery configuration exists.

Hosting must provide trusted/sanitized client-IP forwarding if per-browser
rate-limit buckets are required. The example forwarding proxy intentionally does
not trust arbitrary incoming X-Forwarded-For; otherwise clients share the proxy's
IP bucket. No production proxy topology was configured here.

The private owner script was verified solely against disposable MongoDB. A later
live multiple-admin conflict requires Suvrangshu's decision before enforcement;
startup does not silently create an owner index or choose/demote accounts.
