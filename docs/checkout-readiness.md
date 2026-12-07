# Checkout readiness

The storefront shows a customer-only checkout review backed by the cart API. The API validates current publication, available quantity, INR pricing, and line totals on each read. A review creates neither an order nor a payment.

## Merchant decisions

Confirm the payment gateway, shipping zones and fees, tax treatment, and whether cash on delivery will be offered. Razorpay Standard Checkout is the proposed first online payment candidate for the Indian storefront.

## Test integration

1. Create an immutable order snapshot after validating address, stock, shipping, taxes and totals on the backend. Use integer paise and an idempotency key tied to the customer. Reserve stock with an expiry and release failed reservations.
2. Create the provider order from the server using test credentials. Give the client only the public key and provider order ID needed by hosted checkout. Keep test and live secrets separate in the deployment environment.
3. Verify the checkout signature against the stored provider order ID. Use a separately configured webhook secret, verify the raw payload before processing, and deduplicate webhook events. Confirm that captured amount, currency, and provider order ID match the local order before treating it as paid.
4. Test successful, failed, duplicate and abandoned payments before live activation. Enable cash on delivery only after implementing eligible addresses, stock reservations, order state and fulfilment rules.

Provider reference: https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/
