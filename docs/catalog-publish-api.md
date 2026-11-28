# Owner catalogue publish

`POST /api/products/publish` accepts `multipart/form-data` with the existing owner session cookie, allowed `Origin`, and `X-Requested-With: manly-storefront`. Authentication and owner authorization run before parsing the photo. Let the browser set the multipart Content-Type including its boundary.

| Field | Value |
| --- | --- |
| `name` | Required trimmed product name, 1–120 characters. Generates an immutable lowercase slug. |
| `category` | Required trimmed category name, 1–100 characters. Reuses or creates that exact category name. |
| `description` | Optional text, up to 2000 characters. |
| `price` | Optional INR amount: up to 10 integer digits and 2 decimal places; zero is valid. Omit or leave blank for price on request (`price: null` publicly). |
| `availability` | Required: `in_stock`, `out_of_stock`, `made_to_order`, or `coming_soon`. |
| `stock` | Whole number 0–100000; defaults to 0. `in_stock` requires at least 1. Never included in public catalogue responses. |
| `model` | Optional motorcycle model display name, up to 100 characters; creates a normalized model filter key. No years/variant claims are inferred. |
| `minDays`, `maxDays` | Optional pair of whole calendar days 0–365, minimum <= maximum. Both blank/omitted means unknown lead time. |
| `alt` | Optional photo description, up to 150 characters; defaults to product name. |
| `photo` | Exactly one JPEG, PNG, or WebP file, at most 4 MiB (4194304 bytes), single frame, at most 16000000 decoded pixels. Actual image decoding validates the contents independently of extension or supplied MIME label. |

Fields may occur only once; unsupported fields and extra files are rejected. Category names are case-sensitive. Slug collisions, including names differing only in case or punctuation, return 409 and do not overwrite an existing product.

Success is HTTP 201:

```json
{"statusCode":201,"data":{"slug":"carbon-panel"},"message":"Product published","success":true}
```

The list (`GET /api/catalog/products`) and detail (`GET /api/catalog/products/:slug`) keep their existing response shapes. The uploaded photo is exposed in `media[0].url` as the relative URL `/api/catalog/products/:slug/image`, with alt text and credit name `Manly Motorrad`. A storefront using a same-origin API proxy must forward this GET path as well as the multipart POST. Publication does not require an external media service.

`GET /api/catalog/products/:slug/image` is public for published products with an uploaded photo. It returns original validated bytes with detected `Content-Type`, `X-Content-Type-Options: nosniff`, and `Cache-Control: no-store`. Unknown, unpublished, or deleted products return 404. Stock and stored image bytes are excluded from JSON responses.

Product and photo are saved in one MongoDB document; failed photo or field validation cannot create a public listing. The reusable category is created after validation; a failed database product write can leave an unused category, which does not appear in public filter options without a published product.

Errors follow the existing envelope:

```json
{"success":false,"message":"Invalid product","errors":[{"field":"photo","message":"Upload a JPEG, PNG, or WebP photo"}]}
```

`errors` can be empty for general failures. Statuses: 400 invalid fields/photo/multipart, 401 no valid session, 403 customer or failed browser security checks, 409 duplicate name/slug, 413 photo exceeds 4 MiB, 415 non-multipart body. Browser security checks run before authentication; a request with an invalid Origin/header gets 403 even without a session.

Verification: `npm test` runs auth, catalogue, catalogue-import and focused `tests/catalog-publish.test.js` using disposable MongoDB, never application database credentials. Local review uses the existing auth review harness on `http://127.0.0.1:8000` for browser origin `http://localhost:3013` and only seeded review accounts.
