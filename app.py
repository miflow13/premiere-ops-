from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import re
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from openpyxl import load_workbook
from pydantic import BaseModel

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)

DB_PATH = Path(os.environ.get("PREMIER_DB_PATH", DATA_DIR / "premier_intake.db"))

app = FastAPI(title="Premier Intake", version="0.6.0")


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


@contextmanager
def db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    with db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS shipments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                shipment_code TEXT NOT NULL,
                source_filename TEXT NOT NULL,
                file_sha256 TEXT NOT NULL UNIQUE,
                imported_at TEXT NOT NULL,
                row_count INTEGER NOT NULL,
                unique_model_count INTEGER NOT NULL,
                issue_count INTEGER NOT NULL DEFAULT 0,
                headers_json TEXT NOT NULL DEFAULT '[]',
                issues_json TEXT NOT NULL DEFAULT '[]',
                status TEXT NOT NULL DEFAULT 'active'
            );

            CREATE TABLE IF NOT EXISTS inventory_units (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                unit_id TEXT UNIQUE,
                shipment_id INTEGER NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
                source_row INTEGER NOT NULL,
                model_number TEXT NOT NULL,
                item TEXT NOT NULL DEFAULT '',
                description TEXT NOT NULL DEFAULT '',
                msrp_cents INTEGER,
                internal_cost_cents INTEGER,
                retail_price_cents INTEGER,
                premier_price_cents INTEGER,
                condition TEXT NOT NULL DEFAULT 'New',
                status TEXT NOT NULL DEFAULT 'Incoming',
                serial_number TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_units_shipment
                ON inventory_units(shipment_id);

            CREATE INDEX IF NOT EXISTS idx_units_model
                ON inventory_units(model_number);

            CREATE INDEX IF NOT EXISTS idx_units_status
                ON inventory_units(status);
            """
        )


init_db()


def normalize_header(value: Any) -> str:
    return re.sub(r"\s+", " ", str(value or "").strip().lower())


def normalize_model(value: Any) -> str:
    return re.sub(r"\s+", "", str(value or "").strip().upper())


def find_header(headers: list[Any], aliases: list[str]) -> int:
    normalized = [normalize_header(h) for h in headers]
    for alias in aliases:
        wanted = normalize_header(alias)
        if wanted in normalized:
            return normalized.index(wanted)
    return -1


def money_to_cents(value: Any) -> int | None:
    if value is None or value == "":
        return None
    if isinstance(value, str):
        value = value.replace("$", "").replace(",", "").strip()
        if not value:
            return None
    try:
        amount = Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    except (InvalidOperation, ValueError):
        return None
    return int(amount * 100)


def cents_to_money(value: int | None) -> float | None:
    if value is None:
        return None
    return float(Decimal(value) / Decimal(100))


def read_manifest_bytes(filename: str, content: bytes) -> list[list[Any]]:
    lower = filename.lower()

    if lower.endswith(".xlsx"):
        try:
            workbook = load_workbook(
                io.BytesIO(content),
                data_only=True,
                read_only=True,
            )
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Could not read Excel file: {exc}") from exc

        if not workbook.sheetnames:
            raise HTTPException(status_code=400, detail="The workbook has no worksheets.")

        sheet = workbook[workbook.sheetnames[0]]
        return [list(row) for row in sheet.iter_rows(values_only=True) if any(v is not None for v in row)]

    if lower.endswith(".csv"):
        try:
            text = content.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = content.decode("latin-1")
        return [row for row in csv.reader(io.StringIO(text)) if any(str(v).strip() for v in row)]

    raise HTTPException(
        status_code=415,
        detail="Premier Intake currently accepts the original .xlsx or .csv manifest.",
    )


def parse_manifest_rows(rows: list[list[Any]]) -> dict[str, Any]:
    if len(rows) < 2:
        raise HTTPException(status_code=400, detail="The manifest has no inventory rows.")

    headers = [str(v or "").strip() for v in rows[0]]

    model_i = find_header(headers, ["Model#", "Model", "Model Number", "model_number"])
    item_i = find_header(headers, ["Item", "Category", "Type"])
    desc_i = find_header(headers, ["Description", "Desc"])
    msrp_i = find_header(headers, ["MSRP", "Retail", "Retail Price"])
    cost_i = find_header(headers, ["YOUR COST", "Your Cost", "Cost", "Unit Cost"])

    if model_i < 0:
        raise HTTPException(status_code=400, detail="I could not find a Model# column.")

    physical: list[dict[str, Any]] = []
    issues: list[dict[str, Any]] = []

    for offset, row in enumerate(rows[1:], start=2):
        def cell(index: int) -> Any:
            return row[index] if index >= 0 and index < len(row) else None

        model = normalize_model(cell(model_i))
        item = str(cell(item_i) or "").strip() if item_i >= 0 else ""
        description = str(cell(desc_i) or "").strip() if desc_i >= 0 else ""
        msrp_cents = money_to_cents(cell(msrp_i)) if msrp_i >= 0 else None
        cost_cents = money_to_cents(cell(cost_i)) if cost_i >= 0 else None

        row_issues: list[str] = []
        if not model:
            row_issues.append("Missing model number")
        if not item:
            row_issues.append("Missing item/category")
        if not description:
            row_issues.append("Missing description")
        if msrp_i >= 0 and msrp_cents is None:
            row_issues.append("Invalid MSRP")
        if cost_i >= 0 and cost_cents is None:
            row_issues.append("Invalid cost")

        if row_issues:
            issues.append(
                {
                    "row": offset,
                    "model": model or "(blank)",
                    "issues": row_issues,
                }
            )

        # Rows with no model cannot become inventory units.
        if not model:
            continue

        physical.append(
            {
                "source_row": offset,
                "model_number": model,
                "item": item or "Unknown",
                "description": description or item or "Unknown",
                "msrp_cents": msrp_cents,
                "internal_cost_cents": cost_cents,
            }
        )

    if not physical:
        raise HTTPException(status_code=400, detail="No rows with model numbers were found.")

    grouped: dict[str, dict[str, Any]] = {}
    for row in physical:
        model = row["model_number"]
        if model not in grouped:
            grouped[model] = {
                "item": row["item"],
                "description": row["description"],
                "msrp_cents": row["msrp_cents"],
                "internal_cost_cents": row["internal_cost_cents"],
                "qty": 0,
                "source_rows": [],
                "conflicts": set(),
            }
        group = grouped[model]
        group["qty"] += 1
        group["source_rows"].append(row["source_row"])

        if group["item"] != row["item"]:
            group["conflicts"].add("item/category")
        if group["description"] != row["description"]:
            group["conflicts"].add("description")
        if group["msrp_cents"] != row["msrp_cents"]:
            group["conflicts"].add("MSRP")
        if group["internal_cost_cents"] != row["internal_cost_cents"]:
            group["conflicts"].add("cost")

    conflict_count = sum(1 for group in grouped.values() if group["conflicts"])

    return {
        "headers": headers,
        "physical": physical,
        "issues": issues,
        "unique_models": len(grouped),
        "issue_count": len(issues) + conflict_count,
    }


def shipment_row_to_summary(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "shipment_code": row["shipment_code"],
        "source_filename": row["source_filename"],
        "imported_at": row["imported_at"],
        "row_count": row["row_count"],
        "unique_model_count": row["unique_model_count"],
        "issue_count": row["issue_count"],
        "status": row["status"],
    }


def build_shipment_detail(conn: sqlite3.Connection, shipment_id: int) -> dict[str, Any]:
    shipment = conn.execute(
        "SELECT * FROM shipments WHERE id = ?",
        (shipment_id,),
    ).fetchone()

    if shipment is None:
        raise HTTPException(status_code=404, detail="Shipment not found.")

    unit_rows = conn.execute(
        """
        SELECT *
        FROM inventory_units
        WHERE shipment_id = ?
        ORDER BY source_row ASC, id ASC
        """,
        (shipment_id,),
    ).fetchall()

    units = []
    grouped: dict[str, dict[str, Any]] = {}

    for row in unit_rows:
        unit = {
            "id": row["id"],
            "unit_id": row["unit_id"],
            "shipment_id": row["shipment_id"],
            "source_row": row["source_row"],
            "model": row["model_number"],
            "type": row["item"],
            "desc": row["description"],
            "msrp": cents_to_money(row["msrp_cents"]),
            "cost": cents_to_money(row["internal_cost_cents"]),
            "retail": cents_to_money(row["retail_price_cents"]),
            "premier": cents_to_money(row["premier_price_cents"]),
            "condition": row["condition"],
            "status": row["status"],
            "serial_number": row["serial_number"],
        }
        units.append(unit)

        model = row["model_number"]
        if model not in grouped:
            grouped[model] = {
                "model": model,
                "type": row["item"],
                "desc": row["description"],
                "qty": 0,
                "msrp": cents_to_money(row["msrp_cents"]),
                "cost": cents_to_money(row["internal_cost_cents"]),
                "retail": cents_to_money(row["retail_price_cents"]),
                "premier": cents_to_money(row["premier_price_cents"]),
                "sourceRows": [],
                "conflicts": set(),
                "row_warn": False,
            }

        group = grouped[model]
        group["qty"] += 1
        group["sourceRows"].append(row["source_row"])

        if group["type"] != row["item"]:
            group["conflicts"].add("item/category")
        if group["desc"] != row["description"]:
            group["conflicts"].add("description")
        if group["msrp"] != cents_to_money(row["msrp_cents"]):
            group["conflicts"].add("MSRP")
        if group["cost"] != cents_to_money(row["internal_cost_cents"]):
            group["conflicts"].add("cost")

    issues = json.loads(shipment["issues_json"] or "[]")
    issue_rows = {i.get("row") for i in issues}
    for group in grouped.values():
        if any(row in issue_rows for row in group["sourceRows"]):
            group["row_warn"] = True

    models = []
    for group in grouped.values():
        conflicts = sorted(group.pop("conflicts"))
        group["conflicts"] = conflicts
        group["status"] = "warn" if conflicts or group.pop("row_warn") else "good"
        models.append(group)

    priced_units = sum(1 for unit in units if unit["premier"] is not None)

    return {
        "shipment": shipment_row_to_summary(shipment),
        "report": {
            "rowCount": shipment["row_count"],
            "uniqueModels": shipment["unique_model_count"],
            "issueCount": shipment["issue_count"],
            "headers": json.loads(shipment["headers_json"] or "[]"),
            "issues": issues,
        },
        "models": models,
        "units": units,
        "stats": {
            "incoming": len(units),
            "need_prices": sum(1 for model in models if model["premier"] is None),
            "priced_units": priced_units,
        },
    }


@app.get("/api/health")
def health():
    return {"ok": True, "version": "0.6.0"}


@app.get("/api/shipments")
def list_shipments():
    with db() as conn:
        rows = conn.execute(
            "SELECT * FROM shipments ORDER BY imported_at DESC, id DESC"
        ).fetchall()
        return [shipment_row_to_summary(row) for row in rows]


@app.get("/api/shipments/{shipment_id}")
def get_shipment(shipment_id: int):
    with db() as conn:
        return build_shipment_detail(conn, shipment_id)


@app.post("/api/shipments/import")
async def import_shipment(file: UploadFile = File(...)):
    filename = file.filename or "manifest"
    raw = await file.read()

    if not raw:
        raise HTTPException(status_code=400, detail="The uploaded manifest is empty.")

    digest = hashlib.sha256(raw).hexdigest()

    with db() as conn:
        existing = conn.execute(
            "SELECT id FROM shipments WHERE file_sha256 = ?",
            (digest,),
        ).fetchone()
        if existing is not None:
            detail = build_shipment_detail(conn, existing["id"])
            detail["duplicate"] = True
            return detail

    rows = read_manifest_bytes(filename, raw)
    parsed = parse_manifest_rows(rows)

    shipment_code = Path(filename).stem.strip() or "Shipment"
    now = utc_now()

    with db() as conn:
        cursor = conn.execute(
            """
            INSERT INTO shipments (
                shipment_code, source_filename, file_sha256, imported_at,
                row_count, unique_model_count, issue_count,
                headers_json, issues_json
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                shipment_code,
                filename,
                digest,
                now,
                len(parsed["physical"]),
                parsed["unique_models"],
                parsed["issue_count"],
                json.dumps(parsed["headers"]),
                json.dumps(parsed["issues"]),
            ),
        )
        shipment_id = cursor.lastrowid

        for physical in parsed["physical"]:
            unit_cursor = conn.execute(
                """
                INSERT INTO inventory_units (
                    unit_id, shipment_id, source_row, model_number,
                    item, description, msrp_cents, internal_cost_cents,
                    created_at, updated_at
                )
                VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    shipment_id,
                    physical["source_row"],
                    physical["model_number"],
                    physical["item"],
                    physical["description"],
                    physical["msrp_cents"],
                    physical["internal_cost_cents"],
                    now,
                    now,
                ),
            )
            unit_pk = unit_cursor.lastrowid
            unit_id = f"PRI-{unit_pk:06d}"
            conn.execute(
                "UPDATE inventory_units SET unit_id = ? WHERE id = ?",
                (unit_id, unit_pk),
            )

        detail = build_shipment_detail(conn, shipment_id)
        detail["duplicate"] = False
        return detail


class PricingUpdate(BaseModel):
    retail: float | None = None
    premier: float | None = None


@app.patch("/api/shipments/{shipment_id}/models/{model_number}/pricing")
def update_model_pricing(shipment_id: int, model_number: str, update: PricingUpdate):
    model = normalize_model(model_number)
    retail_cents = money_to_cents(update.retail)
    premier_cents = money_to_cents(update.premier)

    if update.retail is not None and retail_cents is None:
        raise HTTPException(status_code=400, detail="Retail price is invalid.")
    if update.premier is not None and premier_cents is None:
        raise HTTPException(status_code=400, detail="Premier price is invalid.")
    if retail_cents is not None and retail_cents < 0:
        raise HTTPException(status_code=400, detail="Retail price cannot be negative.")
    if premier_cents is not None and premier_cents < 0:
        raise HTTPException(status_code=400, detail="Premier price cannot be negative.")

    with db() as conn:
        exists = conn.execute(
            "SELECT id FROM shipments WHERE id = ?",
            (shipment_id,),
        ).fetchone()
        if exists is None:
            raise HTTPException(status_code=404, detail="Shipment not found.")

        rows = conn.execute(
            """
            SELECT id
            FROM inventory_units
            WHERE shipment_id = ? AND model_number = ?
            """,
            (shipment_id, model),
        ).fetchall()

        if not rows:
            raise HTTPException(status_code=404, detail="Model not found in this shipment.")

        conn.execute(
            """
            UPDATE inventory_units
            SET retail_price_cents = ?, premier_price_cents = ?, updated_at = ?
            WHERE shipment_id = ? AND model_number = ?
            """,
            (retail_cents, premier_cents, utc_now(), shipment_id, model),
        )

        return {
            "ok": True,
            "updated_units": len(rows),
            "model": model,
            "retail": cents_to_money(retail_cents),
            "premier": cents_to_money(premier_cents),
        }


class UnitUpdate(BaseModel):
    status: str | None = None
    condition: str | None = None
    serial_number: str | None = None
    retail: float | None = None
    premier: float | None = None


@app.patch("/api/units/{unit_id}")
def update_unit(unit_id: str, update: UnitUpdate):
    allowed_statuses = {
        "Incoming",
        "Needs Photos",
        "Needs Pricing",
        "Ready for Review",
        "Published",
        "Sold",
        "On Hold",
        "Delivered",
        "Needs Repair",
    }

    fields = []
    values: list[Any] = []

    if update.status is not None:
        if update.status not in allowed_statuses:
            raise HTTPException(status_code=400, detail="Unsupported inventory status.")
        fields.append("status = ?")
        values.append(update.status)

    if update.condition is not None:
        fields.append("condition = ?")
        values.append(update.condition.strip() or "New")

    if update.serial_number is not None:
        fields.append("serial_number = ?")
        values.append(update.serial_number.strip() or None)

    if update.retail is not None:
        cents = money_to_cents(update.retail)
        if cents is None or cents < 0:
            raise HTTPException(status_code=400, detail="Retail price is invalid.")
        fields.append("retail_price_cents = ?")
        values.append(cents)

    if update.premier is not None:
        cents = money_to_cents(update.premier)
        if cents is None or cents < 0:
            raise HTTPException(status_code=400, detail="Premier price is invalid.")
        fields.append("premier_price_cents = ?")
        values.append(cents)

    if not fields:
        raise HTTPException(status_code=400, detail="No changes were provided.")

    fields.append("updated_at = ?")
    values.append(utc_now())
    values.append(unit_id)

    with db() as conn:
        current = conn.execute(
            "SELECT shipment_id FROM inventory_units WHERE unit_id = ?",
            (unit_id,),
        ).fetchone()
        if current is None:
            raise HTTPException(status_code=404, detail="Unit not found.")

        conn.execute(
            f"UPDATE inventory_units SET {', '.join(fields)} WHERE unit_id = ?",
            values,
        )
        return build_shipment_detail(conn, current["shipment_id"])


@app.get("/")
def index():
    return FileResponse(BASE_DIR / "index.html")


# Static mount comes last so API routes win.
app.mount("/", StaticFiles(directory=BASE_DIR, html=True), name="frontend")
