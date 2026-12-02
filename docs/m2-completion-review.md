# Local Milestones 1 and 2 completion review

Branch: `feat/m2-customer-owner-auth`; base: `main`. Node 22.13.0.
The starting worktree was clean. Existing catalogue and owner publishing source
was preserved. No commit, push, PR, hosted deployment, migration or real account
provisioning was performed.

## Results

- `npm run test:catalog`: 10 passed, 0 failed, disposable MongoDB and real HTTP.
  Malformed slug 400; missing and private slug identical 404; stored stock=0
  made-to-order product remains listed and detail-readable without exposing stock.
  Global facets retain published counts even for an empty filtered result;
  pagination.total is the filtered match count.
- `npm test`: 50 passed, 0 failed. Includes existing account/proxy tests, catalogue
  import, all seven owner multipart publish checks and ten new account/settings/
  recovery checks. Both account roles can change their own password; wrong current
  password and guests are rejected; success clears the cookie, invalidates reset
  links and both current/older sessions. Concurrent changes cannot both succeed.
  A deliberately reinserted old session is rejected by authVersion as well.
- Store settings: defaults, public allowlist, owner partial updates, null clearing,
  guest read-after-write, customer/guest write denial, mutation protections and
  field validation pass.
- Recovery: actual SMTP delivery to a disposable loopback sink, encrypted recipient/
  link storage, fresh-adapter restart recovery, synthetic job suppression, transient
  retries, five-attempt exhaustion, abandoned lease recovery, active-lease exclusion,
  replaced/expired-link suppression and payload erasure pass. Existing tests retain
  generic known/unknown acceptance and unavailable-queue responses, single-use
  reset races and the bounded disposable adapter. No public mailbox endpoint added.
- `npm audit --omit=dev`: 0 vulnerabilities. Added production dependency:
  nodemailer ^10.6.1, installed/locked 10.6.1.
- `git diff --check`: passed.
- Live disposable API smoke check passed on port 8002: readiness, catalogue status
  semantics/facets, owner settings/public read, recovery acceptance, password change,
  old-cookie rejection and fresh login.

## Running review fixture

API: `http://127.0.0.1:8002`; health `/healthz`; database readiness `/readyz`.
Started with `npm run account:demo`. It creates its own memory MongoDB and never
loads real database credentials. Existing service on port 8000 was left untouched.
Restart recreates the synthetic data. REVIEW_API_PORT may override port 8002;
REVIEW_STOREFRONT_ORIGINS may override the allowlist.

Browser origins allowed: `http://localhost:3000`, `http://localhost:3013`.
Set frontend server-only API_UPSTREAM_ORIGIN and CATALOG_API_BASE_URL to
`http://127.0.0.1:8002`; use CATALOG_MODE=api.

Disposable credentials:

| Role | loginField | Password |
| --- | --- | --- |
| Owner | review-owner | Review-owner-2026 |
| Customer | review-customer | Review-customer-2026 |

The smoke check saved display name `Manly Motorrad Local Review`. Contacts default
to null. The local recovery adapter is enabled; its bounded inbox is in-process,
without real mail or an HTTP inbox. Real SMTP was tested separately in the test sink.
Owner publishing remains available. Password-changing these fixture users requires
using the new password afterward or restarting the disposable fixture.

## Frontend handoff

[Authentication/password-change contract](auth-api.md#signed-in-password-change)
and [store-settings contract](store-settings-api.md) contain exact paths, payloads,
nullable fields, status/error examples and cookie behavior. Both contracts and
catalogue semantics were sent to the frontend task; the frontend acknowledged.
The running API address and disposable accounts were also sent. Catalogue rendering
and new frontend forms/proxy wiring remain frontend work.

## Changed paths

- `src/controllers/user_controllers/user.controllers.js`: password change and shared
  atomic password replacement/session revocation.
- `src/routes/user_routes/user.routes.js`: protected/rate-limited change-password route.
- `src/utils/request-validation.js`: extracted existing validation, shared with settings.
- `src/models/store-settings.model.js`, `src/controllers/store-settings.controller.js`,
  `src/routes/store-settings.routes.js`: single-store defaults, serialization/read/update.
- `src/models/recovery-job.model.js`, `src/utils/recovery-delivery.js`: encrypted
  durable SMTP queue, bounded retries, leases and environment transport.
- `src/app.js`, `src/index.js`: settings/adapter routing and worker startup/shutdown.
- `scripts/account-demo.js`, `package.json`, `package-lock.json`: disposable review
  command and SMTP dependency.
- `tests/account-settings-recovery.test.js`: account/settings/SMTP integration coverage.
- `docs/auth-api.md`, `docs/store-settings-api.md`, `docs/m2-completion-review.md`:
  frontend, delivery operations and review handoffs.

## Outstanding staging inputs

Supply durable MongoDB storage/index creation permissions, SMTP host/port and provider
credentials or approved relay, verified sender/domain, stable 32-byte encryption key
as 64 hex characters, HTTPS PASSWORD_RESET_URL, storefront origin allowlist and
trusted-proxy/IP settings. Verify real provider delivery, bounces and spam placement.
No real email was sent. SMTP is at-least-once across a crash after acceptance and
before acknowledgement; duplicate mail can occur with the same Message-ID. Reset
tokens remain single-use. Queue processing requires a running API process. See
[delivery configuration](auth-api.md#recovery-delivery-boundary) for exact variables.
