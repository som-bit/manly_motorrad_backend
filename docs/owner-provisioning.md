# Private operator runbook — do not include in frontend handoff

There is no owner signup, promotion API, email allowlist, or embedded owner
credential. Public signup always creates a customer. Existing `isAdmin: true`
accounts map to owner; false/missing maps to customer. User IDs, password hashes
and order references are preserved. No application database migration is run by
tests or startup.

Create/select the owner's existing customer account, verify its identity out of
band, and record its user ID privately. The operator script requires an explicit
MongoDB URI, database name and account ID. It never falls back to MONGODB_URL or
the normal application database name, and does not load a dotenv file.

```sh
OWNER_MONGODB_URI='mongodb://127.0.0.1:27017' \
OWNER_DB_NAME='explicit_database_name' \
npm run owner:provision -- '<existing-user-id>'
```

Supply real credentials through the deployment secret mechanism, not committed
files or command history. This example is not authorization to provision a live
account. Suvrangshu reviews any later live migration/provisioning separately.

The script counts existing admins BEFORE making writes or creating the partial
unique index. If multiple admins exist, it stops and reports a conflict. Resolve
that conflict with Suvrangshu before enforcing the sole-owner index. It refuses
to replace another owner; selecting the same owner is idempotent. The partial
unique index `sole_owner` on isAdmin:true prevents two owners, including concurrent
promotions. The only account mutation is setting isAdmin:true on the selected ID.
No password hash, email, identity or customer document is replaced.

Runtime does not create this constraint automatically: deploying against legacy
multiple-admin data must not silently choose or demote anyone. Run the explicit
conflict audit/provisioning step before enabling owner access on a live deployment.
A concurrent administrator change between the audit and index creation may also
cause index creation to refuse; stop and resolve it rather than dropping data.

Disposable verification: `npm run test:auth` covers successful provisioning,
idempotency, second-owner refusal, database uniqueness, unchanged IDs/hashes,
immediate role enforcement and legacy multiple-admin conflict detection before
index enforcement. It ignores all real database URI variables.
