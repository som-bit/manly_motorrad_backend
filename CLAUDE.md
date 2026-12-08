# CLAUDE.md: Manly Motorrad API

@AGENTS.md

AGENTS.md (imported above) holds the shared agent rules: execution boundaries, reuse list, contracts, log safety, high-risk actions. This file adds commands, architecture and workflow. Do not repeat AGENTS.md content here.

## Stack
Node 22, ESM (`"type": "module"`), Express 4, Mongoose 8 (MongoDB Atlas), Razorpay, Multer + Sharp, Nodemailer, `node:test` + `mongodb-memory-server`. Dev server: `http://127.0.0.1:8004`, Swagger at `/api/docs` when `ENABLE_SWAGGER=1`. PR base: `main`.

## Commands
```bash
npm run dev                          # watch mode
npm test                             # all tests (tests/*.test.js)
node --test tests/checkout-orders.test.js   # one file: run this while iterating
node --test --test-name-pattern="refund" tests/custom-orders.test.js
npm run arch                         # layer rules (dependency-cruiser); must exit 0
node --check src/path/file.js        # quick syntax check
npx prettier --check <file>          # check only; see Style
```
Run the one relevant test file while iterating. Run `npm test` and `npm run arch` once before saying a task is done.

## Architecture (3 layers, one direction)
```
routes  ->  controllers  ->  services  ->  models
(wiring)    (HTTP only)      (business)    (schema + data)
```
- **routes/** (`src/routes/`): path, method, middleware chain, controller. No logic. Every router uses `{ caseSensitive: true }` and is mounted through `mountApi` in `src/app.js`.
- **controllers/** (`src/controllers/`): read `req`, validate input with `src/utils/request-validation.js`, call one service, send `ApiResponse` / throw `ApiError`. Wrap in `asyncHandler`. No Mongoose queries, no Razorpay calls, no business rules.
- **services/** (`src/services/<domain>/`): all business rules, DB queries, transactions, payment and mail calls. Plain async functions; no `req`/`res`. Throw `ApiError` for expected failures.
- **models/** (`src/models/<name>.model.js`): schema, indexes, enums, small instance helpers. No HTTP, no cross-model workflows.
- **utils/**: pure helpers only (validation, projections, cursor paging, logger).

### Layer rules in practice
`npm run arch` fails on any import that breaks the arrows above, and `tests/architecture.test.js` adds two checks. Read `docs/architecture.md` before adding a domain, provider or lifecycle.
- **Lifecycles:** every status change goes through the domain's `*.state.js` table (`defineLifecycle` in `src/services/lifecycle.js`). Add a transition to the table, never a `$set` of a status elsewhere.
- **Providers:** Razorpay, mail and shipping sit behind `src/services/<domain>/providers/`, chosen in `src/container.js`. Services call `paymentGateway()` and its named methods, never the Razorpay client.
- **Config:** read settings through `config()` from `src/config.js`, the only reader of `process.env`.
- **Enums for validation:** a controller imports enums through its domain service (services re-export them), not from `src/models/`.

## Folder map
```
src/app.js            express app, security headers, CORS, mountApi
src/config.js         settings from the environment (config(), startupConfig())
src/container.js      provider choice: payments, shipping, mailer
src/index.js          boot (db connect + listen)
src/routes/           routers (some in *_routes/ subfolders)
src/controllers/      HTTP handlers (some in *_controllers/ subfolders)
src/services/         business logic, one folder per domain; lifecycle.js (state-machine template)
src/models/           Mongoose schemas
src/middlewares/      auth, CSRF/browser-security, api-gate, request-tracing
src/utils/            pure helpers: ApiError, ApiResponse, asyncHandler, logger, validation, projections, cookies
tests/                *.test.js, helpers/ (razorpay-fake, catalog-fixtures)
docs/openapi.json     API contract: update with every route/schema change
scripts/              owner provisioning, catalog import, demos
```
New files: kebab-case, suffix by layer (`custom-order.service.js`, `owner-orders.controller.js`, `custom-orders.routes.js`). Older snake_case folders stay; don't rename them in feature work.

## Coding rules
- Small functions, early returns, no dead code, no commented-out code, no `console.log` (use `log()`).
- Validate every input at the controller edge; whitelist fields, never spread `req.body` into a model.
- Money is integer paise (`amountPaise`); never floats. Status values come from model enums, not string literals.
- Multi-document writes that must succeed together use a Mongoose session/transaction in the service.
- Razorpay: verify signatures and webhooks server-side; treat webhooks as idempotent (`payment-event.model.js`).
- Prefer `.lean()` + explicit `.select()` projections for reads; add an index when you add a new query filter.
- Errors: `throw new ApiError(status, message)`; the global handler shapes the response. No stack traces to clients.

## Style
Match the surrounding file: ESM imports with `.js` extension, single quotes, 4-space indent. The `.prettierrc` (double quotes, 2 spaces) does not match the code, so never run `prettier --write` on whole files or folders; it rewrites every line.

## Security
- Secrets only in `.env*` (all gitignored). Never read, print, commit or paste `.env`, `.env.atlas.local` or their values.
- Never log or return PII, tokens, cookies or bodies (full list in AGENTS.md).
- Every owner route: `authenticate` + `authorize()` (owner writes add `browserMutation`, see `owner-dashboard.routes.js`). Every customer mutation: `requireCustomer` + `browserMutation` (CSRF). Check ownership in the service and return 404, not 403, for other users' records.
- Rate-limit auth, payment and enquiry endpoints.

## Testing
- Every new endpoint or service gets tests in `tests/<domain>.test.js` using `MongoMemoryServer` and `tests/helpers/razorpay-fake.js`. Never a real or Atlas URI, never real Razorpay keys.
- Cover: happy path, 400 validation, 401 guest, 403 wrong role, 403 missing CSRF, 404 not-owned, `X-Request-Id` echo.
- Bug fix = failing test first, then the fix.
- `tests/openapi.test.js` checks the spec; keep `docs/openapi.json` in sync.

## Git
- Work on a feature branch (`feat/...`, `fix/...`), never directly on `main`. Create branches, commit or push only when the user says so.
- Small, focused commits; conventional messages (`feat(orders): add owner refund endpoint`).
- Never commit `.env*`, `node_modules/`, generated images or screenshots. Run `git status` and read the diff before committing.

## How to work
1. Big change (new feature, more than ~3 files, schema change): use plan mode first, list the files you will touch per layer, wait for approval.
2. Read the existing route, controller and test for the same domain before writing new code; copy their patterns.
3. Keep diffs small and in scope. No drive-by refactors or reformatting.
4. Order of work for an endpoint: model -> service -> controller -> route -> openapi.json -> test.
5. Finish with: relevant tests pass, `npm test` passes, short summary of what changed and what is not done.
