# Local release review

Use Node.js 22 and npm. Run `npm ci` independently in each project. The frontend catalog preview is read-only. Full-stack cart and owner testing uses API mode with the demo or Atlas backend.

```sh
npm audit
npm audit --omit=dev
npm audit --json > audit.json
```

The backend development watcher uses Node watch mode. The frontend lockfile uses cross-spawn 7.1.0 for its lint tooling. To inspect the resolution in the frontend, run `npm explain cross-spawn`.

The preview catalog includes five source-only workshop highlights from @manlymotorrad. These are separate from the sale catalog. Models, year ranges, prices, and stock for these entries require owner verification.

New owner sessions expire after eight hours. Customer sessions keep their seven-day expiry. Production startup requires exact HTTPS storefront origins. Configure the Atlas connection and a separate database using the backend example environment file. Never add credentials to the frontend environment or commit local environment files.
