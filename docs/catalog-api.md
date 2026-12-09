# Milestone 1 public catalogue

Approved contract: two additive guest reads. Existing `/api/products` and
`/api/categories` authentication and write permissions are unchanged. No owner
editing or publishing endpoint is added in this milestone.

The [customer features contract](customer-features-api.md) documents the public
reviews endpoint and related signed-in operations.

## Requests and pagination

- `GET /api/catalog/products?model=demo-model&category=<category-id>&page=1&limit=12`
- `GET /api/catalog/products/carbon-cafe-racer-side-panels`

`model` is an exact lowercase model key; `category` is an exact category ObjectId
(no descendant expansion). They combine with AND. Unknown valid values return
an empty list. Unknown fitment never implies compatibility with every model.
Repeated, malformed and unsupported parameters return 400. Detail accepts no
query parameters. Slugs use lowercase alphanumeric words separated by hyphens.

`page` defaults to 1; `limit` defaults to 12 and is capped at 100. Both are positive
integers. Results sort by slug ascending. Pages beyond the result set return an
empty array. Zero matches means `total: 0` and `totalPages: 0`.

Only `publicationState: "published"` qualifies for products, totals and options.
Missing publication decisions, `draft`, `unpublished` and `archived` stay private.
Unknown and private slugs have identical 404 responses.

## Response examples

All values below are synthetic fixtures, not verified product specifications.

```json
{
  "statusCode": 200,
  "success": true,
  "message": "Catalogue products retrieved successfully",
  "data": {
    "products": [{
      "slug": "carbon-cafe-racer-side-panels",
      "name": "Carbon cafe racer side panels",
      "category": {"id": "507f1f77bcf86cd799439011", "name": "Side panels"},
      "media": [],
      "price": null,
      "availability": "made_to_order",
      "leadTime": null
    }],
    "pagination": {"page": 1, "limit": 12, "total": 1, "totalPages": 1},
    "filters": {
      "models": [{"key": "demo-model", "name": "Demo model", "count": 1}],
      "categories": [{"id": "507f1f77bcf86cd799439011", "name": "Side panels", "count": 1}]
    }
  }
}
```

```json
{
  "statusCode": 200,
  "success": true,
  "message": "Catalogue product retrieved successfully",
  "data": {
    "slug": "carbon-cafe-racer-side-panels",
    "name": "Carbon cafe racer side panels",
    "category": {"id": "507f1f77bcf86cd799439011", "name": "Side panels"},
    "description": null,
    "fitment": {
      "status": "known",
      "entries": [{"model": "demo-model", "modelName": "Demo model", "years": null, "variant": null}],
      "notes": null
    },
    "installationNotes": null,
    "instagramUrl": null,
    "instagramCredit": null,
    "instagramEmbedEnabled": false,
    "media": [{
      "url": "https://example.invalid/demo.jpg",
      "alt": "Synthetic demo image",
      "credit": {"name": "Demo contributor", "url": "https://example.invalid/credit"}
    }],
    "price": {"amount": 100, "currency": "INR"},
    "availability": "made_to_order",
    "leadTime": {"minDays": 7, "maxDays": 14, "note": "Synthetic estimate"}
  }
}
```

`filters` contains global options derived only from published products, ignoring
selected filters. Model counts deduplicate multiple fitment entries on a product.
Category counts use each product's approved public category. Missing or deleted
categories serialize as `null` and have no category option. Model labels should
be consistent for each stored key; the first product by ID supplies the label if
historical labels differ. `pagination.total` applies the selected filters.

Unknown fitment is `{ "status": "unknown", "entries": [], "notes": null }`.
Unknown years and variant are explicitly `null`, never universal fitment.
Missing description, notes, price, availability and lead time are `null`; absent
media is `[]`. The frontend must preserve credits and must not infer facts.

Detail returns `instagramUrl` as the saved link or `null`, `instagramCredit` as
owner-entered plain text or `null`, and `instagramEmbedEnabled` as the owner's
opt-in, defaulting to `false` for older records. Render credit as text and use
the URL for a link when an embed is disabled or unavailable.

Known prices require both a nonnegative amount in major currency units and an
uppercase three-letter currency. Availability is `in_stock`, `out_of_stock`,
`made_to_order`, `coming_soon`, or `null` when unknown. Publication and shelf stock
are independent: a published made-to-order product with stock zero remains public.
Lead time uses ordered, nonnegative whole calendar days plus an optional note.

## Errors

400 for an invalid list query:

```json
{"success":false,"message":"Invalid catalogue query","errors":[{"field":"limit","message":"Must be an integer from 1 to 100"}]}
```

400 for malformed slug syntax:

```json
{"success":false,"message":"Invalid product slug","errors":[]}
```

404 for unknown or private slugs:

```json
{"success":false,"message":"Product not found","errors":[]}
```

500 for unexpected server/database errors:

```json
{"success":false,"message":"Internal server error","errors":[]}
```

## Ownership and storage

Backend owns publication eligibility, identifiers, approved content, filters and
counts. Frontend owns rendering and selected filters. Slugs are stored, unique
when present and immutable through Mongoose saves/updates; renaming a part does
not regenerate them. Direct database writes must maintain these invariants.

`publicCatalog` is curated separately from legacy product fields. Its approved
category can differ from the legacy internal category. No legacy price, images,
boolean availability or description is automatically promoted into the public
response. New products default to draft; historical records missing the field
remain private. Publishing requires a slug and approved public name.

Only explicitly mapped public fields are returned. Stock quantities, reviews,
manufacturing costs, internal notes, raw MongoDB records and internal identifiers
are excluded (except public category IDs used for filtering).

This duplicates some content until owner editing arrives in Milestone 3, while
preserving existing callers and preventing incidental private-field exposure.
Public totals, products and options are separate queries; concurrent owner
publication changes can cause brief count differences until the next fetch.

## Local verification and demo

```sh
npm install
npm run test:catalog
npm run catalog:demo
```

The test starts real Express on a random loopback port and a disposable MongoDB
process with database `catalog_m1_test`. It uses HTTP requests, not mocked queries.
The demo starts the same API at port 8000 (or `PORT`) with disposable database
`catalog_m1_demo`. Both deliberately ignore `MONGODB_URL` and never seed the normal
application database. MongoDB binaries are downloaded/cached by the test runner
on first use, requiring network access then. Stop the demo with Ctrl-C.

Demo detail: `http://127.0.0.1:8000/api/catalog/products/carbon-cafe-racer-side-panels`.
Fixtures include synthetic fitment, prices, credits and notes; replace them with
owner-approved facts before publishing a real catalogue. No production data
migration or automatic publication is included.
