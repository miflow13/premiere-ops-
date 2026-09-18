# Premier Intake — Known Issues Work Branch

Branch: `fix/known-issues-product-data-workflow`

This branch is for the current production issues found after the architecture/refactor merge. Fixes should stay isolated here until regression coverage is added and QA passes.

## KI-01 — Product finder can choose the wrong title / brand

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
