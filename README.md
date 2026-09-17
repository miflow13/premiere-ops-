# Premier Intake v0.6 — Persistent Shipments & Inventory Units

This milestone moves Premier Intake's core shipment data out of browser `localStorage`
and into server-side SQLite storage.

## What is now persistent

- Imported shipments
- Original source filename
- Import date/time
- Source spreadsheet row number
- Physical Premier unit ID (`PRI-000001`, etc.)
- Model number
- Item/category
- Original manifest description
- MSRP
- Internal `YOUR COST`
- Retail price
- Premier price
- Condition
- Inventory status
- Serial number field

Close the browser, restart it, or refresh the page: the latest shipment is loaded from
the database.

## Real manifest import

The server accepts:

- `.xlsx`
- `.csv`

The uploaded file itself is parsed on the server with `openpyxl`/CSV rather than relying
on browser-side Excel parsing.

The exact file is fingerprinted with SHA-256. Uploading the same manifest twice does
**not** create duplicate inventory; Premier Intake opens the already-saved shipment.

## Money handling

Prices and costs are stored as integer cents in SQLite rather than floating-point values.

## Safety

This build still does **not** connect to production WooCommerce.

`YOUR COST` remains internal application data.

## Run locally

```bash
cd premier-intake-v0.6-persistence
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
./run.sh
```

Open:

http://localhost:8000

Do not open `index.html` directly with `file://` because this version requires its API.

## Database

The default database is:

`data/premier_intake.db`

For tests or another environment:

```bash
PREMIER_DB_PATH=/path/to/another.db ./run.sh
```

## API added in v0.6

- `GET /api/health`
- `GET /api/shipments`
- `POST /api/shipments/import`
- `GET /api/shipments/{shipment_id}`
- `PATCH /api/shipments/{shipment_id}/models/{model_number}/pricing`
- `PATCH /api/units/{unit_id}`

## Milestone acceptance criteria

Using Premier's `RC50 DD01 08242026 Manifest.xlsx`:

- 35 physical units created
- 26 unique models created
- durable Premier unit IDs created
- repeat upload is deduplicated
- pricing survives a reload/restart
- database remains intact after browser refresh

## What is intentionally next

Photo **files** are still browser-session data in this milestone. The next storage step is
persistent image upload/object storage so front/tag/damage photos survive a refresh too.
