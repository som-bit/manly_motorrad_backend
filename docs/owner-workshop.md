# Owner workshop and product publishing

## Try it in the disposable demo

Run the API and storefront using the [development guide](development-guide.md). Sign in at [the local owner login](http://localhost:3013/owner/login) using the demo account documented there. Open the workshop and choose **Add product**.

| Form state | What the owner sees |
| --- | --- |
| Editing | Enter a confirmed product name, category, availability and stock. Add an approved JPEG, PNG or WebP photo up to 4 MiB. Price, model and lead time can be left blank when unknown. |
| Publishing | The submit action is disabled while the request is pending. |
| Error | The form displays validation or request feedback and retains the entries and selected photo. If publication could not be confirmed, check the catalog before retrying. |
| Published | **View as customer** opens the public product. **Add another product** starts a blank form. **Back to workshop** returns to the owner dashboard. |

## Trace the flow

The storefront submits multipart data to `POST /api/products/publish`. Its proxy checks the owner session, then forwards the request to Express. Express verifies the session and owner role, validates the fields and image, saves the product and returns HTTP 201 with its slug. The public storefront reads the product and photo through the catalog endpoints. Shelf stock stays private.

In DevTools **Network**, copy the publish response's `X-Request-Id`. Search for it in the storefront and API terminals to find the owner-session check, the publish request and its MongoDB operations. See [catalog publishing API](catalog-publish-api.md) for the multipart contract and [request tracing](request-tracing.md) for the log fields.

## Verify the flow

- Sign in as owner, publish a synthetic demo listing and open it as a signed-out customer.
- Return to the success screen and use **Add another product**. Check that the inputs and photo preview start blank.
- Try a duplicate name in the demo and confirm the error leaves the form available for correction.
- Open the workshop as a guest and as a customer to verify both are denied publishing.
- For a persistent database, use the separate [Atlas setup](atlas-local-setup.md) and repeat the restart check there.

## First owner for the Atlas staging preview

1. Register at [the staging storefront signup](http://localhost:3015/signup) using username `staging-owner` and a password you choose. Sign out after signup.
2. From the backend repo, run the following operator command on the Mac that is allowed to reach Atlas. It looks up only that username in the explicit staging database and calls the existing single-owner provisioner. An existing different owner is a conflict.

```zsh
cd ~/Projects/manly_motorrad_backend
export PATH="/usr/local/bin:$PATH"
node --env-file=.env.atlas.local scripts/provision-staging-owner.js
```

3. Sign in at [staging owner login](http://localhost:3015/owner/login) using that username and signup password. Open [Add product](http://localhost:3015/admin/products/new) and publish an approved synthetic staging listing, for example `Staging Carbon Panel` with an approved test image.
4. Look for HTTP 201 and `products.insertOne`. The publish event records a completed write. Open the customer product page. In Atlas **Data Explorer → manly_motorrad_staging → products**, find the record by slug, such as `{"slug":"staging-carbon-panel"}`. The photo bytes are in the product document, and the public image endpoint serves the photo. The category may be reused if it already existed.
5. A local API readiness check only verifies the connection. Publishing and reopening the product verify the application write and public read. Restart the Atlas-backed API and reload the product to verify that it persists.
