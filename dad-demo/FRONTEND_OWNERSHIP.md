# Frontend ownership map

Premier Intake intentionally loads a small core plus enhancement scripts. New work should extend the current owner instead of wrapping the same function again.

## Current owners

| Area | Owner | Responsibility |
| --- | --- | --- |
| Core state, routing, importer | `app.js` | Base screens, manifest state, browser Back/Forward history, core render functions |
| Lifecycle hooks | `runtime.js` | Before/after/guard events used by enhancements |
| Guided shipment workflow | `streamlined-v2.js` | Current shipment steps, completion, and final WooCommerce shipment sync through `/api/woo` |
| Product research/details | `product-details-v3.js` | Research orchestration and shipment Product Details rendering |
| Exact-model image research | `image-research.js` | Shared photo-only lookup used by manual items and Inventory |
| Pricing workflow | `pricing-tools.js` + `workflow-polish.js` | Shipment pricing list and recommendation UX |
| Manifest persistence/history | `persistence-pricing.js` + `shared-persistence.js` | Local/shared saves, history, and terminal completed records |
| Inventory data adapter | `site-prices.js` | The sole `/api/products` loader, canonical `inventoryStoreState` keyed by Woo product ID, and the manual `repairPremierManagedCategories()` call |
| Inventory browser | `inventory-browser.js` + `inventory-browser.css` | The sole visible inventory screen, filters, cards, inline editor layout, and styles |
| Listing editor | `live-product-editor.js` | Drafts and the sole post-publish Woo update through `/api/product` |
| Dashboard metrics | `operations-dashboard.js` + `dashboard-insights.js` | Read-only calculations over canonical inventory records |
| Visible dashboard | `dashboard-v2.js` + `dashboard-v2.css` | Dashboard markup, interactions, and appearance |
| Authenticated startup splash | `access-gate.js` + `startup-splash.js` + `startup-splash.css` | Access gate pre-arms a paint-blocking veil; splash owns the once-per-session intro and releases the Dashboard only through its fade |
| Public website fallback | `public-site-bridge.js` | Published-only, read-only inventory fallback when the Woo API is unavailable |
| Write authorization | `write-auth.js` | Session/write readiness and listing-update guard UI |

## Inventory invariants

- `#inventory-browser` is the only visible post-publish inventory screen.
- `site-prices.js` is the only module that calls `/api/products` or owns inventory records.
- `openInventoryBrowser(view, options)` is the only feature-level inventory navigation helper. The stale `live-prices` and `price-manager` routes resolve to it.
- Inventory tab changes are view state only and never add browser-history entries.
- `/api/woo` is only for shipment publish/upsert and the manual category repair. `/api/product` is the only post-publish listing-update path.
- Category repair never runs automatically. It is started only from the Inventory tools button, after a confirmation, and is resumable page by page.
- A listing save sends one dirty-field payload and replaces the canonical record with the complete normalized Woo response.
- A folded listing editor is only its `<summary>`. `lpeEditorMarkup` builds the form, the draft, and the photo grid only for ids in `lpeOpenEditors`; opening a folded editor rebuilds just that card with `renderInventoryCard`. Do not render editor bodies for closed cards: their photos download even while hidden.
- Premier manages stock only for products it creates. A shipment that contains a SKU already on the website is a restock: `/api/woo` adds the shipment quantity to the current stock and changes nothing else (title, description, prices, photos, and categories stay as edited in Website Inventory). Each shipment+model carries a `sync_token`, so a retried or double-started sync never adds units twice. Quantity editing in the listing editor is disabled when `manage_stock` is false.

## Rules for future changes

- Prefer `premierRuntime` hooks over replacing global functions.
- Screen changes belong in `show()` so browser history entries stay correct; do not call `history.pushState()` from feature modules.
- Keep dashboard business calculations in `operations-dashboard.js` / `dashboard-insights.js`; keep Dashboard V2 focused on presentation.
- Add inventory browse filters to `inventory-browser.js`; do not create another inventory page or loader.
- Keep visible inventory and editor CSS in `inventory-browser.css`, not JavaScript.
- Keep the startup splash visual-only: it may listen to `app:ready`, but it must not own persistence, API loading, or browser-history state.
- Reuse `premierResearchExactModelImages()` for photo-only research instead of adding another `/api/enrich5` image lookup implementation.
- Low-stock warnings are intentionally not part of Premier Intake. Premier commonly receives only one or two units of a model, so a generic “2 or fewer” alert creates noise rather than useful action.
- Completed manifests are immutable history records. Customer-facing changes happen through Inventory.
- Finish & Sync publishes the main photo of every physical unit of a model (first unit first), exactly as taken (`listingPhotoUrl` in `app.js`; there is no background removal), then gallery photos, up to 8 images. Uploads are cached per unit in `state.wooUploadedImages[model].units` so a retried sync never re-uploads.
- Removing an intake photo must emit `photo:removed` so `persistence-pricing.js` updates the browser photo store; otherwise the photo returns on reload.
- Frequent saves (`autosave`, `price-change`, `model-resolved`) coalesce their history write; any read of local history sees the pending row, and any explicit history write supersedes it. The pending entry is a reference to the shipment object, built into a row only when typing pauses (or something reads History). Frequent saves also skip the header's History count refresh until then, so a price keystroke never parses or copies History.
- A visual/theme pass should change CSS and copy, not shipment state or API behavior.
- `updateStats()` (run on every save) only draws Landing and the Shipment screen, and it does nothing while another screen is showing; `show()` redraws both when they open. A `stats:after` listener must therefore only update those two screens. Anything another screen needs live has to be drawn by that screen's own render or route hook.
- The main listing photo has two inputs: `#frontPhoto` (photo library, no `capture`) and `#frontPhotoCamera` (`capture="environment"`). Both call `handleFrontPhoto`. Never put `capture` on an input that should also offer the library; phones then open only the camera.
- Individual items never get a close action. Shipments can be closed without publishing only from the folded **More options** section. An item record that was closed before it was published offers **Start Again**, which prefills a new item; completed records themselves stay immutable.
- A shared-save reply (immutable or conflict) is applied to `state` only while that shipment is still active; otherwise only its History row is refreshed (`applyReply` in `sharedFlushShipment`).
- Bottom-pinned UI (toast, sticky action bars) sits above the phone nav using `--premier-nav-space`, which `dashboard-v2.css` defines. The toast must stay `pointer-events:none` so a hidden toast never swallows taps.
- `access-gate.js` inserts every app script at once with `async=false` (parallel download, in-order execution). The XLSX reader is not a startup script; `ensureXlsx()` in `app.js` loads it when a shipment file is opened. The startup product load belongs to `site-prices.js` (`app:ready`).
