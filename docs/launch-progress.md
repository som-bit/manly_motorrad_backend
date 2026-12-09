# Launch progress

Work log for the WhatsApp channel (`feat/notifications-whatsapp`). Nothing is pushed.

## Summary

**Status: all items finished, none stuck.** `npm test` (358 tests), `npm run arch` and `npm run lint` pass.

### Done
- Config: `NOTIFY_WHATSAPP_MODE` (cloud|local|none, default local; production refuses local) and the WhatsApp variables, only in `src/config.js`; `.env.example` updated.
- Channels: Meta Cloud API via `fetch` (no dependency) and a local channel that writes `.txt` files to `tmp/outbox/`.
- Consent: `whatsappOptIn` on sign-up, profile, checkout and the enquiry form, bound to the profile phone; openapi updated.
- 13 utility templates, every outbox event mapped, `docs/whatsapp-templates.md` (generated from the code, drift-tested).
- Quote reminder: one per quote, 48 h before expiry, email and WhatsApp.
- Webhook `GET/POST /api/webhooks/whatsapp`: signature on the raw body, delivered/read/failed by message id, STOP opt-out, rate-limited and idempotent.
- Meta errors for template not approved, not on WhatsApp and outside the window skip the message without retrying. Logs never carry phones or text.
- README section; decisions 15-24 in `docs/decisions.md`.

### Decisions worth a look (details in `docs/decisions.md`)
- Consent covers only the customer's own profile phone; address phones are never messaged, and changing the phone ends consent.
- Customers who decline a quote get no WhatsApp.
- Reminders skip quotes sent less than 24 h earlier.
- Webhook limit is 1200 requests a minute.

### What you need to do
1. **Meta account:** create a Meta Business account and a WhatsApp Business Account (WABA); add and verify a phone number.
2. **Credentials:** make a permanent system-user token (`whatsapp_business_messaging` permission), then note the phone number ID, WABA ID and the app secret.
3. **Templates:** register the 13 templates from `docs/whatsapp-templates.md` (category Utility, language English, dynamic URL button `<storefront origin>/{{1}}`) and wait for approval.
4. **Env vars on the host:** `NOTIFY_WHATSAPP_MODE=cloud`, `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_WABA_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN` (any long random string), `OWNER_ALERT_WHATSAPP`. Production needs `cloud` or `none`; the API will not boot with `local`.
5. **Webhook:** in the Meta app set the callback to `https://<api host>/api/webhooks/whatsapp` with your verify token and subscribe to `messages`.
6. **Storefront:** add the WhatsApp opt-in checkbox (`whatsappOptIn`) to sign-up, profile, checkout and enquiry forms.
7. **Review and push:** `.claude/settings.json` has an uncommitted change that I left alone. Push the branch and open the PR yourself.
