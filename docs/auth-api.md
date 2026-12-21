# Milestone 2 frontend contract

This is the browser contract for customer accounts and owner access. Public
catalogue behavior remains exactly as documented in `catalog-api.md`, including
nullable categories and HTTP 400 for malformed filters.

The account form and nested customer endpoint contracts are documented in
[Customer account, shopping, and reviews](customer-features-api.md).

## Same-origin setup: local and production

Local browser origin: `http://localhost:3000` (Next.js storefront).
Local private API upstream: `http://127.0.0.1:8000`.
Use `localhost` consistently in the browser; do not alternate with `127.0.0.1`.

API environment:

```dotenv
STOREFRONT_ORIGINS=http://localhost:3000
PASSWORD_RESET_URL=http://localhost:3000/reset-password
AUTH_MAIL_MODE=local
```

Frontend server-only environment:

```dotenv
API_UPSTREAM_ORIGIN=http://127.0.0.1:8000
```

In production, use the public HTTPS storefront origin in `STOREFRONT_ORIGINS`,
an HTTPS storefront reset URL, and a private upstream URL for
`API_UPSTREAM_ORIGIN`. Set `NODE_ENV=production`. Never expose the upstream as a
`NEXT_PUBLIC_*` browser auth URL. The same Next.js proxy arrangement runs locally
and in production. Real mail uses the environment-configured SMTP adapter and MongoDB worker described
below; local mail is disabled in production. No real deployment domain is assumed by this document.

The browser uses relative `/api/users/*`, `/api/products/*`,
`/api/categories/*` and `/api/store-settings` URLs. The storefront proxy must:

- Forward the request method, body and Content-Type.
- Forward incoming Cookie, Origin and X-Requested-With unchanged. Never invent
  an approved Origin or add a missing custom header on behalf of browser calls.
- Return upstream status and body unchanged. Preserve Cache-Control: no-store.
- Forward every Set-Cookie header separately, including expiry/clearing cookies.
  Never combine them with commas or add/rewrite Domain.
- Disable caching and automatic redirect following. Do not expose an arbitrary
  upstream URL parameter. Preserve multipart bodies for owner product uploads.

A copy-ready App Router auth proxy (`app/api/users/[...path]/route.ts`):

```ts
import { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';
const customerPath = /^(?:me\/(?:addresses(?:\/[a-fA-F0-9]{24}(?:\/default)?)?|(?:wishlist|cart)(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)?|reviews\/[a-z0-9]+(?:-[a-z0-9]+)*))$/;
const allowed = new Set([
  'register', 'login', 'logout', 'me', 'forgot-password', 'reset-password', 'change-password'
]);

async function forward(request: NextRequest) {
  const endpoint = request.nextUrl.pathname.slice('/api/users/'.length);
  if (!allowed.has(endpoint) && !customerPath.test(endpoint)) return new Response(null, { status: 404 });
  const headers = new Headers();
  for (const name of ['content-type', 'cookie', 'origin', 'x-requested-with', 'x-request-id']) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  try {
    const upstream = await fetch(
      new URL(request.nextUrl.pathname + request.nextUrl.search,
        process.env.API_UPSTREAM_ORIGIN!),
      {
        method: request.method,
        headers,
        body: ['GET', 'HEAD'].includes(request.method)
          ? undefined : await request.arrayBuffer(),
        cache: 'no-store',
        redirect: 'manual'
      }
    );
    const outgoing = new Headers({ 'Cache-Control': 'no-store' });
    for (const name of ['content-type', 'retry-after', 'x-request-id']) {
      const value = upstream.headers.get(name);
      if (value !== null) outgoing.set(name, value);
    }
    for (const cookie of upstream.headers.getSetCookie()) {
      outgoing.append('Set-Cookie', cookie);
    }
    return new Response(upstream.body, {
      status: upstream.status, headers: outgoing
    });
  } catch {
    return Response.json({ success: false,
      message: 'Authentication service unavailable', errors: [] },
      { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
export { forward as GET, forward as POST, forward as PATCH, forward as PUT, forward as DELETE };
```

Use equivalent fixed-path forwarding for owner product/category routes. The
example assumes Node runtime with `Headers.getSetCookie()` support. It is a
frontend handoff example, not a change to the frontend repository.

The API validates mutation Origin against the comma-separated
`STOREFRONT_ORIGINS` allowlist, without wildcard matching. It does not use Host or
X-Forwarded-Host to infer a trusted browser origin. Auth/protected-route CORS is restricted to the same
allowlist. Public catalogue CORS retains its existing CORS_ORIGIN configuration (now a comma list; unset in production means the same allowlist, never `*`)
independently. Reads require no Origin/CSRF header.

All mutations require `X-Requested-With: manly-storefront`. Requests with fields
also require `Content-Type: application/json`. Logout may have no body and no
Content-Type. Product uploads keep their multipart Content-Type.

