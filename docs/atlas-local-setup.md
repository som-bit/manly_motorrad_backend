# Connect the local API to MongoDB Atlas

This walkthrough uses the existing Manly Motorrad Atlas project and `Cluster0`. Run a separate local API on port 8004 and a storefront on port 3015. The disposable demo can keep running on ports 8002 and 3013. Each pair uses its own MongoDB data.

## 1. Give the local app access

1. In Atlas, confirm that `Cluster0` is active. Go to **Security → Database & Network Access → Database Users**. Create or select an application database user. For a new user, use a name such as `manly_staging_app` and a generated password.
2. Under **Specific Privileges**, grant `readWrite` for database `manly_motorrad_staging`. Leave the collection field empty so the app can access its account, session, catalog, and other collections. Restrict the user to `Cluster0` if the option is available.
3. Under **IP Access List**, allow your Mac's current public IP. A changed public IP can require updating the entry.
4. Go to **Clusters → Cluster0 → Connect → Drivers → Node.js**. Copy the connection string and replace its password placeholder. Percent-encode reserved characters in the password itself. Keep the username and authentication parameters from the Atlas URI.

See [Atlas database users](https://www.mongodb.com/docs/atlas/security-add-mongodb-users/), [driver connections](https://www.mongodb.com/docs/atlas/driver-connection/) and [connection troubleshooting](https://www.mongodb.com/docs/atlas/troubleshoot-connection/).

## 2. Start the API

Save these settings in the backend repo's Git-ignored `.env.atlas.local`. The local setup template may already exist. Paste the real URI in the editor and keep it out of chat, terminal history, and frontend configuration.

```dotenv
MONGODB_URL=""
MONGODB_DB_NAME=manly_motorrad_staging
PORT=8004
NODE_ENV=development
STOREFRONT_ORIGINS=http://localhost:3015
CORS_ORIGIN=http://localhost:3015
MANLY_DEBUG=1
ENABLE_SWAGGER=1
```

```zsh
cd ~/Projects/manly_motorrad_backend
export PATH="/usr/local/bin:$PATH"
chmod 600 .env.atlas.local
node --env-file=.env.atlas.local src/index.js
```

Use a fresh Terminal tab with no conflicting exported database settings. The configured API should emit `db.connected` and `api.listening` for port 8004. Verify from another tab:

```zsh
curl -fsS http://127.0.0.1:8004/readyz
curl -fsS http://127.0.0.1:8004/api/catalog/products
```

Expect `{"status":"ready"}` from the first call and a catalog response from the second. A fresh database can return an empty catalog. If the first check fails, review the Atlas IP list, database credentials, and URI encoding. If readiness passes but the catalog read fails, confirm the application user's permissions on the database named in the env file.

## 3. Start the Atlas-backed storefront

```zsh
cd ~/Projects/manly-motorrad
export PATH="/usr/local/bin:$PATH"
CATALOG_MODE=api CATALOG_DIST_DIR=.next-fixture MANLY_DEBUG=1 \
  API_UPSTREAM_ORIGIN=http://127.0.0.1:8004 \
  CATALOG_API_BASE_URL=http://127.0.0.1:8004 \
  npm run dev -- --hostname 127.0.0.1 --port 3015
```

Use [localhost:3015/catalog](http://localhost:3015/catalog) so the browser origin matches the API configuration. The new storefront can start with an empty catalog and no accounts. The fixture owner and products on port 3013 belong to the disposable demo. See the [owner provisioning runbook](owner-provisioning.md) before assigning an owner in Atlas.

For a persistence check after provisioning, publish one approved staging test listing, verify its public product page, restart the port-8004 API, and reload the same product page. See the [owner workshop guide](owner-workshop.md) for the expected form behavior.
