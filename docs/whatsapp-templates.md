# WhatsApp message templates

Utility templates for the WhatsApp Cloud API. Register each one in Meta's WhatsApp Manager (Message templates, Create template) under the business account in `WHATSAPP_WABA_ID`, then wait for approval before switching `NOTIFY_WHATSAPP_MODE` to `cloud`. The bodies below are exactly what the API sends (`src/services/notifications/whatsapp-templates.js`, checked by `tests/whatsapp.test.js`): change the code and this file together.

## How to register

- **Category:** Utility. **Language:** English (`en`). **Name:** the heading, lowercase with underscores.
- **Body:** paste the body text as is. For each variable enter the sample shown; Meta rejects a template whose variables have no sample.
- **Button:** one "Visit website" button, **dynamic** URL. The URL is your storefront origin plus `/{{1}}`, for example `https://www.manly-motorrad.example/{{1}}` (the variable must be last). Enter the example suffix shown. The API fills the variable with the page path, such as `orders/<order id>`. Moving the storefront to another domain needs the templates registered again.
- **No header or footer.** Do not add a footer such as "Reply STOP": the opt-out is handled in the app and a STOP reply (see below).

## Why these pass Utility review

Each message is a transactional update about something the customer did: an order, an enquiry, a quote they asked for, a payment, a refund. Bodies are one or two short sentences, start and end with fixed text (a variable never opens or closes the body), carry no marketing, offers or emojis, and name the business. Marketing wording moves a template to the Marketing category, so keep edits factual.

Customers receive these only after opting in (sign-up, profile, checkout or enquiry form), at the mobile number on their profile. A STOP reply opts them out.

## Templates

### `order_confirmed`

**Body**

```
Your Manly Motorrad order {{1}} is confirmed. We received your payment of {{2}}. Tap below to view your order.
```

| Variable | Meaning | Sample |
| --- | --- | --- |
| `{{1}}` | Order reference | A1B2C3D4 |
| `{{2}}` | Amount paid | ₹12,500.00 |

**Sample message:** Your Manly Motorrad order A1B2C3D4 is confirmed. We received your payment of ₹12,500.00. Tap below to view your order.

**Button:** "View order", URL `<storefront origin>/{{1}}`, example suffix `orders/665f1c2e9b1e8a0012345679`

**Sent for:** `order.paid`

### `order_shipped`

**Body**

```
Your Manly Motorrad order {{1}} has shipped with {{2}}. Tracking number: {{3}}. Tap below to follow it.
```

| Variable | Meaning | Sample |
| --- | --- | --- |
| `{{1}}` | Order reference | A1B2C3D4 |
| `{{2}}` | Courier | Delhivery |
| `{{3}}` | Tracking number | DL123456789 |

**Sample message:** Your Manly Motorrad order A1B2C3D4 has shipped with Delhivery. Tracking number: DL123456789. Tap below to follow it.

**Button:** "Track order", URL `<storefront origin>/{{1}}`, example suffix `orders/665f1c2e9b1e8a0012345679`

**Sent for:** `order.shipped`

### `order_delivered`

**Body**

```
Your Manly Motorrad order {{1}} is marked delivered. Tap below to view it.
```

| Variable | Meaning | Sample |
| --- | --- | --- |
| `{{1}}` | Order reference | A1B2C3D4 |

**Sample message:** Your Manly Motorrad order A1B2C3D4 is marked delivered. Tap below to view it.

**Button:** "View order", URL `<storefront origin>/{{1}}`, example suffix `orders/665f1c2e9b1e8a0012345679`

**Sent for:** `order.delivered`

### `order_canceled`

**Body**

```
Your Manly Motorrad order {{1}} has been canceled. Tap below for details.
```

| Variable | Meaning | Sample |
| --- | --- | --- |
| `{{1}}` | Order or request reference | A1B2C3D4 |

**Sample message:** Your Manly Motorrad order A1B2C3D4 has been canceled. Tap below for details.

**Button:** "View details", URL `<storefront origin>/{{1}}`, example suffix `orders/665f1c2e9b1e8a0012345679`

**Sent for:** `custom_order.canceled`; `after_sales.approved` (cancellation)

### `enquiry_received`

**Body**

```
We received your Manly Motorrad enquiry {{1}}. We will review it and send a quote. Tap below to view it.
```

| Variable | Meaning | Sample |
| --- | --- | --- |
| `{{1}}` | Enquiry reference | E5F6A7B8 |

**Sample message:** We received your Manly Motorrad enquiry E5F6A7B8. We will review it and send a quote. Tap below to view it.

**Button:** "View enquiry", URL `<storefront origin>/{{1}}`, example suffix `enquiries/665f1c2e9b1e8a0012345679`

**Sent for:** `enquiry.submitted`

### `quote_ready`

**Body**

```
Your Manly Motorrad quote for enquiry {{1}} is ready: {{2}} in total, valid until {{3}}. Tap below to review it.
```

| Variable | Meaning | Sample |
| --- | --- | --- |
| `{{1}}` | Enquiry reference | E5F6A7B8 |
| `{{2}}` | Quoted total | ₹24,000.00 |
| `{{3}}` | Quote valid until (YYYY-MM-DD) | 2026-12-31 |

**Sample message:** Your Manly Motorrad quote for enquiry E5F6A7B8 is ready: ₹24,000.00 in total, valid until 2026-12-31. Tap below to review it.

**Button:** "Review quote", URL `<storefront origin>/{{1}}`, example suffix `enquiries/665f1c2e9b1e8a0012345679`

**Sent for:** `quote.sent`

