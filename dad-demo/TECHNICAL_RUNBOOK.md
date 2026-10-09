# Premier Intake — Technical Handoff Runbook

This document is for maintenance and recovery. Do not store passwords, API keys, or database credentials in this repository.

## Production components

- Vercel hosts the application and Python API routes.
- Postgres stores shared shipment snapshots, revisions, tombstones, and completion history.
- WooCommerce is the authority for live website products.
- Browser localStorage is a local cache / active-work layer.
- IndexedDB stores browser-side intake photos.
- GitHub Actions runs code checks and Playwright E2E coverage.

## Required environment variables

- `PREMIER_APP_PASSWORD`
- `DATABASE_URL` or `POSTGRES_URL`
- `WC_BASE_URL`
- `WC_CONSUMER_KEY`
- `WC_CONSUMER_SECRET`
- `WC_WRITE_ENABLED=true`

Optional:

- `JINA_API_KEY`
- `PREMIER_IMAGE_RETENTION_DAYS` (default 30) for the shared image store purge

## Production write gate

Website Inventory maintenance and shipment publishing use separate safety boundaries:

- `WC_WRITE_ENABLED=true` allows signed-in Website Inventory edits (title, description, quantity, prices, photos, moving a listing to Trash) and the manual category repair tool.
- `PREMIER_PRODUCTION_WRITES_ENABLED=true` is additionally required for the manifest/shipment publishing path (`/api/woo`) in Vercel production. `/api/products` reports both gates as `writable` and `shipment_writable`; `/api/health` reports them too.

This lets routine listing maintenance stay available while shipment publishing remains in safe testing mode. Set `WC_WRITE_ENABLED=false` to disable all WooCommerce mutations.

## Release checklist

Before treating a production change as ready:

1. **Premier Intake code checks** is green.
2. **Premier Intake E2E smoke** is green.
3. Vercel deployment checks are green.
4. Smoke-test the affected flow in the deployed app.
5. For shared-state changes, test with two signed-in tabs/devices.
6. For write-path changes, test read-only first, then one controlled WooCommerce item before a full shipment.

## Diagnosing "Premier Intake isn't working"

1. Open `https://<deployment>/api/health`. It reports which pieces are configured and whether listing edits and shipment publishing are enabled, without signing in.
2. Signed in, open `https://<deployment>/api/health?deep=1`. It pings the shared database and the WooCommerce API and reports `database_ok` / `woocommerce_ok` with a short detail (latency or the upstream error).
3. Every API response carries an `X-Premier-Request-Id` header, and every error body includes `request_id`. Ask for the id shown in the browser (Network tab, or the error toast where surfaced) and search the Vercel function logs for it.
4. Function logs are one JSON line per event: `error` (endpoint, error type, message), `shipments.save` (shipment id, outcome: saved / conflict / immutable / deleted), `woo.upsert` (sku, action, previous stock, added, photos still to attach), `woo.attach_images` (sku, outcome: attached / kept-existing / pending / rejected / checked), `product.update`, `images.upload`, `auth.failed`. No cookies, passwords, or keys are logged.
5. CI runs on every pull request: Python tests (including the shared-shipment revision tests against a real Postgres), JavaScript syntax, the runtime and history smoke tests, the architecture guard, and the Playwright suite.

## Fast recovery steps

### A deploy introduced a UI regression

1. Disable production writes if they are enabled.
2. Identify the last known-good commit.
3. Revert the bad commit or deploy the previous known-good revision.
4. Confirm dashboard, History, and Website Inventory load correctly.
5. Re-run code checks and E2E.

### WooCommerce updates look wrong

1. Disable `PREMIER_PRODUCTION_WRITES_ENABLED`.
2. Do not retry bulk completion until the affected SKUs are reviewed.
3. Compare the Premier History record with the live WooCommerce product.
4. Correct live products from Website Inventory or WooCommerce admin as appropriate.
5. Fix and test the write-path issue before re-enabling production writes.

### Two devices disagree

1. Stop editing on the older device.
2. Reload both devices.
3. Use the server-backed version with the newest revision.
4. Do not recreate a deleted or completed manifest from stale local state.

### A completed shipment appears active

Completed records should be immutable and open as **View Record**. Do not resume or rerun research on them. Disable production writes if necessary and investigate the History / shared-persistence state before continuing.

## Architecture debt that is not a handoff blocker

These are maintenance improvements, not requirements for normal use:

- consolidate the frontend extension-script chain into clearer modules
- improve per-model WooCommerce batch-sync observability
- move long-lived product images to object storage
- reduce browser CDN dependencies / add local fallbacks

Do not mix these refactors into urgent production fixes unless they directly address the incident.
