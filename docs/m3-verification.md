# Milestone 3 owner upload verification

Verified on 2026-11-28 with Node 22.13.0 on `feat/m2-customer-owner-auth`, preserving the existing Milestone 1/2 worktree. No commit, push, deployment, invitation, or hosted database operation performed.

- Existing partial controller/schema/router implementation reviewed before changes.
- `sharp` 0.35.5 added for real JPEG/PNG/WebP decoding, with a 16-million-pixel limit, in addition to the 4-MiB multipart file limit. Unsupported/duplicate fields rejected; description retained on the internal product and public catalogue content. Concurrent category creation handles unique-index races.
- Product, publication state and original photo bytes stored atomically in one document. Public JSON serializer unchanged; stock quantities and image storage stay private.
- `node --test tests/catalog-publish.test.js`: 8 passed, 0 failed against isolated MongoDB.
- `npm test`: 39 passed, 0 failed, including all existing auth, catalogue, catalogue-import checks and focused upload checks.
- Upload coverage: unauthenticated/customer denial, owner browser security, immediate guest list/detail/photo, unchanged public keys, private stock, JPEG/PNG/WebP, price on request, optional fitment/lead time, invalid fields/files causing no listing, corrupt/truncated images, duplicate fields/files, non-multipart requests, >4-MiB rejection, exact 4-MiB acceptance, concurrent duplicates (201/409), and unpublished/deleted photo 404.
- `npm audit --omit=dev --json`: zero findings after adding sharp.
- Lockfile root dependencies match package.json; proxy-addr remains 2.0.8.
- `git diff --check`: passed.
- Review harness restarted with updated code using disposable MongoDB, API `http://127.0.0.1:8000`, allowed browser origin `http://localhost:3013`. Unauthenticated `/api/users/me` returned 401; `/api/catalog/products` returned 200 with original review fixtures.
- Exact multipart contract and public relative photo URL sent to frontend Codex; details in `docs/catalog-publish-api.md`.

The disposable API is intentionally left running for the frontend browser check with only seeded local review accounts. Initial test/HTTP attempts blocked by sandbox localhost restrictions were rerun successfully with approved access.

Frontend Codex subsequently reported Chrome owner upload preview and validation-error retention passed, `chrome-review-carbon-panel` published successfully, and incognito guest catalogue/detail photos visibly loaded. Public photo proxy returned 200 image/png with SHA256 matching the upload. Customer add-product route denial and auth regression checks passed. Frontend identified a double-click success-screen navigation issue and is fixing/rechecking it. Only that named synthetic product was removed through the seeded local owner API to allow a repeat browser publish; detail/photo 404 verified, no API restart, categories or accounts removed.

Final Chrome repeat passed after the frontend success-screen fix: repeated Enter during publish retained the confirmation on `/admin/products/new`, displayed `Product published` and `View as customer`, and disabled the published form. `View as customer` opened the product and photo in incognito with guest navigation. The republished synthetic `chrome-review-carbon-panel` and disposable API are left intact for user review. Frontend reports lint, TypeScript, and production build passed after its fix.
