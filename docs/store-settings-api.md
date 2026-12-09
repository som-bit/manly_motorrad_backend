# Store settings frontend contract

GET `/api/store-settings` is public. PATCH `/api/store-settings` requires an owner session,
`Origin` in STOREFRONT_ORIGINS, `X-Requested-With: manly-storefront`, and JSON Content-Type.
Add a fixed-path same-origin storefront proxy preserving status/body and Cache-Control.
All responses are `Cache-Control: no-store`. Neither endpoint creates or rotates a cookie;
invalid sessions on PATCH are cleared by authentication middleware.

Default GET response (also exact public allowlist):
```json
{"statusCode":200,"data":{"businessDisplayName":"Manly Motorrad","supportEmail":null,"whatsappNumber":null,"instagram":null,"youtube":null},"message":"Store settings retrieved successfully","success":true}
```

PATCH is partial; omitted fields retain saved values. All contact/social fields accept
null to clear; businessDisplayName cannot be null. Empty strings are invalid. Defaults
avoid inventing contact details; render null contacts without a link.

Example PATCH payload:
```json
{"businessDisplayName":"Manly Motorrad Parts","supportEmail":"support@example.com","whatsappNumber":"+919876543210","instagram":"https://www.instagram.com/manlymotorrad/","youtube":null}
```
Success is HTTP 200 with the full saved public object under data, statusCode 200,
success true and message `Store settings updated successfully`. Guest GET immediately
returns those saved values. Internal IDs, timestamps and future fields stay private.

Name: trimmed 1–200 characters. Email: trimmed/lowercased valid address, max 254.
WhatsApp: international + followed by 8–15 digits, no spaces. Social fields: HTTPS URL,
max 2048 characters; Instagram hosts instagram.com/www.instagram.com; YouTube hosts
youtube.com/www.youtube.com/youtu.be. No credentials or custom port. YouTube is optional.
Unknown fields, arrays/objects, empty PATCH and invalid types return 400.

Examples:
```json
{"success":false,"message":"Invalid request","errors":[{"field":"businessDisplayName","message":"Must be a nonempty string of at most 200 characters"}]}
```
Guest write: 401 `{"success":false,"message":"Authentication required","errors":[]}`.
Customer write: 403 `{"success":false,"message":"You do not have permission to perform this action","errors":[]}`.
Mutation Origin/header protections precede authentication (403). Other shared errors:
415 JSON Content-Type required; 413 body too large; 500 Internal server error.
