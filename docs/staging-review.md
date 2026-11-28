# Private owner preview

Use an isolated MongoDB database and set the production API environment before
starting the process. The backend start command is `npm start`.

| Variable | Staging value |
| --- | --- |
| `NODE_ENV` | `production` |
| `PORT` | Port assigned by the host |
| `MONGODB_URL` | Secret connection URI for staging |
| `MONGODB_DB_NAME` | Explicit staging database name |
| `STOREFRONT_ORIGINS` | Exact HTTPS storefront origin |
| `PASSWORD_RESET_URL` | HTTPS storefront reset page, when real mail is configured |

Configure the storefront with `CATALOG_MODE=api` and point both server-only API
origins at the staging backend. See [the auth contract](auth-api.md) for the
same-origin proxy and [the private owner runbook](owner-provisioning.md) for
provisioning GD's account. Use the same database name for the API and provisioning.
`GET /healthz` checks the process. `GET /readyz` checks MongoDB and returns 503
when it is unavailable. The local review harness uses disposable accounts and a
local outbox. Password recovery on staging requires a configured mail provider.

## Import owner-approved catalogue products

Save approved listings in a JSON array. The fields shown below are a template.
Replace the example values with GD's approved product facts and media, and
leave an unknown price as `null`. Use exact category names to reuse existing
categories. The full `publicCatalog` shape is in the [catalogue contract](catalog-api.md).

```json
[
  {
    "slug": "example-side-panel",
    "category": "Side panels",
    "stock": 0,
    "publicCatalog": {
      "name": "Example side panel",
      "price": null,
      "availability": "made_to_order",
      "leadTime": { "minDays": 7, "maxDays": 14 },
      "media": [],
      "fitment": { "status": "unknown", "entries": [] }
    }
  }
]
```

Run `npm run catalog:import -- ./approved-catalog.json` to validate the whole
manifest without connecting to a database. After reviewing it, set
`CATALOG_IMPORT_MONGODB_URI` and `CATALOG_IMPORT_DB_NAME` to the explicit staging
target, then run:

```sh
npm run catalog:import -- ./approved-catalog.json --apply
```

Apply creates published products and any missing categories. Repeating the
same manifest skips identical records. A conflicting slug stops the import
before writes. If a transient failure interrupts writes, rerun the same
manifest. Use the storefront to verify catalogue filters, one product detail,
signup, customer denial at `/admin`, owner access after refresh, and sign-out
before sharing the staging link.
