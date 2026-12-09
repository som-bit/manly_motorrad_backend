# API request tracing and logs

## Run the local API

From the backend directory on this Mac:

```zsh
export PATH="/usr/local/bin:$PATH"
npm ci
MANLY_DEBUG=1 ENABLE_SWAGGER=1 npm run account:demo
```

Open [Swagger](http://127.0.0.1:8002/api/docs) for the storefront-facing API contract or download the [OpenAPI JSON](http://127.0.0.1:8002/api/docs/openapi.json). The UI serves installed assets locally and is read-only. Account, catalog, publishing, store settings and health endpoints are covered. See the existing API guides in this directory for validation rules and examples.

The demo runs a fresh disposable MongoDB instance. It sets development mode and is only for local review. Restarting it recreates its seed data.

## Follow one action

1. With tracing enabled in both terminals, open the storefront and sign in or publish a synthetic product.
2. In DevTools → Network, find the API response and copy its `X-Request-Id`.
3. Search both terminals for the ID. For an owner publish, the storefront traces the session check and the publish with the same ID. Express records auth, MongoDB operation dispatch, publishing and HTTP completion.
4. The following guest reads are separate requests with separate IDs.

| Event | What it tells you |
| --- | --- |
| `http.completed` | Express finished a response. The record includes method, route template, status and duration. |
| `http.aborted` | The connection closed before the response finished. |
| `auth.session_accepted`, `auth.session_denied` | Express evaluated the session for a guarded route. An unauthenticated `GET /api/users/me` returns 401 by design. |
| `auth.owner_access_denied` | A signed-in customer reached an owner-only API handler. Next.js can also reject the action before forwarding it. |
| `db.operation` | Mongoose dispatched an operation. Collection and method are logged. This event does not attest to write success. |
| `catalog.product_published` | Express saved the published product. The expected HTTP result is 201. |
| `db.connected`, `db.disconnected`, `db.reconnected` | Database connection transitions. A disconnect is also expected when deliberately stopping the process. |
| `db.connect_failed`, `http.unhandled_error` | Diagnostics by error type. Compare with the request ID and the readiness result. |

Express echoes a valid UUID request ID or generates one. An ID is for correlation only. Local server logs default to aligned text. For example, an owner publish can show:

```text
14:06:12.380Z  DEBUG  DB    products.insertOne  req=8626b1ae-e177-4c91-898a-8727a80934fe
14:06:12.381Z  INFO   catalog.product_published  req=8626b1ae-e177-4c91-898a-8727a80934fe
14:06:12.382Z  DEBUG  HTTP  POST /api/products/publish → 201  82 ms  req=8626b1ae-e177-4c91-898a-8727a80934fe
```

The `Z` suffix indicates UTC. Set `MANLY_LOG_FORMAT=json` for full local JSON, including uncorrelated MongoDB startup operations. Production always emits JSON for operational events, warnings and errors and suppresses the custom debug output. Custom logs omit raw paths, queries, bodies, cookies, email addresses, credentials, MongoDB URIs and query arguments. Framework and platform logging settings are independent of these custom logs.

## Release and staging

- Start a real deployment with `NODE_ENV=production npm start` and a persistent MongoDB connection. Production suppresses debug events and Swagger even if the debug flags were set. It preserves operational info, warnings, failures and the publish event on stdout/stderr.
- Keep `MONGODB_URL` and `MONGODB_DB_NAME=manly_motorrad_staging` in backend-only local environment or hosting secrets. Use a database user scoped to staging. The Next.js environment holds the API origins and storefront mode.
- `/healthz` checks the HTTP process. `/readyz` checks MongoDB ping. On staging, verify readiness before trying registration or publishing. Connect the backend from a permitted network and configure the storefront origin for account mutations.
- After API hosting is in place, send stdout/stderr to the host's log collector and search by service, event, level and request ID. Use Atlas for database metrics. The application-side MongoDB events in this guide are separate from Atlas server logs.
- Local backend verification uses disposable data with `npm test`. See [development-guide.md](development-guide.md), [auth-api.md](auth-api.md) and [owner-provisioning.md](owner-provisioning.md).
