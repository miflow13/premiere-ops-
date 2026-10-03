# Premier Intake — Stability Audit

_Last reviewed: 2026-10-03_

Premier Intake is now a live internal operations application, not the original v0.6 browser/SQLite demo. This document describes the current production architecture and the stability work still worth doing.

## Current workflow

1. Import an XLSX/XLS/CSV shipment manifest.
2. Research unique model numbers against exact-model product sources.
3. Resolve only the models that need human attention.
4. Review shipment information.
5. Price all models from one screen, with current website-price research separated from MSRP.
6. Add listing photos or use verified stock photos. Uploaded appliance photos can be cut out and placed in Premier's showroom background.
7. Perform one final WooCommerce sync.
8. Mark the shipment **Complete** and preserve it as documentation.
9. Make any later customer-facing changes from **Website Inventory** without reopening the completed shipment.

## Production data boundaries

- **Postgres** is the shared authority for shipment snapshots and completion history.
- **localStorage** is a local working/cache layer, not the cross-device authority.
- **IndexedDB** keeps browser-side intake photos available across reloads on the same device.
- **WooCommerce** is the authority for live website products after publication.
- **Premier product image storage** temporarily/publicly serves images that WooCommerce needs to import.

Shared shipment writes use an optimistic revision check. A stale device receives the newer server snapshot rather than silently overwriting it. Completed shipments are immutable on the server.

## Guardrails now in place

- Signed, HttpOnly, SameSite=Strict staff session cookie.
- Live WooCommerce writes require authentication and `WC_WRITE_ENABLED`; Vercel production additionally requires `PREMIER_PRODUCTION_WRITES_ENABLED=true`.
- Exact SKU/model matching for WooCommerce updates.
- Conservative product-research states: found, review, not found, or error.
- Completed shipments cannot regress back into research or active workflow steps.
- Deleted shared shipments use tombstones so stale devices cannot recreate them.
- Product titles are sanitized before research results become listing titles and again at the WooCommerce write boundary.
- CI runs on every pull request: Python tests (shared-shipment revision protocol against a real Postgres service), JavaScript syntax, runtime/history smoke tests, the architecture guard, and the Playwright suite.
- Every API response carries `X-Premier-Request-Id`; handlers log one JSON line per error and per mutation to the Vercel function logs. `/api/health?deep=1` pings Postgres and WooCommerce.
- Shipment publishing honours `PREMIER_PRODUCTION_WRITES_ENABLED`; `/api/products` reports `writable` and `shipment_writable` separately.
- A shipment containing a SKU already on the website is an additive, idempotent restock (`sync_token` in product meta); listing fields are never overwritten by a sync.
- Category repair is a manual, confirmed, resumable Inventory tool, never automatic.
- History rows are keyed by shipment id only; a re-import or repeat individual item never takes over an older record's id.
- Finish & Sync cannot be started twice; research always releases `researchRunning`.
- Listing edits send `expected_date_modified`; `/api/product` refuses a stale copy with 409 and the editor shows the newest listing.
- Local saves survive a full browser (shared saves continue) and history writes are coalesced instead of rewritten per keystroke.
- A 409 merge names the local edits it did not keep; the `pagehide` beacon only sends unsynced work.
- Dead research endpoints (`enrich`, `enrich2`, `enrich3`), the root prototype, the Pages workflow, and the overridden duplicate frontend functions are removed.
- Shared image rows expire after `PREMIER_IMAGE_RETENTION_DAYS` (default 30), purged on upload.

## Highest-value remaining engineering work

### 1. Consolidate the frontend extension chain

The main technical debt is the number of sequential enhancement scripts that wrap global functions such as `show`, `save`, `enrichModel`, and `renderLiveStoreRows`. It works, but behavior depends on script load order and makes regressions easier to introduce.

Refactor toward a small number of explicit modules:

- core state + routing
- shipment/import/research
- pricing + photos
- shared persistence + WooCommerce sync
- Website Inventory
- dashboard + history

Prefer events or named hooks over reassigning global functions.

### 2. Expand regression coverage

Add automated coverage for:

- simultaneous-device revision conflicts
- stale `searching` recovery
- completed-shipment immutability
- WooCommerce payload construction
- partial WooCommerce failures and retries
- image upload/remove lifecycle
- manifest import edge cases
- browser smoke test for the full happy path

### 3. Make WooCommerce batch sync more observable

The current SKU upsert is idempotent enough to retry safely, but the final sync is still a sequence of individual remote mutations. Keep an immutable per-model result log and make retry behavior explicitly target failed models when possible.

### 4. Move long-lived images to object storage

Postgres `BYTEA` is acceptable at the current small scale, and rows now expire after the retention window. Product photos should still eventually move to object storage if volume grows.

### 5. Reduce external browser dependencies

XLSX parsing and background removal currently depend on pinned CDN packages. Vendor critical browser dependencies or add a local fallback before treating the app as offline-tolerant.

## Environment variables

Required for the production application:

- `PREMIER_APP_PASSWORD`
- `DATABASE_URL` or `POSTGRES_URL`
- `WC_BASE_URL`
- `WC_CONSUMER_KEY`
- `WC_CONSUMER_SECRET`
- `WC_WRITE_ENABLED=true`

Production write override:

- `PREMIER_PRODUCTION_WRITES_ENABLED=true` only when live production mutations are intentionally enabled.
- Leave it unset during Dad training or workflow QA so production remains read-only.

Optional:

- `JINA_API_KEY` for stronger product-search discovery.

## Release rule

Do not treat a production change as ready until:

1. GitHub **Premier Intake code checks** is green.
2. GitHub **Premier Intake E2E smoke** is green.
3. Vercel deployment checks are green.
4. The affected workflow is smoke-tested in the deployed app.
5. For changes touching shared state, test once with two signed-in devices/tabs.
