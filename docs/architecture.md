# Architecture

How the API is layered, where each kind of logic lives, and how to extend it. The short rules are in `CLAUDE.md`; this file holds the detail.

## Layers

```
routes  ->  controllers  ->  services  ->  models
```

Enforced by `npm run arch` (`.dependency-cruiser.cjs`, every rule an error):

| Rule | Forbids |
|---|---|
| `routes-only-wire` | a route importing a model or service |
| `controllers-no-data-access` | a controller importing a model or `mongoose` |
| `services-no-http` | a service importing express, a controller or a route |
| `models-no-services` | a model importing a service, controller or route |
| `no-circular` | any import cycle |

`tests/architecture.test.js` adds two checks: only `src/config.js` reads `process.env`, and no file outside `*.state.js` `$set`s a lifecycle field. The second scan is line based, so a multi-line `$set` slips past it; keep status writes in the lifecycle and it never matters.

Middlewares (`src/middlewares/`) sit outside the layer rules: the authentication middleware reads sessions and users directly.

## Domains

One folder per domain under `src/services/`. A controller calls into its own domain; services call across domains where the business needs it (checkout uses cart, coupons, inventory and payments).

| Domain | Owns |
|---|---|
| `accounts/` | registration, login, sessions, profile, password reset and change, addresses, wishlist, the account cart |
| `after-sales/` | returns, exchanges, warranty and cancellation requests; product reviews and moderation |
| `cart/` | shared cart line rules (`cart-lines.js`), the guest cart and its merge at sign-in |
| `catalog/` | public catalogue, products, categories, collections, media, quick publish |
| `checkout/` | quotes, reservation and stock, the checkout order lifecycle, expiry sweep, payment start |
| `custom-orders/` | enquiries, quotes, custom orders and their production and payment stages |
| `invoices/` | invoice issue and numbering, GST, PDFs and packing slips |
| `notifications/` | password-recovery mail: settings check, delivery worker, mail providers |
| `orders/` | owner and customer order reads, fulfillment |
| `owner/` | dashboard, store settings, coupons, inventory, audit log |
| `payments/` | Razorpay checkout and custom-order payments, the webhook, refunds |
| `shipping/` | serviceability and the flat shipping rate |

## Lifecycles

Every status change goes through a table built with `defineLifecycle` (`src/services/lifecycle.js`; its header documents every option). Each table has a `tests/*-state.test.js` that pins it.

| Lifecycle | File |
|---|---|
| checkout order (payment status) | `checkout/order.state.js` |
| fulfillment | `orders/fulfillment.state.js` |
| custom order, advance and balance stages | `custom-orders/custom-order.state.js` |
| enquiry and quote | `custom-orders/enquiry.state.js` |
| after-sales request | `after-sales/after-sales.state.js` |
| refund | `after-sales/refund.state.js` |
| review moderation | `after-sales/review.state.js` |

To change what a status may do, edit the table and its state test. A transition is a compare-and-set: `transition` returns `null` when a guard refuses or a concurrent write won, and the caller turns that into its 409. Custom orders, after-sales requests and refunds carry a `revision`; documents stored before it existed have none and match as `null`, so no backfill is needed.

## Providers

External systems sit behind a provider in `src/services/<domain>/providers/`, chosen in `src/container.js`:

| Provider | Interface | Used through |
|---|---|---|
| `payments/providers/razorpay.provider.js` | `connect()` returns a gateway: `keyId`, `listOrders`, `createOrder`, `fetchOrder`, `fetchOrderPayments`, `fetchPayment`, `verifySignature` | `paymentGateway()` |
| `shipping/providers/static-pincode.provider.js` | `rules()`, `shipsTo(rules, pincode)`, `serviceability(pincode)` | `shipping.service.js` |
| `notifications/providers/{smtp,local}.provider.js` | `sendPasswordReset(message)`; the SMTP queue adds `processNext()` | `createMailer()` in `app.js` |

A new provider is a new file implementing the same interface plus one line in `src/container.js`. Tests inject a fake Razorpay client with `setRazorpayClientForTests` (`tests/helpers/razorpay-fake.js`); production refuses it.

## Adding an endpoint

Model, then service in its domain folder, then controller, route, `docs/openapi.json` and tests, as `CLAUDE.md` lists. A controller that needs an enum to validate input imports it from the domain service, which re-exports it from the model.

## Known limits

- `customer-account.service.js` (`customer`, `changeCustomer` and the address, wishlist and cart functions) and `checkout-quote.service.js` / `checkout-orders.js` (`evaluateCheckout`, `evaluatePaymentQuote`, `reserveCheckout`) take `req` and read `req.user`. Passing the user id instead is a follow-up.
- `utils/auth-session.js` holds the session cookie helpers; session writes are in `accounts/session.service.js`.
- Two owner lists read more rows than they return: invoices filtered by date range and custom orders filtered by `balanceDue` (accepted; see "Known limits" in `docs/cleanup-plan.md`).
