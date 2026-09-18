# Premier Intake — Known Issues Work Branch

Branch: `fix/known-issues-product-data-workflow`

This branch is for the current production issues found after the architecture/refactor merge. Fixes should stay isolated here until regression coverage is added and QA passes.

## KI-01 — Product finder can choose the wrong title / brand

**Status: Fixed in branch · pending manual QA**

### Symptom
Exact-model research can still surface:
- the wrong product title
- an incorrect brand
- retailer/store names appended to the product name
- page-title or SEO text instead of the actual product name

### Expected behavior
- Model number remains the strongest identity signal.
- Manufacturer/exact-model sources outrank retailer SEO titles.
- Brand must be validated against the exact product/model, not inferred from arbitrary page text.
- Retailer/store/site names must never become part of the Premier customer-facing title.
- Weak or conflicting matches go to **Needs review** instead of silently publishing.

### Acceptance criteria
- Known retailer suffixes are removed.
- Cross-brand exact-model conflicts are rejected or flagged.
- Product title contains the exact model when the source provides it.
- Manufacturer source wins over retailer title when both are available.
- Regression tests cover incorrect-brand and retailer-title cases.

---

## KI-02 — Photo matching is inconsistent

**Status: Fixed in branch · pending manual QA**

### Symptom
Image research can return:
- people
- advertisements
- lifestyle/editorial imagery
- unrelated products
- weak visual matches

### Expected behavior
- Exact-model product images are preferred.
- Manufacturer product/gallery images outrank retailer/lifestyle images.
- Image candidates must be tied to the exact model or a verified exact-model source.
- Human/advertising/lifestyle-heavy images should be rejected where practical.
- If image confidence is weak, show **Needs review** instead of auto-selecting a bad photo.

### Acceptance criteria
- Exact model appears in image source URL/page context where available.
- Manufacturer/gallery images rank first.
- Obvious people/ads/banner images are filtered.
- Extremely wide banners, tiny thumbnails, logos, and unrelated imagery are filtered.
- No image is safer than a clearly bad image.
- Regression fixture includes unrelated/person/ad image candidates.

---

## KI-03 — Completed manifests still behave as active work

**Status: Fixed in branch · pending E2E/manual QA**

### Symptom
A manifest can be marked complete but later:
- still appear unfinished
- surface warnings or remaining steps
- resume as an active shipment
- behave as if research/workflow never completed

### Expected behavior
Completion is terminal.

Once a shipment is complete:
- it is read-only documentation in Shipment History
- it is marked **Complete**
- it cannot restart research
- it cannot regain workflow warnings
- it cannot become the active shipment again
- future website edits happen only through Website Inventory
- stale devices cannot reopen or overwrite it

### Acceptance criteria
- Completed snapshot is immutable server-side.
- Dashboard does not show a completed shipment as active work.
- History shows **Complete** and **View Record**.
- Opening a completed record does not create work steps.
- Device B cannot reopen a manifest completed by Device A.
- Regression/E2E test reproduces the exact completion/resume flow.

---

## KI-04 — Internet/manufacturer parsing corrupts names and descriptions

**Status: Fixed in branch · pending manual QA**

### Symptom
Research extraction can pull:
- navigation text
- SEO page titles
- retailer names
- duplicated product name fragments
- boilerplate manufacturer copy
- malformed descriptions
- irrelevant surrounding webpage text

### Expected behavior
Product text should be field-specific and source-aware.

Titles:
- short, customer-facing product name
- exact model preserved
- brand normalized
- retailer/site/SEO tails removed

Descriptions:
- product-specific prose only
- no navigation, copyright, store, shipping, finance, review, or advertising boilerplate
- deduplicated and normalized
- manufacturer description preferred when available

### Acceptance criteria
- Parsing uses structured product data before generic page text.
- JSON-LD/Product, OpenGraph, manufacturer metadata, and exact product sections outrank broad text scraping.
- Title and description use separate cleanup logic.
- Boilerplate/domain/store text is removed.
- Poor/empty descriptions do not overwrite a better existing description.
- Regression tests cover malformed page titles and noisy descriptions.

---

## Recommended fix order

