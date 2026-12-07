---
name: new-endpoint
description: Add a backend API endpoint the layered way (model, service, controller, route, OpenAPI, tests).
argument-hint: "[METHOD /api/path] [what it does]"
disable-model-invocation: true
---
Add this endpoint: $ARGUMENTS

Follow CLAUDE.md and AGENTS.md. Work in plan mode first:

1. Read the closest existing route, controller and test for this domain and say which you will copy.
2. Propose the plan: request/response JSON, status codes, auth (guest/customer/owner, CSRF), and the exact files per layer. Wait for my OK.
3. Then implement in this order, keeping each layer to its job:
   - model: fields/enums/indexes only if needed
   - service in `src/services/<domain>.service.js`: business rules and DB queries
   - controller: validate input, call the service, return `ApiResponse`
   - route: middleware chain + controller, mounted through `mountApi`
   - `docs/openapi.json`: path, schemas, errors
   - tests in `tests/<domain>.test.js`: happy path, 400, 401, 403 role, 403 CSRF, 404 not-owned, X-Request-Id
4. Run that test file, then `npm test`. Summarise the diff. Do not commit.
