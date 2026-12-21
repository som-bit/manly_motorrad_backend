# Go-live guide

Everything that happens outside the code on the way to taking real orders. Code-side status is in [launch-progress.md](launch-progress.md); the reasons behind each choice are in [decisions.md](decisions.md).

## 1. Payments (Razorpay): go-live checklist

Live mode is only a key swap: no code or schema change. The API accepts `rzp_live_` keys only when `NODE_ENV=production` (a live key anywhere else answers 503), and verifies every webhook signature on the raw body.

1. Complete Razorpay activation (KYC, bank account) and switch the dashboard to **Live mode**. Generate live API keys.
2. **Create the live webhook** (Settings, Webhooks, Add new webhook, in live mode):
   - **URL:** `https://<api host>/api/webhooks/razorpay`
   - **Secret:** a long random string you generate; keep it for step 3.
   - **Events to enable (exactly these four):** `payment.captured`, `order.paid`, `payment.authorized`, `payment.failed`. They are the events the API acts on (`src/controllers/razorpay-webhook.controller.js`). Anything else is acknowledged and ignored; refunds are issued through the API, so refund events are not needed.
   - Test and live webhooks have different secrets.
3. In Render set `RAZORPAY_KEY_ID` (`rzp_live_...`), `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (the secret from step 2) and redeploy.
4. Replays are safe: each event is recorded once in `PaymentEvent` (keyed by event type, order, payment and Razorpay's event id), so Razorpay retrying a delivery never double-applies it.
5. **₹1 live test:** in the owner dashboard create a product priced ₹1 with stock 1 and publish it. From a personal account on the storefront buy it with a real UPI or card payment. Check: the order shows **paid**, the confirmation email arrives, and Razorpay (Live, Payments) shows the captured payment and the webhook delivery succeeded (HTTP 200).
6. **Refund it** (the owner issues the refund; this is the one case where a delivered-looking order is refunded, because it is your own test): owner dashboard, the order, Refund. Check the refund appears in Razorpay and the customer email arrives.
7. Archive the ₹1 product and delete the test order's leftovers if you want a clean sales report.

Refund policy in code: no customer returns. A full refund is only for a parcel that never reaches the customer, issued by the owner.

## 2. Email (Resend)

The API sends order and enquiry email from `NOTIFY_EMAIL_FROM`. In production it **refuses to boot** with a `resend.dev` sender, because Resend's test sender delivers only to the account owner.

1. Create a Resend account and an API key; set `NOTIFY_EMAIL_MODE=resend`, `RESEND_API_KEY`, `NOTIFY_EMAIL_FROM="Manly Motorrad <orders@your-domain>"` and `OWNER_ALERT_EMAIL=manlymotorrad@gmail.com`.
2. In Resend, Domains, Add Domain (use your real domain or a subdomain such as `mail.your-domain`; Singapore or the closest region).
3. Resend then shows the exact DNS records to create. Add them at your DNS host (where the domain's nameservers point). Copy the values from the Resend page, never from memory:
   - **SPF**: a `TXT` record (on the `send` subdomain Resend names) that lets Resend send for you, plus the `MX` record Resend lists for bounce handling.
   - **DKIM**: a `TXT` record at `resend._domainkey` holding the public key. This signs your mail.
   - **DMARC** (recommended): a `TXT` record at `_dmarc`, for example `v=DMARC1; p=none; rua=mailto:manlymotorrad@gmail.com`. Start with `p=none`, check reports for a few weeks, then tighten.
4. Click Verify in Resend; it can take minutes to a few hours. The domain must show **Verified** before launch.
5. Send yourself an order confirmation (the ₹1 test above) and check it lands in the inbox, not spam; in Gmail use "Show original" and confirm `SPF: PASS`, `DKIM: PASS`, `DMARC: PASS`.

Password-reset mail is separate (`AUTH_MAIL_MODE=smtp`); it can use the same Resend account over SMTP (see the README). Without it, password reset is unavailable.

## 3. Product photos (R2) — optional but recommended before launch

Photos in MongoDB work, but a CDN is faster and keeps the database small. Steps:

1. Cloudflare, R2, create a bucket (for example `manly-photos`). Create an API token with Object Read & Write on that bucket; note the account id, access key id and secret.
2. Make the bucket publicly readable through a custom domain (for example `images.your-domain`, add it under the bucket's Public access / Custom domains) or the `r2.dev` URL. This is `R2_PUBLIC_BASE_URL` (https, no trailing slash). The photos are public marketing images; do not upload anything private.
3. In Render set `STORAGE_PROVIDER=r2`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_PUBLIC_BASE_URL`. Redeploy. New uploads now go to R2.
4. Tell the storefront developer that image `url` values may now be absolute CDN URLs and the CDN host must be allowed for images.
5. Move the existing photos (from your machine, never from the app):
   ```sh
   export MAINTENANCE_MONGODB_URI='<atlas uri>' MAINTENANCE_DB_NAME='<database>'
   node scripts/reencode-images.js            # dry run; then --apply (back up first)
   node scripts/migrate-images-to-r2.js       # dry run: lists what would be copied
   R2_ACCOUNT_ID=... R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... R2_BUCKET=... R2_PUBLIC_BASE_URL=... \
     node scripts/migrate-images-to-r2.js --apply
   ```
   Every photo is downloaded again and compared before it is switched over. Check the storefront, then optionally add `--delete-source` to free MongoDB.

## 4. Backups

Atlas continuous backup (cluster, Backup tab) is the primary safety net: turn it on and note its retention. `mongodump` is not required on any machine: the repo has its own export.

```sh
export MAINTENANCE_MONGODB_URI='<atlas uri>' MAINTENANCE_DB_NAME='<database>'
node scripts/backup-db.js                                  # writes backups/<db>-<date>/ (checksummed)
node scripts/restore-db.js --from backups/<folder>         # dry run: verifies checksums, lists what would be restored
```

Routine: before every deploy that changes data (a migration script, `--delete-source`, `cleanup-test-data --apply`) and weekly after launch, run the backup and copy the folder to storage that is private and encrypted (it holds customer data). Keep at least the last four weekly copies. Rehearse a restore once into a scratch database name (`MAINTENANCE_DB_NAME=restore_check`, then `--apply`) so you know it works before you need it. `restore-db.js --apply` refuses a non-empty target; `--replace` empties a collection first, so use it only on purpose.

## 5. Error tracking and logs

- Optional: create a Sentry project and set `SENTRY_DSN`. 5xx and crashes are reported with the request id; no personal data is sent.
- Logs are JSON in Render's log view. `LOG_LEVEL=debug` turns on request lines temporarily (see the README).
- Uptime: point a monitor at `https://<api host>/api/health` (503 when the database is down). Render's own health check uses `/healthz`.

## 6. Domain and CORS

Set `STOREFRONT_ORIGINS=https://<domain>,https://www.<domain>` (exact origins, no trailing slash; the API refuses to boot with anything else) and `TRUST_PROXY=1`. Cookies are `HttpOnly`, `SameSite=Lax` and `Secure` in production, so the storefront and the API should be on the same registrable domain (for example `shop.<domain>` and `api.<domain>`) for the session cookie to be sent.
