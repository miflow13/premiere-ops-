# Premier Intake

Premier Intake is an internal operations tool for Premier Appliance Solutions. It turns appliance shipment manifests into researched, priced, photographed WooCommerce inventory and preserves completed shipments as documentation.

## Production workflow

1. Import an XLSX/XLS/CSV manifest.
2. Research unique model numbers against exact-model public sources.
3. Resolve only products that need human attention.
4. Review shipment quantities and product information.
5. Price inventory from one list. Current website price, MSRP, internal cost, and Premier price remain distinct.
6. Add listing photos or use verified exact-model stock images. Real appliance photos can generate an AI showcase scene with modern concrete, marble, corrected scene perspective, and realistic lighting; the real photo is kept in the product gallery.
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
- adding/removing/reordering photos
- choosing the main product photo
- AI showcase generation for new photos, with the real appliance photo retained for accuracy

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

- Production stays read-only unless `PREMIER_PRODUCTION_WRITES_ENABLED=true` is also set.
- Leave `PREMIER_PRODUCTION_WRITES_ENABLED` unset during training, QA, or any session where live WooCommerce changes are not intended.

Optional:

- `JINA_API_KEY`
- `OPENAI_API_KEY` — enables AI Showcase photo generation
- `PREMIER_AI_IMAGE_MODEL` — defaults to `gpt-image-2`
- `PREMIER_AI_IMAGE_QUALITY` — defaults to `medium`

Use a dedicated least-privilege WooCommerce API key. Do not use the owner's WordPress password.

## Safety and quality

Live WooCommerce mutations require a signed-in Premier session, `WC_WRITE_ENABLED=true`, and—on Vercel production—`PREMIER_PRODUCTION_WRITES_ENABLED=true`. Product updates use exact WooCommerce SKU/model matching. Research results can be Found, Review, Not Found, or Error; weak model matches are not silently treated as exact.

See [STABILITY_AUDIT.md](./STABILITY_AUDIT.md) for architecture risks and the next recommended hardening work.


## Handoff documentation

- [Dad operating guide](./DAD_HANDOFF.md)
- [Technical handoff runbook](./TECHNICAL_RUNBOOK.md)
- [Stability audit](./STABILITY_AUDIT.md)
