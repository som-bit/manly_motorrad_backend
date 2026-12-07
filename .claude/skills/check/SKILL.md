---
name: check
description: Run the backend done-checklist (tests, syntax, diff review) before saying a task is finished.
disable-model-invocation: true
---
Run the backend finish checklist and report results in a short table (check, pass/fail, note).

1. `git status` and `git diff --stat`: list changed files. Flag any `.env*`, screenshot or generated file.
2. `node --check` on every changed `.js` file.
3. Run the test files for the domains you changed (`node --test tests/<domain>.test.js`), then `npm test`.
4. If any route or schema changed, confirm `docs/openapi.json` was updated and `tests/openapi.test.js` passes.
5. Scan the diff for: business logic in controllers or routes, `console.log`, logged PII/tokens, missing auth/CSRF middleware on new mutations, floats for money.
6. Do not commit. End with "Ready to commit" or the list of what to fix.
