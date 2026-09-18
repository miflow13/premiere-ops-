import csv
import datetime as dt
import io
import os
import re


MODEL_ALIASES = (
    "model#",
    "model",
    "model number",
    "mfr model",
    "manufacturer model",
    "model no",
    "model no.",
    "sku",
)

HEADER_ALIASES = {
    "brand": ("brand", "manufacturer", "mfr", "mfg", "make", "manufacturer name"),
    "item": ("item", "category", "type", "product type", "appliance"),
    "description": ("description", "desc", "product description", "item description"),
    "msrp": ("msrp", "retail", "retail price", "list price"),
    "cost": ("your cost", "cost", "unit cost", "dealer cost"),
}


def _text(value):
    if value is None:
        return ""
    if isinstance(value, dt.datetime):
        return value.isoformat(sep=" ")
    if isinstance(value, dt.date):
        return value.isoformat()
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def normalize_header(value):
    return re.sub(r"[_\s]+", " ", _text(value).strip().lower())


def normalize_model(value):
    return re.sub(r"\s+", "", _text(value).strip().upper())


def parse_money(value):
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)):
        return float(value)
    cleaned = re.sub(r"[$,\s]", "", _text(value))
    try:
        return float(cleaned)
    except (TypeError, ValueError):
        return None


def looks_like_model(value):
    value = _text(value).strip().upper()
    if len(value) < 4 or len(value) > 32:
        return False
    if re.fullmatch(r"[$€£]?\d[\d,]*(?:\.\d+)?", value):
        return False
    compact = re.sub(r"[\s._/\-]+", "", value)
    return bool(
        re.fullmatch(r"[A-Z0-9]+", compact)
        and re.search(r"[A-Z]", compact)
        and re.search(r"\d", compact)
    )


def header_index(headers, aliases):
    normalized = [normalize_header(value) for value in headers]
    for alias in aliases:
        try:
            return normalized.index(normalize_header(alias))
        except ValueError:
            pass
    return -1


def detect_manifest_layout(rows):
    for row_index, row in enumerate(rows[:15]):
        values = [normalize_header(value) for value in row]
        for model_index, value in enumerate(values):
            if value in MODEL_ALIASES:
                return {
                    "header_row": row_index,
                    "model_index": model_index,
                    "detected_by": "header",
                    "data_start": row_index + 1,
                }

    max_cols = max((len(row) for row in rows[:25]), default=0)
    best = None
    for col in range(max_cols):
        hits = []
        for row_index, row in enumerate(rows[:25]):
            value = row[col] if col < len(row) else ""
            if looks_like_model(value):
                hits.append(row_index)
        if not hits:
            continue
        run = best_run = 1
        for index in range(1, len(hits)):
            run = run + 1 if hits[index] == hits[index - 1] + 1 else 1
            best_run = max(best_run, run)
        score = len(hits) * 3 + best_run * 2 - (hits[0] or 0) * 0.1
        if best is None or score > best["score"]:
            best = {
                "score": score,
                "model_index": col,
                "first_data_row": hits[0],
            }

    if best is None:
        return {
            "header_row": 0,
            "model_index": -1,
            "detected_by": "none",
            "data_start": 1,
        }

    return {
        "header_row": max(0, best["first_data_row"] - 1),
        "model_index": best["model_index"],
        "detected_by": "pattern",
        "data_start": best["first_data_row"],
    }


def _csv_rows(raw):
    text = raw.decode("utf-8-sig", "replace")
    return [list(row) for row in csv.reader(io.StringIO(text))]


def _xlsx_rows(raw):
    from openpyxl import load_workbook

    workbook = load_workbook(io.BytesIO(raw), read_only=True, data_only=True)
    try:
        worksheet = workbook[workbook.sheetnames[0]]
        return [list(row) for row in worksheet.iter_rows(values_only=True)]
    finally:
        workbook.close()


def _xls_rows(raw):
    import xlrd

    workbook = xlrd.open_workbook(file_contents=raw, on_demand=True)
    try:
        sheet = workbook.sheet_by_index(0)
        return [sheet.row_values(index) for index in range(sheet.nrows)]
    finally:
        workbook.release_resources()


def rows_from_file(filename, raw):
    ext = os.path.splitext(str(filename or "").lower())[1]
    if ext == ".csv":
        return _csv_rows(raw)
    if ext == ".xlsx":
        return _xlsx_rows(raw)
    if ext == ".xls":
        return _xls_rows(raw)
    raise ValueError("Please choose an Excel or CSV manifest.")


def manifest_from_bytes(filename, raw, imported_at=None, lookup_version=23):
    rows = rows_from_file(filename, raw)
    if len(rows) < 2:
        raise ValueError("No inventory rows were found.")

    layout = detect_manifest_layout(rows)
    header_row = layout["header_row"]
    headers = rows[header_row] if header_row < len(rows) else []
    model_index = layout["model_index"]
    if model_index < 0:
        model_index = header_index(headers, MODEL_ALIASES)
    if model_index < 0:
        raise ValueError("I could not identify a model-number column in this manifest.")

    indices = {
        key: header_index(headers, aliases)
        for key, aliases in HEADER_ALIASES.items()
    }

    units = []
    issues = []
    if layout["detected_by"] == "pattern":
        issues.append(
            "Model-number column was detected automatically from visible model values."
        )

    start_row = layout["data_start"] if layout["detected_by"] == "pattern" else header_row + 1

    def cell(row, index):
        return row[index] if index >= 0 and index < len(row) else ""

    for row_index in range(start_row, len(rows)):
        row = rows[row_index] or []
        model = normalize_model(cell(row, model_index))
        if not model:
            if any(_text(value).strip() for value in row):
                issues.append(f"Row {row_index + 1}: missing model number")
            continue

        brand = _text(cell(row, indices["brand"]))
        item = _text(cell(row, indices["item"]))
        description = _text(cell(row, indices["description"]))
        msrp = parse_money(cell(row, indices["msrp"]))
        cost = parse_money(cell(row, indices["cost"]))

        units.append(
            {
                "unitId": f"PRI-{len(units) + 1:06d}",
                "sourceRow": row_index + 1,
                "model": model,
                "brand": brand,
                "item": item or "Appliance",
                "description": description,
                "msrp": msrp,
                "cost": cost,
                "retail": None,
                "premier": None,
                "photos": {"front": False, "tag": False, "damage": False},
            }
        )

    if not units:
        raise ValueError("No rows with model numbers were found.")

    imported_at = imported_at or dt.datetime.now(dt.timezone.utc).isoformat()
    shipment_name = re.sub(r"\.(xlsx|xls|csv)$", "", str(filename or ""), flags=re.I)

    return {
        "shipmentName": shipment_name,
        "sourceFilename": str(filename or ""),
        "importedAt": imported_at,
        "issues": issues,
        "units": units,
        "enrichment": {},
        "websiteDrafts": {},
        "lookupVersion": lookup_version,
    }
