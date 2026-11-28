# Manly Motorrad API

This is the Express and Mongoose API for Manly Motorrad’s
carbon-fibre motorcycle parts. The PR base is `main`.

## How to work

- Treat my task request as approval for the full in-scope batch.
  Inspect routes, controllers, models, and callers. Edit the code,
  run tests and audits, start or reuse disposable local services, seed
  test data, and fix regressions without asking between steps.
- Give a short progress update for substantial work, then continue.
  Make reasonable, reversible implementation decisions yourself and
  mention decisions that affect my review in the handoff.
- Work on a feature branch and preserve my existing worktree changes.
  Reuse existing routes, middleware, and models where they fit.
- Coordinate directly with the frontend agent on endpoint, payload,
  response, and error details. An additive endpoint requested by the
  task can proceed within that task. Ask me before breaking an
  existing contract or changing role permissions beyond the request.
- Use disposable data for verification. For owner features, test the
  permitted action, guest and customer denial, and the public result.
  Share a copy-ready API handoff with the frontend agent and leave the
  local test API running when it needs it.
- Ask before destructive operations, hosted deployments or migrations,
  provisioning real accounts, or sending external messages. Get my
  approval before committing, pushing, or opening a PR. I review and
  merge.
- If a tool or sandbox requires permission, explain the actual blocker
  and continue any independent work while waiting.
  