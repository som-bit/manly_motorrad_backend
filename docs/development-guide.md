# Manly Motorrad development guide

## Run the two apps

Use two full-size Terminal tabs for the servers and keep VS Code open for file review. Run `node -v` first. On the Mac used for this project, Homebrew Node 25 fails to load `libsimdjson.29.dylib`, while `/usr/local/bin/node` is a working Node 22. Prepend `/usr/local/bin` for each terminal session. If your Node 22 is elsewhere, use its bin directory instead.

In the API tab:

```sh
export PATH="/usr/local/bin:$PATH"
node -v
cd ~/Projects/manly_motorrad_backend
npm run account:demo
```

In the storefront tab:

```sh
export PATH="/usr/local/bin:$PATH"
node -v
cd ~/Projects/manly-motorrad
CATALOG_MODE=api API_UPSTREAM_ORIGIN=http://127.0.0.1:8002 \
  CATALOG_API_BASE_URL=http://127.0.0.1:8002 npm run dev -- --port 3013
```

Install locked dependencies with `npm ci` in either repo if its dependencies are missing. The first run of the API fixture can download a MongoDB binary. The demo creates a fresh disposable database with seeded accounts and catalogue entries. Restarting it resets the data. The fixture expects the storefront at `http://localhost:3013` for password-reset links. If a port is already occupied, check which process owns it before deciding whether to reuse or stop it. Use `localhost` consistently in the browser so you keep the same cookie.

| Check | Expected result |
| --- | --- |
| `curl -i http://127.0.0.1:8002/readyz` | `200` and `status: ready` |
| Open `http://localhost:3013/catalog` | Seeded parts render |
| Open `http://localhost:3013/admin` as a guest | Redirect to login |
| Sign in as `review-customer` with `Review-customer-2026` and open `/admin` | Customer cannot enter |
| Sign in as `review-owner` with `Review-owner-2026` and open `/admin` | Owner workshop opens |

Use the seeded credentials only with this local fixture. For a persistent development database, configure a separate development `MONGODB_URL` and `MONGODB_DB_NAME` before using the backend's normal start command.

## Trace a request through the code

| Question | Frontend entry | Backend entry |
| --- | --- | --- |
| What is visible in the public catalogue? | `src/app/catalog/page.tsx` and `src/lib/catalog-client.ts` | `src/routes/catalog_routes/catalog.routes.js`, its controller, and `src/models/product.models.js` |
| Who is signed in? | `src/app/api/users/[...path]/route.ts` and `src/lib/auth-server.ts` | `src/routes/user_routes/user.routes.js`, authentication middleware and the session model |
| Who can publish? | `/admin/products/new` and the fixed publishing proxy | `/api/products/publish`, owner authorization, publish controller and the product model |

Trace each flow in the browser's Network tab or with `curl`. The Next.js storefront renders pages and forwards browser account and publishing requests under its own origin. Express authenticates the session and enforces authorization. Mongoose reads and writes MongoDB. Both roles use the same session mechanism. The deciding difference is whether the API grants an owner-only action. Try opening `/admin` as a guest, a customer and the owner to see the difference.

Start performance work with one repeatable measurement. For a slow catalogue page, record the browser request and compare it with the direct API call using the same filters and data. Check for duplicate requests and large responses before adding caching. If the query is slow, run `explain('executionStats')` against a development dataset and compare documents examined with documents returned. Recheck the same scenario after each change.

MongoDB is already used by the real API, the demo and the tests. Keep it for the current work. When checkout is designed, write down the rules for stock reservation, order creation and repeated payment notifications. Compare MongoDB transactions and PostgreSQL against those rules and the team's operating cost. Make that decision with evidence from the order flow.

## Coordinate the agents in VS Code

Keep Terminal for `npm`, `curl` and `git`. Run Codex in separate full-size Terminal tabs or open each repo in its own VS Code window and maximize the terminal panel. Keep one milestone note in this `docs/` directory as the shared handoff. Both tasks should point to the same file. Use `docs/store-settings-api.md` as an example of a reusable contract.

1. Write one user journey and three or four pass/fail checks before assigning work. For example, an owner saves a support email, a guest sees it, a customer gets denied if they try to edit it and an empty email hides the contact link.
2. Ask the backend agent to inspect the existing implementation, own the API and database, and write the exact contract. Include the method, path, request and response, error cases and authorization. Ask the frontend agent to trace the same journey and inspect the existing UI while the contract is being confirmed.
3. Once the contract is available, let both agents implement within their own repo. Ask for short handoffs with changed files, runnable commands, actual test results and open questions. Keep the contract updated if either side finds a mismatch.
4. Run the same journey yourself with both roles. Review the smallest relevant diff in VS Code and ask the agent to explain the request from page to database in five bullets. Approve the change when you can reproduce the result and explain the boundary.

Copy this structure into the milestone note:

```text
Goal and user journey
Frontend owner and backend owner
API contract and source paths
Local run commands and seeded data
Acceptance checks with actual results
Decisions with reasons
Open work, reviewer and commit links
```

`AGENTS.md` holds stable instructions for Codex. API contract docs tell both repos how to interact. Milestone notes capture what changed, why and how to verify it. Keep short summaries in Git alongside the code and use terminal output as supporting evidence when needed.

## Request tracing and Swagger

See [request-tracing.md](request-tracing.md) for the debug switches, request IDs, Swagger UI, and release logging behavior.

## Owner workshop and Atlas

- [Owner workshop](owner-workshop.md) covers the form states, publishing request and review checks.
- [Local Atlas setup](atlas-local-setup.md) runs a persistent database alongside the disposable demo.
