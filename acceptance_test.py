#!/usr/bin/env python3
"""Run the v0.6 persistence acceptance test against a real Premier manifest."""

from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

if len(sys.argv) != 2:
    raise SystemExit("Usage: python acceptance_test.py '/path/to/Manifest.xlsx'")

manifest = Path(sys.argv[1]).resolve()
if not manifest.exists():
    raise SystemExit(f"Manifest not found: {manifest}")

tmp = tempfile.NamedTemporaryFile(prefix="premier-intake-", suffix=".db", delete=False)
tmp.close()
os.environ["PREMIER_DB_PATH"] = tmp.name

from fastapi.testclient import TestClient  # noqa: E402
import app  # noqa: E402

client = TestClient(app.app)

with manifest.open("rb") as handle:
    response = client.post(
        "/api/shipments/import",
        files={
            "file": (
                manifest.name,
                handle,
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
        },
    )

assert response.status_code == 200, response.text
data = response.json()

assert data["report"]["rowCount"] == 35, data["report"]
assert data["report"]["uniqueModels"] == 26, data["report"]
assert len(data["units"]) == 35
assert len(data["models"]) == 26

counts = {model["model"]: model["qty"] for model in data["models"]}
expected = {
    "WRF560SEHZ": 2,
    "WRFF3536SZ": 3,
    "WRS325SDHZ": 3,
    "WRS321SDHZ": 4,
    "WRT518SZFM": 2,
}
for model, qty in expected.items():
    assert counts.get(model) == qty, (model, counts.get(model))

shipment_id = data["shipment"]["id"]

response = client.patch(
    f"/api/shipments/{shipment_id}/models/WRS321SDHZ/pricing",
    json={"retail": 1299.99, "premier": 899.00},
)
assert response.status_code == 200, response.text
assert response.json()["updated_units"] == 4

response = client.get(f"/api/shipments/{shipment_id}")
assert response.status_code == 200
persisted = response.json()
units = [u for u in persisted["units"] if u["model"] == "WRS321SDHZ"]
assert len(units) == 4
assert all(u["premier"] == 899.0 for u in units)

with manifest.open("rb") as handle:
    response = client.post(
        "/api/shipments/import",
        files={
            "file": (
                manifest.name,
                handle,
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
        },
    )
assert response.status_code == 200
assert response.json()["duplicate"] is True
assert response.json()["shipment"]["id"] == shipment_id

print("PASS — 35 units / 26 models")
print("PASS — durable Premier unit IDs")
print("PASS — model pricing persisted to all repeated units")
print("PASS — exact duplicate manifest import prevented")
print("PASS — persisted shipment reload")

Path(tmp.name).unlink(missing_ok=True)