1. **KI-01 + KI-04 together** — they share the same research/parsing pipeline.
2. **KI-02** — tighten image candidate verification and ranking.
3. **KI-03** — re-audit completion state from import → sync → history → cross-device reopen.
4. Run Dad workflow smoke test + two-device concurrency test.
5. Manual QA with a mixed-brand 3–5 item manifest before merge to `main`.

## Merge rule

Do not merge this branch until:
- code checks are green
- product-text regression tests are green
- image-selection regression tests are green
- Dad workflow E2E is green
- two-device concurrency E2E is green
- completed manifests are verified read-only in manual QA


## KI-01 / KI-04 implementation notes

Implemented on this branch:

- structured Product JSON-LD is preferred over generic HTML page titles
- H1/OpenGraph product titles outrank generic browser/SEO titles
- manufacturer exact-model identity outranks retailer identity
- exact retailer identity outranks manufacturer sibling/revision-only pages
- manifest brand is used as an identity expectation
- conflicting retailer brands are rejected instead of silently becoming the product brand
- unresolved brand/title conflicts are surfaced as **Needs review**
- retailer prefixes/suffixes, domains, and common SEO title tails are stripped
- descriptions are source-aware; manufacturer/structured copy outranks longer retailer prose
- transaction/navigation/advertising text is removed from descriptions
- duplicate description sentences are removed
- cached older titles/descriptions receive frontend cleanup before listing use
- Product Details shows an explicit warning when sources disagree on identity

Regression coverage now includes:

- Plesser's-style retailer title suffix
- retailer title prefix
- SEO title tails
- JSON-LD vs retailer HTML title priority
- H1 vs generic HTML title priority
- noisy JSON-LD descriptions
- manufacturer vs retailer identity priority
- cross-brand conflicts
- manufacturer description vs longer retailer copy


## KI-02 implementation notes

Implemented on this branch:

- exact-model structured images remain the strongest image evidence
- manufacturer exact-model images outrank retailer images
- obvious lifestyle, advertising, banner, social, and non-product URL patterns are rejected
- OpenGraph/Twitter images remain review candidates but are not automatically selected
- browser quality scoring can no longer promote a weak/review-only candidate into the default photo
- automatic selection requires explicit server-side exact-model approval plus basic size/aspect checks
- weak candidates can still be manually reviewed and selected when they genuinely match
- if all candidates are weak, Premier intentionally shows no automatic stock photo
- research results now expose Jina Search / Jina Reader usage without exposing the API key

Regression coverage now includes:

- lifestyle/ad URL rejection
- weak OpenGraph image requiring manual review
- manufacturer image priority over retailer image
- no-auto-select behavior when only weak images exist
- Jina Search routing when `JINA_API_KEY` is configured
- Jina Reader fallback after a blocked direct page fetch
- structured Jina provider-usage diagnostics


## KI-03 implementation notes

Implemented on this branch:

- successful WooCommerce sync is now the only terminal completion path
- the completed snapshot is saved and flushed before active state is cleared
- completed shipments are removed from the active-manifest slot and moved to History
- **View Record** opens a dedicated read-only documentation screen instead of resuming workflow state
- completed records cannot restart research, pricing, photos, or review steps
- the legacy **Reopen** action was removed
- the legacy pre-sync completion fallback can no longer set `completedAt`
- a stale second device that receives the immutable completed snapshot archives its active copy instead of reopening it
- completed records route future customer-facing changes to Website Inventory

Regression coverage now checks:

- Dad happy path ends in History with no active manifest state
- completed History records open read-only without restoring `state`
- Website Inventory remains reachable from the completed record
- stale Device B cannot reopen a shipment completed by Device A


## Reliability hardening — distinguish Premier auth from upstream 401s

Implemented on this branch:

- the access gate no longer logs staff out merely because any API request returns HTTP 401
- session expiry now requires an explicit `authenticated: false` marker from a Premier-protected endpoint
- protected image/product/market-price endpoints now use that same explicit auth marker
- WooCommerce 401/403 responses from `/api/products` are translated to an upstream gateway error instead of impersonating a Premier login failure
- upstream WooCommerce errors identify `upstream: "woocommerce"` and retain the original `upstream_status` for diagnostics
- regression checks enforce the frontend and backend auth boundary
