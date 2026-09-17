# Premier Intake dynamic workflow demo

This demo is intentionally not hardcoded to one shipment.

## Flow

1. Upload any XLSX/XLS/CSV manifest containing a recognizable model-number column.
2. The browser importer creates one physical inventory unit per manifest row with a model number.
3. Unique model numbers are sent to `api/enrich.py`, which searches public product pages and extracts a product title, description, brand, source, and specifications when an exact model match can be verified.
4. Results are marked Verified, Needs review, or Not found. Missing details are not invented.
5. Retail can start from manifest MSRP; Premier price stays blank until entered.
6. Main photos are processed locally with background removal and a temporary `#2F6FA6` blue background. Photos can be removed and replaced.
7. `api/woo.py` prepares WooCommerce product drafts containing the model/SKU, description, specifications, price, and stock quantity.

Without WooCommerce environment variables, website draft creation is a safe simulation.

## Optional staging WooCommerce variables

- `WC_BASE_URL`
- `WC_CONSUMER_KEY`
- `WC_CONSUMER_SECRET`

Use a staging WooCommerce site and a dedicated least-privilege API key before enabling live draft creation. Do not use the owner's main WordPress password.
