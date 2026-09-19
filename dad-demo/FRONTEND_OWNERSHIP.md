# Frontend ownership map

Premier Intake intentionally loads a small core plus enhancement scripts. New work should extend the current owner instead of wrapping the same function again.

## Current owners

| Area | Owner | Responsibility |
| --- | --- | --- |
| Core state, routing, importer | `app.js` | Base screens, manifest state, browser Back/Forward history, core render functions |
| Lifecycle hooks | `runtime.js` | Before/after/guard events used by enhancements |
| Guided shipment workflow | `streamlined-v2.js` | Current shipment steps, completion, WooCommerce final sync |
| Product research/details | `product-details-v3.js` | Research orchestration and Product Details rendering |\n| Exact-model image research | `image-research.js` | Shared photo-only lookup used by manual items and Website Inventory |
| Pricing workflow | `pricing-tools.js` + `workflow-polish.js` | Pricing list and recommendation UX |
| Manifest persistence/history | `persistence-pricing.js` + `shared-persistence.js` | Local/shared saves, history, terminal completed records |
| Dashboard data source | `operations-dashboard.js` | Loads Woo/public inventory and exposes dashboard metrics/helpers |
| Dashboard insight helpers | `dashboard-insights.js` | Active-shipment attention, website value, price audit |
| Visible inventory dashboard | `dashboard-v2.js` | Dashboard markup/interactions only |
| Inventory browser | `inventory-browser.js` + `inventory-browser.css` | Reusable All/New/Used/Scratch & Dent/Added This Week browsing views |
| Dashboard appearance | `dashboard-v2.css` | Dashboard V2 styling only |
| Authenticated startup splash | `access-gate.js` + `startup-splash.js` + `startup-splash.css` | Access gate pre-arms a paint-blocking veil; splash owns the once-per-session intro and releases the Dashboard only through its fade |
| Public website fallback | `public-site-bridge.js` | Read-only fallback when WooCommerce API is unavailable |

## Rules for future changes

- Prefer `premierRuntime` hooks over replacing global functions.\n- Screen changes belong in `show()` so browser history entries stay correct; do not call `history.pushState()` from feature modules.
- Keep dashboard business calculations in `operations-dashboard.js` / `dashboard-insights.js`; keep Dashboard V2 focused on presentation.
- Add inventory browse filters to `inventory-browser.js`; do not create separate page implementations for each inventory condition.
- Keep Dashboard V2 CSS out of JavaScript.
- Keep the startup splash visual-only: it may listen to `app:ready`, but it must not own persistence, API loading, or browser-history state.
- Reuse `premierResearchExactModelImages()` for photo-only research instead of adding another `/api/enrich5` image lookup implementation.
- Low-stock warnings are intentionally not part of Premier Intake. Premier commonly receives only one or two units of a model, so a generic “2 or fewer” alert creates noise rather than useful action.
- Completed manifests are immutable history records. Customer-facing changes happen through Website Inventory.
- A visual/theme pass should change CSS and copy, not shipment state or API behavior.
