# Owner dashboard

The storefront workshop at `/admin` is an overview for the signed-in owner. Use **Add product** for the existing photo and product upload flow. See [Owner workshop](owner-workshop.md) for publishing and staging owner setup.

## Dashboard data

`GET /api/owner/dashboard` requires the owner session cookie. A guest receives 401 and a customer receives 403. Responses are private and use `Cache-Control: no-store`. The storefront fetches the dashboard server-side and forwards the session to Express.

| Field | What it measures |
| --- | --- |
| `inventory.published` | Products with `publicationState: published`. |
| `inventory.shelfUnits` | Total shelf units on published listings, counted independently of availability. |
| `inventory.lowStock` | Published stocked listings with one to five shelf units. |
| `inventory.outOfStock` | Published stocked listings with zero shelf units. Made-to-order and coming-soon listings have separate availability. |
| `inventory.madeToOrder` | Published listings marked as made to order. |
| `activity` | Items created in the last seven Asia/Kolkata calendar days, including today. Drafts count toward creation activity. This uses MongoDB `createdAt`. |
| `recentProducts` | At most five newly added listings, including drafts. It excludes photo bytes and customer data. |
| `sales.status` | `unavailable` until checkout has a verified payment and order history. |

After publishing, return to **Workshop** to see the totals update and the new item appear. For a concrete check, a first in-stock listing with five shelf units should show one published listing, five shelf units, and one low-stock listing.

## Commerce milestones

1. **Inventory controls.** Add an owner search and filter view, per-product quantity and availability editing, a change history, and reserved versus available quantities. Treat made-to-order lead times independently. Test simultaneous changes and rejected stock adjustments.
2. **Customer profile and addresses.** Build on the existing editable profile. Let customers add, edit, select, and set a default delivery address. Capture name, phone, address lines, locality, district or city, state or union territory, and six-digit PIN code. Check actual shipping serviceability at checkout and save a snapshot on each order.
3. **Cart, checkout and purchase.** Persist carts across sign-in, recalculate prices and shipping on the server, and reserve stock with atomic writes. Store money as integer paise. Decide on prepaid payments and any COD policy before checkout goes live. Confirm prepaid payment from verified, idempotent server events and release reservations when abandoned or failed.
4. **Owner orders and sales.** Add searchable orders, fulfilment actions, refunds and cancellations. Graph paid order value and order counts by date. Track refunds explicitly and label gross versus net. Keep current inventory independent from sales totals.
5. **Delivery tracking.** Add a customer order list and detail timeline with placed, processing, shipped, in transit, delivered and delayed states. Show an estimated date when the fulfilment system provides one. Use a revised estimate and clear message when a delivery is delayed.
6. **Notifications and customer requests.** Define product-request events, order confirmation and delivery events. Send owner alerts for new requests and orders, and customer updates for confirmation and delivery milestones. Queue email, SMS and WhatsApp messages with deduplication, retry and delivery status, and retain customer preferences and provider-required consent. Test with staging destinations before enabling real messages.

Each milestone should leave the customer and owner with a complete, testable workflow. The current dashboard is the catalog and inventory overview. Inventory editing, commerce, fulfilment, sales reporting and outbound notifications belong to the following milestones.
