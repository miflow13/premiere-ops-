"""Structured request logging for the Premier Intake API functions.

Vercel captures stdout from Python functions, so one JSON object per line is
enough to search by request id, endpoint, SKU or shipment id in the dashboard.
Never log cookies, passwords, API keys, or full request bodies.
"""
import json
import sys
import time
import uuid

REQUEST_ID_HEADER = "X-Premier-Request-Id"


def new_request_id():
    return uuid.uuid4().hex[:16]


def log(event, **fields):
    record = {"ts": round(time.time(), 3), "event": str(event)}
    for key, value in fields.items():
        if value is None:
            continue
        if isinstance(value, (str, int, float, bool, list, dict)):
            record[key] = value
        else:
            record[key] = str(value)
    try:
        sys.stdout.write(json.dumps(record, default=str)[:4000] + "\n")
        sys.stdout.flush()
    except Exception:
        pass


def log_exception(endpoint, exc, request_id="", **fields):
    log(
        "error",
        endpoint=endpoint,
        request_id=request_id,
        error_type=type(exc).__name__,
        error=str(exc)[:600],
        **fields,
    )
