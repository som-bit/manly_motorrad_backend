# Dependency and production-startup verification

Verified on 2026-11-28 on `feat/m2-customer-owner-auth`, with Node v22.13.0.
This records the current dependency fixes and 31-test suite; the earlier
m2-verification.md report describes the preceding implementation snapshot.

No application source, dependency manifest or lockfile changes were required by
this verification. All existing working-tree changes were preserved. The only
repository addition in this verification batch is this report. No commit, push,
PR, live database change or real email delivery was performed.

## Installed and locked versions

| Package | Installed | Lockfile |
| --- | --- | --- |
| bcrypt | 6.0.0 | 6.0.0 |
| cloudinary | 2.11.0 | 2.11.0 |
| express | 4.22.3 | 4.22.3 |
| mongoose | 8.24.11 | 8.24.11 |
| jsonwebtoken | 9.0.3 | 9.0.3 |
| proxy-addr | 2.0.8 | 2.0.8 |

`npm ls bcrypt cloudinary express mongoose jsonwebtoken proxy-addr` exited 0.
Every installed version matches its package-lock.json entry; every entry has a
resolved registry URL and integrity field. The five direct dependencies' root
lockfile declarations match package.json. proxy-addr resolves through Express
(the declared ~2.0.7 range resolves to locked 2.0.8).

Lockfile format: version 3. SHA-256 before and after verification:
`59b19d3aca8ecf3ee0605279bdfe581e9e273f5a5e802b32273c9d705d4c7b4a`.
The current lockfile was the baseline and was not regenerated.

## Audit and full test suite

`npm audit --omit=dev --json` exited 0 with vulnerabilities: {}, total findings 0
(info/low/moderate/high/critical all 0). The initial sandbox attempt could not
resolve registry.npmjs.org; the approved registry-enabled run succeeded.

`npm test` (`node --test tests/*.test.js`) exited 0 on Node 22:

```text
# tests 31
# pass 31
# fail 0
# cancelled 0
# skipped 0
# todo 0
```

The total consists of 18 auth subtests, 9 public catalogue subtests, their two
parent tests, and 2 catalogue import tests. Runtime was approximately 4.5 seconds.
MongoMemoryServer supplied disposable databases; no application database URI was
used by the suite.

Verified registration/login, duplicate signup, invalid credentials, exact public
user allowlist, password/refresh-token privacy, customer denial on owner routes,
owner access, private single-owner provisioning, preservation of legacy IDs and
hashes, logout/replay rejection, expiry/deletion/version revocation, profile
allowlisting, CSRF/CORS, production Secure cookie behavior and rate limiting.

Local-adapter recovery verifies generic responses, hashed reset tokens,
replacement, expiry, concurrent single use, password change, revocation of all
sessions, and disabled/unavailable mail behavior. No actual emails were sent.

Catalogue coverage verifies manifest dry-run validation without connecting,
retryable import, conflict rejection, public visibility, stock exclusion from
detail responses, exact list field allowlisting, guest access, nullable/deleted
categories, malformed-filter 400 responses, publication privacy and existing CORS.

## Production entry-point smoke test

Executed `node /tmp/manly-m2-prod-smoke.mjs`, an isolated harness which launches
`node src/index.js` (the same entry point used by npm start) as a child with:

- NODE_ENV=production
- MONGODB_URL pointing only at MongoMemoryServer
- MONGODB_DB_NAME=manly_m2_production_smoke
- STOREFRONT_ORIGINS=http://localhost:3000
- a randomly allocated API port

The smoke process passed all checks:

1. Without an explicit database name, startup exits 1 and reports
   MONGODB_DB_NAME is required in production.
2. With the explicit disposable database name, the actual production entry point
   connects and listens successfully.
3. GET /healthz: 200, {"status":"ok"}, Cache-Control: no-store.
4. GET /readyz: 200, {"status":"ready"}, Cache-Control: no-store.
5. Registration: 201, public customer shape, Secure host-only session cookie;
   an independent database query confirms the account exists in the explicitly
   selected disposable database.
6. Setting AUTH_MAIL_MODE=local does not enable local mail in production;
   password recovery returns the documented generic 503.
7. After MongoDB is stopped, /readyz returns 503 {"status":"unavailable"},
   while /healthz remains 200 {"status":"ok"}.

The temporary production API was http://127.0.0.1:52570. It and its database were
cleaned up after the check; this is not a live frontend integration URL. Production
mode uses Secure cookies, so this HTTP loopback smoke is not a browser-auth test.

## Frontend integration handoff

The [auth contract](auth-api.md) remains unchanged. For a disposable integration
API, the existing demo can be launched locally (ensure the port is free):

```sh
NODE_ENV=development \
PORT=8000 \
STOREFRONT_ORIGINS=http://localhost:3000 \
CORS_ORIGIN=http://localhost:3000 \
AUTH_MAIL_MODE=local \
PASSWORD_RESET_URL=http://localhost:3000/reset-password \
npm run catalog:demo
```

When launched, the disposable API URL is http://127.0.0.1:8000 and the configured
browser origin is http://localhost:3000. Frontend server-only API_UPSTREAM_ORIGIN
points to that API URL; browsers still use relative /api/users/* paths through
the storefront proxy. Use localhost consistently in the browser. This command
was documented, not left running by the verification batch. The demo contains
synthetic products and does not automatically provision an owner. Owner access
must use the private provisioning workflow against the same disposable database.

## Remaining staging work

No failing backend verification or dependency/audit blocker was found. Real
password recovery remains blocked on the provider adapter/queue, credentials,
verified sender and configured HTTPS reset page. Local adapter verification does
not establish real delivery. The actual Next.js proxy, cookie forwarding and
/admin checks still require end-to-end verification under the staging HTTPS
origin. Host-specific trusted client-IP forwarding, explicit staging database
configuration, private owner provisioning and owner-approved catalogue import
remain deployment steps documented in staging-review.md. No staging deployment
was attempted or declared ready by this local verification.

Final `git diff --check`: exit 0. The branch and current changes remain uncommitted
for Suvrangshu's review.
