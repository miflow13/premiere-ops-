# Premier Intake Frontend Refactor Plan

Branch: `refactor/frontend-architecture`

## Goal

Reduce load-order coupling and make Premier Intake easier to test and maintain without rewriting the working product.

The refactor is intentionally incremental. Production behavior on `main` remains untouched until each phase is tested and merged.

## Invariants

The refactor must preserve these behaviors:

- exact-model product research
- multi-device revision conflict protection
- completed shipments remain immutable documentation records
- WooCommerce writes remain exact-SKU and auth-gated
- Website Inventory remains the only post-publish editing surface
- no automatic restart of completed model research
- existing photos/prices/history remain readable
- mobile workflow remains usable for Dad

## Phase 1 — Runtime lifecycle

Status: **complete**

Introduce one small runtime/event layer and remove direct wrapper chains around the global `show()` router.

Events:

- `app:ready`
- `route:before`
- `route:after`

Route aliases live in the runtime rather than in feature wrappers.

Initial migration targets:

- shipment dashboard
- persistence/history
- Website Inventory
- live product editor
- write authorization UI
- photo flow
- workflow strip
- guided shipment UI
- navigation/photo fixes

## Phase 2 — State/save lifecycle

Status: **complete**

Replace chains that redefine `save()` with explicit persistence hooks.

Target ownership:

- core state: local working snapshot
- shared persistence: server synchronization
- history: documentation snapshots
- photo persistence: browser photo records

A local state save should emit a stable event instead of relying on function replacement order.

## Phase 3 — Rendering ownership

Status: **in progress**

Remove wrappers around render functions such as:

- `renderCatalog`
- `renderReview`
- `renderUnit`
- `renderLiveStoreRows`
- `renderOperationsDashboard`
- `renderPricingList`
- manifest history transforms/render annotations

Each screen should have one primary renderer plus explicit after-render hooks only where necessary.

Completed so far:

- route rendering no longer depends on `show()` wrapper order
- local saves emit `state:before-save` / `state:after-save`
- shared persistence consumes save/flush lifecycle events rather than replacing `save()`
- manifest history dedupe uses history transform/render hooks rather than replacing history functions
- pricing polish consumes `render:pricing:after` rather than replacing the pricing renderer

## Phase 4 — Feature modules

Consolidate the current enhancement-file chain into clearer modules:

1. core/runtime
2. shipment/import
3. research/catalog
4. pricing
5. photos
6. shared persistence
7. WooCommerce sync
8. Website Inventory
9. dashboard/history

## Phase 5 — Regression coverage

Before merging the refactor:

- syntax checks for every JS file
- Python test suite green
- route smoke test
- full shipment happy-path smoke test
- completed-shipment immutability test
- stale `searching` recovery test
- two-device conflict test
- WooCommerce partial-failure retry test
- Website Inventory title/description/photo edit test

## Merge rule

Do not merge the branch until behavior matches `main` and the two-device shipment test passes.