```ts
await fetch('/api/users/login', {
  method: 'POST',
  credentials: 'include',
  headers: {
    'Content-Type': 'application/json',
    'X-Requested-With': 'manly-storefront'
  },
  body: JSON.stringify({ loginField: 'rider@example.com', password })
});
```

## Session and public user

Cookie `manly_session`: host-only (no Domain), HttpOnly, SameSite=Lax, Path=/,
seven-day absolute lifetime; Secure in production and non-Secure for local HTTP.
The browser associates the proxied Set-Cookie with the storefront host. The API
stores a SHA-256 hash of a random 256-bit session secret, never the raw secret.
A database lookup verifies expiry, account existence, current role and password
reset version. Login/registration replace the current browser session; other
browser sessions remain until logout, reset or expiry. No JWT, refresh endpoint,
localStorage token, or auth token in JSON. Existing JWTs are no longer accepted.

The exact public user shape is:

```json
{
  "id": "507f1f77bcf86cd799439011",
  "username": "rider",
  "fullname": "Example Rider",
  "email": "rider@example.com",
  "phone": null,
  "address": null,
  "avatar": null,
  "role": "customer"
}
```

Optional strings are string or null. Role is customer or owner. User IDs remain
unchanged. Public user responses exclude password hashes, stored refresh tokens,
reset tokens, internal auth versions, orders and raw MongoDB documents.

Success uses exactly:

```json
{
  "statusCode": 200,
  "data": { "user": { "id": "507f1f77bcf86cd799439011", "username": "rider", "fullname": "Example Rider", "email": "rider@example.com", "phone": null, "address": null, "avatar": null, "role": "customer" } },
  "message": "Login successful",
  "success": true
}
```

The statusCode matches HTTP status. Logout/recovery successes have `data: null`.
Errors have no data or statusCode:

```json
{"success":false,"message":"Authentication required","errors":[]}
```

Validation errors:

```json
{"success":false,"message":"Invalid request","errors":[{"field":"email","message":"Must be a valid email address"}]}
```

All auth responses and protected-route responses use Cache-Control: no-store.

## Endpoints

| Method/path | Request | Success status / data / message | Endpoint errors |
| --- | --- | --- | --- |
| POST /api/users/register | Required username, fullname, email, password; optional phone, address | 201 / {user} / User created successfully; sets session cookie | 400 validation; 409 Username or email already exists |
| POST /api/users/login | Required loginField (username or email), password | 200 / {user} / Login successful; sets fresh session cookie | 400 validation; 401 Invalid username or password |
| POST /api/users/logout | No body or empty JSON object | 200 / null / Logout successful; revokes current session and clears cookie | Idempotent for missing/expired session |
| GET /api/users/me | No body | 200 / {user} / Current user retrieved successfully | 401 Authentication required |
| PATCH /api/users/me | Legacy partial update, or accountDetails: true with required fullname and Indian mobile | 200 / {user} / Profile updated successfully | 400 validation; 401 Authentication required |
| POST /api/users/forgot-password | Required email | 202 / null / If an account exists, password reset instructions will be sent | 400 validation; 503 Password recovery is temporarily unavailable |
| POST /api/users/reset-password | Required token, password | 200 / null / Password reset successful; clears cookie and revokes all account sessions; sign in again | 400 Invalid or expired reset token, or validation; 503 Password recovery is temporarily unavailable |

Unknown fields (including role/isAdmin/token fields on signup/profile) are
rejected with 400 Invalid request and a field error, Unsupported field. Signup
always creates a customer. Username and email are trimmed and lowercased;
username is 1–100 characters, fullname 1–200, email at most 254 with valid email
syntax. Phone is at most 40 characters, address at most 1000. Optional phone and
address accept null to clear. Profile cannot change username, email, avatar,
password or permissions in this milestone. All fields must have the declared
string/null types; objects, arrays and query operators are rejected.

New passwords are never trimmed and require at least eight Unicode code points
and at most 72 UTF-8 bytes. Login checks the existing stored bcrypt hash, without
rehashing or migrating it. Existing users retain their IDs and hashes. Empty
required fields return a field error Required nonempty string.

Common errors (all errors: [] unless validation):

| Status | Exact message / meaning |
| --- | --- |
| 400 | Invalid JSON — malformed JSON body |
| 401 | Authentication required — missing, malformed, expired or revoked cookie, deleted account, or password-reset session version mismatch |
| 401 | Invalid username or password — login account missing or password incorrect; same response |
| 403 | Request origin is not allowed — mutation Origin absent/unapproved |
| 403 | Required request header is missing — mutation custom header absent/wrong |
| 403 | You do not have permission to perform this action — valid customer session on owner-only route |
| 413 | Request body is too large — JSON body exceeds 16 KB |
| 415 | Content-Type must be application/json — auth request with fields uses another format |
| 429 | Too many requests — rate limit; Retry-After response header |
| 500 | Internal server error — unexpected database/server error |
| 502 | Authentication service unavailable — storefront proxy cannot reach API (proxy-generated) |
| 503 | Password recovery is temporarily unavailable — recovery not configured or queue unavailable, for known and unknown emails alike |