### `quote_reminder`

**Body**

```
Your Manly Motorrad quote for enquiry {{1}} expires on {{2}}. Tap below to review it.
```

| Variable | Meaning | Sample |
| --- | --- | --- |
| `{{1}}` | Enquiry reference | E5F6A7B8 |
| `{{2}}` | Quote valid until (YYYY-MM-DD) | 2026-12-31 |

**Sample message:** Your Manly Motorrad quote for enquiry E5F6A7B8 expires on 2026-12-31. Tap below to review it.

**Button:** "Review quote", URL `<storefront origin>/{{1}}`, example suffix `enquiries/665f1c2e9b1e8a0012345679`

**Sent for:** `quote.reminder`

### `payment_request`

**Body**

```
A payment of {{1}} is due for your Manly Motorrad build (ref {{2}}). Tap below to pay.
```

| Variable | Meaning | Sample |
| --- | --- | --- |
| `{{1}}` | Amount due | ₹12,000.00 |
| `{{2}}` | Enquiry or build reference | E5F6A7B8 |

**Sample message:** A payment of ₹12,000.00 is due for your Manly Motorrad build (ref E5F6A7B8). Tap below to pay.

**Button:** "Pay now", URL `<storefront origin>/{{1}}`, example suffix `custom-orders/665f1c2e9b1e8a0012345679`

**Sent for:** `quote.accepted`; `custom_order.ready_for_dispatch` (balance owed)

### `payment_received`

**Body**

```
We received your payment of {{1}} for your Manly Motorrad build {{2}}. Tap below to view it.
```

| Variable | Meaning | Sample |
| --- | --- | --- |
| `{{1}}` | Amount received | ₹12,000.00 |
| `{{2}}` | Build reference | C9D0E1F2 |

**Sample message:** We received your payment of ₹12,000.00 for your Manly Motorrad build C9D0E1F2. Tap below to view it.

**Button:** "View build", URL `<storefront origin>/{{1}}`, example suffix `custom-orders/665f1c2e9b1e8a0012345679`

**Sent for:** `custom_order.advance_paid`; `custom_order.balance_paid`

### `build_update`

**Body**

```
Update on your Manly Motorrad build {{1}}: {{2}}. Tap below for details.
```

| Variable | Meaning | Sample |
| --- | --- | --- |
| `{{1}}` | Build reference | C9D0E1F2 |
| `{{2}}` | Short status phrase, for example production has started | production has started |

**Sample message:** Update on your Manly Motorrad build C9D0E1F2: production has started. Tap below for details.

**Button:** "View build", URL `<storefront origin>/{{1}}`, example suffix `custom-orders/665f1c2e9b1e8a0012345679`

**Sent for:** `custom_order.in_production`; `custom_order.quality_check`; `custom_order.ready_for_dispatch` (nothing owed); `custom_order.shipped`; `custom_order.delivered`

### `request_update`

**Body**

```
Update on your Manly Motorrad request {{1}}: {{2}}. Tap below for details.
```

| Variable | Meaning | Sample |
| --- | --- | --- |
| `{{1}}` | Request or refund reference | R3S4T5U6 |
| `{{2}}` | Short status phrase, for example it was approved | it was approved |

**Sample message:** Update on your Manly Motorrad request R3S4T5U6: it was approved. Tap below for details.

**Button:** "View request", URL `<storefront origin>/{{1}}`, example suffix `orders/665f1c2e9b1e8a0012345679`

**Sent for:** `after_sales.requested`; `after_sales.approved` (other requests); `after_sales.rejected`; `after_sales.completed`; `refund.failed`

### `refund_processed`

**Body**

```
Your Manly Motorrad refund {{1}} of {{2}} has been processed. Banks can take a few days to show it. Tap below to view your order.
```

| Variable | Meaning | Sample |
| --- | --- | --- |
| `{{1}}` | Refund reference | F7G8H9I0 |
| `{{2}}` | Refund amount | ₹12,500.00 |

**Sample message:** Your Manly Motorrad refund F7G8H9I0 of ₹12,500.00 has been processed. Banks can take a few days to show it. Tap below to view your order.

**Button:** "View order", URL `<storefront origin>/{{1}}`, example suffix `orders/665f1c2e9b1e8a0012345679`

**Sent for:** `refund.processed`

### `owner_alert`

**Body**

```
Manly Motorrad alert: {{1}} ({{2}}). Tap below to open the admin.
```

| Variable | Meaning | Sample |
| --- | --- | --- |
| `{{1}}` | Alert label, for example New paid order | New paid order |
| `{{2}}` | Reference | A1B2C3D4 |

**Sample message:** Manly Motorrad alert: New paid order (A1B2C3D4). Tap below to open the admin.

**Button:** "Open admin", URL `<storefront origin>/{{1}}`, example suffix `admin/orders/665f1c2e9b1e8a0012345679`

**Sent for:** `order.paid` to the owner; `enquiry.submitted` to the owner; `quote.accepted` to the owner; `quote.declined` to the owner; `custom_order.advance_paid` to the owner; `custom_order.balance_paid` to the owner; `after_sales.requested` to the owner; `refund.failed` to the owner; `payment.reconciliation_needed` to the owner

## Webhook

In the Meta app's WhatsApp configuration set the callback URL to `https://<api host>/api/webhooks/whatsapp` and the verify token to `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, then subscribe to the `messages` field. Meta signs every callback with `WHATSAPP_APP_SECRET` (`X-Hub-Signature-256`). The API records delivered, read and failed statuses per message and turns a customer's STOP reply into an opt-out.
