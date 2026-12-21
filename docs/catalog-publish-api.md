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
| `instagramUrl` | Optional Instagram post (`/p/<shortcode>`) or Reel (`/reel/<shortcode>`) link over HTTPS on `instagram.com` or `www.instagram.com`. URLs with explicit ports or userinfo are rejected. Blank or omitted means no link. The API stores the `www.instagram.com` form with a trailing slash and removes the query and fragment. |
| `instagramCredit` | Optional owner-entered display text, trimmed to validate a maximum of 80 characters. Blank or omitted means no credit. A nonblank credit requires `instagramUrl`. Render it as plain text. |
| `instagramEmbedEnabled` | Optional multipart string `true` or `false`, default `false`. `true` requires `instagramUrl`. This is the owner's opt-in. |
| `photo` | Exactly one JPEG, PNG, or WebP file, at most 4 MiB (4194304 bytes), single frame, at most 16000000 decoded pixels. Actual image decoding validates the contents independently of extension or supplied MIME label. |

Fields may occur only once; unsupported fields and extra files are rejected. Category names are case-sensitive. Slug collisions, including names differing only in case or punctuation, return 409 and do not overwrite an existing product.

Success is HTTP 201:

```json
{"statusCode":201,"data":{"slug":"carbon-panel"},"message":"Product published","success":true}
```

Public detail (`GET /api/catalog/products/:slug`) includes `instagramUrl`, `instagramCredit`, and `instagramEmbedEnabled`. Older records keep their saved Instagram link, if present, and default to `null` credit and `false` embed opt-in. The uploaded photo is exposed in `media[0].url` as a relative, versioned URL such as `/api/catalog/products/:slug/image?v=<hash>` (use it exactly as given), with `media[0].thumbnailUrl` for the 600 px version, alt text and credit name `Manly Motorrad`. A storefront using a same-origin API proxy must forward this GET path (with its query string, the `ETag`, `If-None-Match` and `Cache-Control` headers) as well as the multipart POST, or browsers lose the caching. Publication works independently of the preview service; the opt-in records the owner's choice even if the preview returns `link_only`.

`GET /api/catalog/products/:slug/image` is public for published products with an uploaded photo. Uploads are auto-rotated and re-encoded as WebP, at most 1600 px wide, so it returns `image/webp` with `X-Content-Type-Options: nosniff` and a strong `ETag` (a matching `If-None-Match` gets 304). `?v=<hash>` equal to the current hash gives `Cache-Control: public, max-age=31536000, immutable`; a missing or stale `v` gives `public, no-cache`. `?w=600` returns the 600 px thumbnail (`ETag` ends `-600`). Any other `w` or `v` is 400. Unknown, unpublished, or deleted products return 404. Stock and stored image bytes are excluded from JSON responses.

Product and photo are saved in one MongoDB document; failed photo or field validation cannot create a public listing. The reusable category is created after validation; a failed database product write can leave an unused category, which does not appear in public filter options without a published product.

Errors follow the existing envelope:

```json
{"success":false,"message":"Invalid product","errors":[{"field":"photo","message":"Upload a JPEG, PNG, or WebP photo"}]}
```

`errors` can be empty for general failures. Statuses: 400 invalid fields/photo/multipart, 401 no valid session, 403 customer or failed browser security checks, 409 duplicate name/slug, 413 photo exceeds 4 MiB, 415 non-multipart body. Browser security checks run before authentication; a request with an invalid Origin/header gets 403 even without a session.

Verification: `npm test` runs auth, catalogue, catalogue-import and focused `tests/catalog-publish.test.js` using disposable MongoDB, never application database credentials. Local review uses the existing auth review harness on `http://127.0.0.1:8000` for browser origin `http://localhost:3013` and only seeded review accounts.

## Owner Instagram preview

`POST /api/owner/instagram/preview` accepts `application/json` with `{ "instagramUrl": "https://instagram.com/reel/Demo_Reel/?igsh=example" }`. Send the owner session cookie, an allowed `Origin`, and `X-Requested-With: manly-storefront`, as with publish. Same-origin API proxies should forward this POST. Each client IP can make 15 preview requests per minute, with `Retry-After` on HTTP 429.

HTTP 200 returns the canonical link and a status of `embeddable` or `link_only`.

```json
{"statusCode":200,"data":{"instagramUrl":"https://www.instagram.com/reel/Demo_Reel/","status":"embeddable"},"message":"Instagram preview checked","success":true}
```

An unavailable preview returns `link_only` in the same envelope. The storefront can show the link and continue to publish with a manual photo. A missing or malformed URL returns HTTP 400 with `errors[0].field` equal to `instagramUrl`.

```json
{"success":false,"message":"Invalid request","errors":[{"field":"instagramUrl","message":"Use an HTTPS Instagram post or reel link"}]}
```

The API calls Meta's fixed `https://graph.facebook.com/v27.0/instagram_oembed` endpoint using tokenless access. Preview requires outbound HTTPS to `graph.facebook.com` and uses the existing `STOREFRONT_ORIGINS` setting. It uses a 2.5 second timeout, a 64 KiB response size limit, and a five-minute in-process cache for successful results by canonical URL. See the [Instagram oEmbed reference](https://developers.facebook.com/docs/graph-api/reference/instagram-oembed) and [Meta's tokenless access documentation](https://developers.facebook.com/docs/graph-api/reference/oembed-post/).
