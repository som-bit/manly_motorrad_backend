# Manly Motorrad API

Express and Mongoose API for Manly Motorrad's carbon-fibre motorcycle parts. The Next.js storefront lives in a separate repository (`manly-motorrad`).

## Setup

1. Node.js 22.23.4 or later (`node -v`).
2. `npm ci`
3. Create `.env` from `.env.example` and fill in your own values. Never commit `.env*` files.

For a local API on MongoDB Atlas, follow [docs/atlas-local-setup.md](docs/atlas-local-setup.md). For a disposable database with seeded accounts, use `npm run account:demo` (see [docs/development-guide.md](docs/development-guide.md)).

## Run

```sh
npm run dev     # watch mode
npm start       # plain start
```

The API listens on `PORT` (default 8000). With `ENABLE_SWAGGER=1` outside production, Swagger UI is at `/api/docs`.

## Test

```sh
npm test                                   # all tests
node --test tests/checkout-orders.test.js  # one file
```

Tests run against a disposable in-memory MongoDB (`mongodb-memory-server`); the first run downloads a MongoDB binary.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` / `npm start` | Start the API (watch mode / plain). |
| `npm test` | Run every `tests/*.test.js`. |
| `npm run openapi:build` | Merge `scripts/openapi/fragments` into `docs/openapi.json`. |
| `npm run account:demo` | Disposable API with seeded accounts and catalogue. |
| `npm run catalog:demo` | Disposable catalogue demo. |
| `npm run catalog:import` | Import catalogue entries into the configured database. |
| `npm run owner:provision` | Grant owner access to one account ([docs/owner-provisioning.md](docs/owner-provisioning.md)). |
| `npm run owner:provision:staging` | Same, for the `staging-owner` account on Atlas staging, using `.env.atlas.local` ([docs/owner-workshop.md](docs/owner-workshop.md)). |

## Docs

- API contract: [docs/openapi.json](docs/openapi.json)
- [Development guide](docs/development-guide.md) and [decisions](docs/decisions.md)
- API references: [auth](docs/auth-api.md), [catalogue](docs/catalog-api.md), [catalogue publishing](docs/catalog-publish-api.md), [customer features](docs/customer-features-api.md), [owner dashboard](docs/owner-dashboard.md), [store settings](docs/store-settings-api.md)
- [Request tracing](docs/request-tracing.md)
- Agent and contributor rules: [AGENTS.md](AGENTS.md), [CLAUDE.md](CLAUDE.md)
