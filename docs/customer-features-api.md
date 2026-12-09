# Customer account, shopping, and reviews

The staging storefront at `http://localhost:3015` should use same-origin relative URLs and forward to the backend at `http://127.0.0.1:8004`. Forward the session cookie, request method, query, body and Content-Type where applicable. Forward `Origin`, `X-Requested-With: manly-storefront`, and `X-Request-Id` unchanged. Preserve upstream status, `Cache-Control`, and `X-Request-Id`. Ensure the proxy supports PUT and DELETE and allows the nested paths below.

Successful JSON responses have `{ statusCode, data, message, success: true }`. Errors have `{ success: false, message, errors }`. Customer routes require a customer cookie session. Owner sessions receive 403 on those routes. Signed-out requests receive 401 when browser mutation checks pass. Requests with a required JSON body use `Content-Type: application/json`.

## Account details and addresses

`GET /api/users/me` and `PATCH /api/users/me` return `data.user` with `id`, `username`, `fullname`, `email`, `phone`, `address`, `avatar`, and `role`. The existing account routes accept customer and owner sessions. Email and username are read-only here. The account form sends:

```json
{"accountDetails":true,"fullname":"Demo Rider","phone":"9876543210"}
```

With `accountDetails: true`, both fields are required. Indian mobile numbers start with 6–9 and have ten digits, with optional `+91` on input. Surrounding whitespace is trimmed. The example stores and returns `+919876543210`.

Legacy profile requests omit the marker and send at least one of `fullname`, `phone`, or the legacy `address` field. The legacy phone accepts any nonempty string up to 40 characters and normalizes numbers that match the Indian mobile format. The legacy address accepts nonempty text up to 1000 characters. Either legacy field can be cleared with null. In both modes, `fullname` must be nonempty when supplied and at most 200 characters. These text limits apply after trimming. Older accounts may return a null or legacy phone.

| Method | Path | Body | Success |
| --- | --- | --- | --- |
| GET | `/api/users/me/addresses` | | 200 |
| POST | `/api/users/me/addresses` | Required address fields and optional fields | 201 |
| PATCH | `/api/users/me/addresses/:addressId` | At least one writable field | 200 |
| DELETE | `/api/users/me/addresses/:addressId` | | 200 |
| PUT | `/api/users/me/addresses/:addressId/default` | | 200 |

All five return `data.addresses` in creation order. The POST fields `recipientName`, `phone`, `addressLine1`, `locality`, `cityOrDistrict`, `stateOrUnionTerritory`, and `pincode` are required. Address phone uses the same Indian mobile input format and is returned with `+91`. PIN is a six-digit string beginning with 1–9 and must contain digits only. Optional `label`, `addressLine2`, and `landmark` return null when empty and accept blank or null to clear. The response also includes `id`, `country: "India"`, and `isDefault`. Those three fields are server-managed. Including any of them in an otherwise valid POST or PATCH body returns 400. The first saved address becomes default. Deleting the default assigns the oldest remaining address, if any. A well-formed ID outside the customer's collection returns 404. Saving an address does not establish serviceability.

## Wishlist and cart

| Method | Path | Body | Success data |
| --- | --- | --- | --- |
| GET | `/api/users/me/wishlist` | | `{ items: ProductSummary[] }` |
| PUT, DELETE | `/api/users/me/wishlist/:slug` | | `{ items: ProductSummary[] }` |
| GET | `/api/users/me/cart` | | `{ items: CartLine[], subtotalPaise, currency: "INR" }` |
| PUT | `/api/users/me/cart/:slug` | `{ "quantity": 2 }` | Current cart |
| DELETE | `/api/users/me/cart/:slug` | | Current cart |

All operations return 200 on success. Wishlist PUT is idempotent and requires publication for a new item. Cart PUT sets the quantity to an integer from 1 through 99. A new line or increase requires a published in-stock product with enough shelf stock and a known INR price. An existing line can be reduced or removed after eligibility changes. A reduction returns 200 with the current cart even when the new quantity still exceeds stock. If shelf stock is the only blocker, the reduced line stays blocked with `reason: "insufficient_stock"`. A missing or private product gives 404 on an add or increase, with `product_unavailable` in `errors[0].code`. If the product is published but stock, availability, or price blocks an add or increase, the API returns 409 with the reason in `errors[0].code`. Concurrent writes that exhaust retries also return 409, with an empty `errors` array. Cart writes do not reserve or change shelf stock.

`ProductSummary` exposes `slug`, `name`, `imageUrl`, `availability`, `pricePaise`, and `currency`. A missing or private product retains its slug and returns null for the other fields. A known INR price is in integer paise with currency `"INR"`. Other prices and their currencies are null.

`CartLine` exposes `product` (a summary), `quantity`, `status`, `reason`, and `lineTotalPaise`. A purchasable line has status `available` and reason null. A blocked line has status `unavailable`, null line total, and one of these reasons:

| Reason | Meaning |
| --- | --- |
| `product_unavailable` | Missing or private product |
| `not_in_stock` | Public availability is anything other than `in_stock` |
| `price_unavailable` | No usable INR price |
| `insufficient_stock` | Requested quantity cannot be supplied |

Blocked lines contribute zero paise to the subtotal. Product summaries and cart results omit shelf counts.

## Product reviews

`GET /api/catalog/products/:slug/reviews?page=1&limit=10` is public. It returns `data.reviews`, `data.summary { averageRating, reviewCount }`, and `data.pagination { page, limit, total, totalPages }`. Defaults are page 1 and limit 10. Positive integers through page 1000000 and limit 100 are accepted. Reviews sort by newest creation time, then descending ID. A published product with no reviews has a null average and zero count. Missing and private products return 404.

`GET`, `PUT`, and `DELETE /api/users/me/reviews/:slug` return HTTP 200 with `data.review`. GET returns the customer's review or null. PUT creates or replaces a review for a published product and requires an integer `rating` from 1 to 5. Optional string `comment` has a 1000-character maximum. Omitted or blank comments are stored as null. DELETE is idempotent and returns null. Customers can still read or remove their own review after a product becomes private.

Review objects include `id`, `authorName` (the public username, or null when the author record is missing), `rating`, `comment`, `createdAt`, and `updatedAt`. One review per customer per product is enforced by a unique index. Review totals come from the review records.