Mutation Origin/header validation precedes authentication. Thus a bare POST to
an owner route without Origin returns 403; the same POST with valid Origin and
custom header but no session returns 401. GET /api/users/me without a session
always returns 401. Malformed JSON is rejected by the body parser before routing.
For PATCH /me, authentication precedes endpoint field validation.

All protected legacy routes now use sessions. Owner-only: GET /api/products/all,
POST /api/products/create, DELETE /api/products/delete/:id,
POST /api/categories/create, DELETE /api/categories/delete/:id. Owner authorization
is enforced by the API even when someone bypasses the storefront. Public
/api/catalog/products and /api/catalog/products/:slug stay guest-readable.

Rate limits are per source IP, fixed windows shared in MongoDB: register 5/hour,
login 10/15 minutes, forgot-password 5/hour, reset-password 10/15 minutes. JSON
field-validation failures consume attempts; invalid Origin/header requests do
not. Configure TRUST_PROXY only for known proxy hops/addresses and sanitize
forwarded IPs at the trusted edge. The example proxy does not forward untrusted
X-Forwarded-For; without trusted client-IP plumbing, browsers behind it share a
rate-limit bucket. This must be configured for the hosting topology before launch.

## Frontend session checks and /admin

Browser startup/reload: GET /api/users/me with credentials: include and no-store.
200 supplies authoritative user/role. 401 means signed out. A network or 5xx
failure means the session could not be checked; show retry/service error.

A Next.js server check must explicitly forward the incoming cookie. Server fetch
credentials: include does not copy the browser request cookie automatically.
Example server-only helper, called from /admin and each sensitive server action:

```ts
import 'server-only';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

export async function requireOwner() {
  const jar = await cookies();
  const session = jar.get('manly_session');
  const response = await fetch(
    new URL('/api/users/me', process.env.API_UPSTREAM_ORIGIN!), {
      headers: session ? { Cookie: `manly_session=${session.value}` } : {},
      cache: 'no-store', redirect: 'manual'
    }
  );
  if (response.status === 401) redirect('/login?next=%2Fadmin');
  if (!response.ok) throw new Error('Authentication service unavailable');
  const body = await response.json();
  if (body.data.user.role !== 'owner') return null;
  return body.data.user;
}
```

