# Premier Intake

Premier Intake is an internal operations tool for Premier Appliance Solutions. It turns appliance shipment manifests into researched, priced, photographed WooCommerce inventory and preserves completed shipments as documentation.

## Production workflow

1. Import an XLSX/XLS/CSV manifest.
2. Research unique model numbers against exact-model public sources.
3. Resolve only products that need human attention.
4. Review shipment quantities and product information.
5. Price inventory from one list. Current website price, MSRP, internal cost, and Premier price remain distinct.
6. Add listing photos or use verified exact-model stock images. Main photos can have their background removed and be placed in Premier's showroom scene.
7. Finish once and sync matching SKUs to WooCommerce.
8. The shipment becomes **Complete** and is archived in Shipment History.
9. Any later title, description, price, or photo changes happen through **Website Inventory** without reopening the shipment.

## Website Inventory

Website Inventory reads live WooCommerce products and supports:

- retail and Premier/sale price editing
- title editing
- product description editing
- exact-model description autofill
- bulk fill of missing descriptions
- cleanup of retailer/store names from product titles
- manual, confirmed repair of website categories for Premier-managed listings
- adding/removing/reordering photos
- choosing the main product photo
- background removal + Premier showroom composition for new photos

## Data and synchronization

- Postgres is the shared authority for shipment snapshots/history.
- Shared saves use revision checks so an older device cannot silently overwrite newer work.
- Deleted shipments use tombstones to prevent stale clients from recreating them.
- Completed shipments are immutable documentation records.
- Browser localStorage/IndexedDB are local cache and photo-working layers.

## Required environment variables

- `PREMIER_APP_PASSWORD`
- `DATABASE_URL` or `POSTGRES_URL`
- `WC_BASE_URL`
- `WC_CONSUMER_KEY`
- `WC_CONSUMER_SECRET`
- `WC_WRITE_ENABLED=true`

Production write safety:

- `WC_WRITE_ENABLED=true` enables signed-in Website Inventory edits (title, description, prices, quantity, photos, Trash) and the manual category repair tool.
- Shipment publishing (Finish & Sync, History repair) additionally requires `PREMIER_PRODUCTION_WRITES_ENABLED=true` on Vercel production. Without it the app shows "Complete Test — No Website Changes" and `/api/woo` returns 403.
- Leave `PREMIER_PRODUCTION_WRITES_ENABLED` unset during training, QA, or any session where live WooCommerce changes are not intended. Set `WC_WRITE_ENABLED=false` to stop every WooCommerce mutation.

Optional:

- `JINA_API_KEY`

Use a dedicated least-privilege WooCommerce API key. Do not use the owner's WordPress password.

## Safety and quality

Live WooCommerce mutations require a signed-in Premier session, `WC_WRITE_ENABLED=true`, and—on Vercel production—`PREMIER_PRODUCTION_WRITES_ENABLED=true`. Product updates use exact WooCommerce SKU/model matching. Research results can be Found, Review, Not Found, or Error; weak model matches are not silently treated as exact.

See [STABILITY_AUDIT.md](./STABILITY_AUDIT.md) for architecture risks and the next recommended hardening work.


## Handoff documentation

- [Dad operating guide](./DAD_HANDOFF.md)
- [Technical handoff runbook](./TECHNICAL_RUNBOOK.md)
- [Stability audit](./STABILITY_AUDIT.md)