Render an access-denied state (or use the app's supported forbidden response)
when this helper returns null; never render owner data. A layout check alone is
insufficient for server actions: authorize every action/data entry point and
let the API repeat authorization. Do not cache user checks across requests or
forward API Set-Cookie from a Server Component; cookie writes belong in the
browser proxy Route Handler. Clear stale browser state on 401. Never redirect
5xx/network failures to login as if they were invalid credentials.

Next.js references: [cookies](https://nextjs.org/docs/app/api-reference/functions/cookies),
[authentication](https://nextjs.org/docs/app/guides/authentication).

## Recovery delivery boundary

A reset request queues a reset link with a 30-minute, random, single-use token.
Only its hash is stored on the user; durable delivery jobs encrypt the link with
AES-256-GCM. A new request replaces the old token. The link uses
`/reset-password#token=...` so the token is not sent in normal HTTP request URLs.
Frontend reads the fragment client-side, removes it from history, keeps the token
in memory and submits it as JSON. Do not send it to analytics or put it in logs.
Successful reset atomically consumes the token, changes the password, increments
the session version and deletes all sessions. Reusing or racing a consumed token
returns 400. Reset does not automatically log in.

The local adapter is an explicitly enabled, bounded in-memory outbox in
app.locals.recoveryMailer.messages, with no public mailbox endpoint and no token
logging. Automated tests inspect it in process. Restart discards it. Synthetic
jobs for nonexistent accounts have deliver=false; no mail should be delivered.
This does not send email or provide a cross-process manual inbox.

SMTP delivery is now implemented through the same
`app.locals.recoveryMailer.sendPasswordReset({to,url,deliver})` interface. Set
`AUTH_MAIL_MODE=smtp` with the server-only environment below. API startup creates
queue indexes and starts a single-flight poller; multiple API processes may poll
because each job is atomically leased in MongoDB. API requests await durable
queue insertion for both known and unknown accounts. SMTP unavailability after
acceptance does not change the 202 response. Queue insertion failure still returns
the same 503 for known/unknown addresses. No SMTP delivery is claimed by acceptance.

```dotenv
AUTH_MAIL_MODE=smtp
PASSWORD_RESET_URL=https://your-storefront.example/reset-password
SMTP_HOST=smtp.your-provider.example
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=server-only-provider-user
SMTP_PASSWORD=server-only-provider-secret
SMTP_FROM=Manly Motorrad <no-reply@your-verified-domain.example>
AUTH_MAIL_ENCRYPTION_KEY=replace-with-64-random-hex-characters
```

Generate a 32-byte random key, keep it in server secret storage, and use the same key
on all API workers. Keep it stable through process restarts; rotating it before the
queue drains makes old jobs unreadable. Recipient, full reset URL and deliver flag
are encrypted together using a fresh nonce and authenticated AES-256-GCM. The
user's token hash remains separate. No raw link, token or provider error is logged
or stored in job metadata. Disable request-body logging and SMTP traffic logging
at the hosting/provider boundary too.

Production SMTP requires TLS: implicit TLS for SMTP_SECURE=true (typically 465),
otherwise mandatory STARTTLS (typically 587), with certificate validation. SMTP_USER
and SMTP_PASSWORD must be supplied together; omit both for a trusted relay. Local
SMTP sinks can use unauthenticated loopback SMTP without TLS in nonproduction.
Transport uses bounded connection/greeting/socket timeouts and disables debug logs.
See [Nodemailer SMTP options](https://nodemailer.com/smtp).

Jobs expire after 30 minutes (MongoDB TTL). Workers suppress deliver=false jobs
without SMTP and discard expired/replaced/consumed links by checking the current
user token hash. Jobs retry at most five claims with delays of 1, 2, 4 and 8 seconds;
the atomic lease is 120 seconds and permits restart recovery. Attempts include
crashed claims. Terminal jobs remove the encrypted payload immediately; abandoned
final claims are scrubbed when their lease expires. Queue errors are logged only
as a fixed message. Inspect job state/attempts for operations, never payloads.

SMTP is at-least-once across a crash after provider acceptance and before job
acknowledgement; a duplicate can occur and uses the same Message-ID. The token
remains single-use. The API process must remain running for delivery. A new
password change/reset invalidates old links even if already emailed. Delivery
failure does not restore or extend a token.

Staging still requires provider credentials, verified sender/domain, correct HTTPS
reset page and storefront allowlist, stable encryption key, durable MongoDB storage,
trusted proxy/IP configuration, and provider delivery/bounce checks. No hosted
migration or provider account provisioning was performed. AUTH_MAIL_MODE=local is
still explicitly available for disposable verification and remains forbidden in
production; it retains only its bounded in-process synthetic outbox. Recovery stays
disabled without a valid reset URL and adapter.

## Caller audit

Searches covered backend source, tests, docs/scripts and adjacent project trees
Projects/manly-motorrad and Projects/codex-learning, excluding dependencies,
build output and secrets. Only the catalogue test was found constructing bearer
JWT requests. No known external caller of bearer auth or /api/products/all was
found. Deployment traffic and separately held clients were not available for
inspection. The test now uses real sessions. Existing JWT consumers, if later
identified, must migrate to this contract before deployment.

## Signed-in password change

POST `/api/users/change-password`, customer or owner, caller's own account only.
Same-origin proxy must allow `change-password`; forward all clearing Set-Cookie headers.
Send credentials: include, JSON Content-Type, allowed Origin and
`X-Requested-With: manly-storefront` as for other mutations.

Exact payload (neither field nullable):
```json
{"currentPassword":"old-password","password":"new-password"}
```
New password uses existing 8-code-point / 72-UTF-8-byte validation, without trimming.
Current password is a required nonempty string, max 72 UTF-8 bytes. Unknown fields
(including user IDs, email or role) are rejected. Rate limit: 10/15 minutes per IP.

Success HTTP 200:
```json
{"statusCode":200,"data":null,"message":"Password changed successfully","success":true}
```
Success invalidates all account sessions and outstanding reset links, clears legacy
refresh credentials and expires `manly_session` with the existing host-only cookie
attributes (HttpOnly, Path=/, SameSite=Lax, Secure in production). No new session is
created. Clear frontend user state and require a fresh login, including for the owner.
Replayed old cookies receive 401. Settings writes do not log out the owner.

Incorrect current password HTTP 401 (existing session remains usable):
```json
{"success":false,"message":"Current password is incorrect","errors":[]}
```
Guest/expired session HTTP 401 `Authentication required`; the session cookie is cleared.
Validation HTTP 400, for example:
```json
{"success":false,"message":"Invalid request","errors":[{"field":"password","message":"Must contain at least 8 characters and at most 72 UTF-8 bytes"}]}
```
Other Origin/header/content-type/rate-limit errors match the existing common table.
See [store settings](store-settings-api.md) for the separate public/owner settings contract.
