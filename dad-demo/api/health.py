from http.server import BaseHTTPRequestHandler
import json
import os
import socket
import sys
import time
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from auth_guard import (
    configured as login_configured,
    listing_write_enabled,
    production_read_only,
    session_valid,
    write_enabled,
)
import db
from premier_log import REQUEST_ID_HEADER, log_exception, new_request_id

VERSION = "2026.10"


def woocommerce_configured():
    return bool(
        os.getenv("WC_BASE_URL", "").strip()
        and os.getenv("WC_CONSUMER_KEY", "")
        and os.getenv("WC_CONSUMER_SECRET", "")
    )


def check_database(timeout=3):
    """Return (ok, detail) for a trivial round trip to the shared database."""
    if not db.configured():
        return None, "not configured"
    started = time.monotonic()
    try:
        with db.connect() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1 AS ok")
                row = cur.fetchone()
        return bool(row and row.get("ok") == 1), f"{int((time.monotonic() - started) * 1000)} ms"
    except Exception as exc:
        return False, f"{type(exc).__name__}: {str(exc)[:200]}"


def check_woocommerce(timeout=5):
    """Return (ok, detail) for a one-product read against the WooCommerce API."""
    if not woocommerce_configured():
        return None, "not configured"
    base = os.getenv("WC_BASE_URL", "").rstrip("/")
    url = base + "/wp-json/wc/v3/products?" + urllib.parse.urlencode({"per_page": 1, "_fields": "id"})
    import base64

    token = base64.b64encode(
        f"{os.getenv('WC_CONSUMER_KEY', '')}:{os.getenv('WC_CONSUMER_SECRET', '')}".encode()
    ).decode()
    req = urllib.request.Request(
        url,
        headers={"Authorization": "Basic " + token, "User-Agent": "PremierIntake/1.0"},
    )
    started = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            resp.read(4096)
            return resp.status == 200, f"{int((time.monotonic() - started) * 1000)} ms"
    except (TimeoutError, socket.timeout):
        return False, "timeout"
    except Exception as exc:
        code = getattr(exc, "code", None)
        return False, f"{type(exc).__name__}{f' {code}' if code else ''}"


def health_payload(deep=False):
    payload = {
        "ok": True,
        "service": "premier-intake",
        "version": VERSION,
        "commit": str(os.getenv("VERCEL_GIT_COMMIT_SHA", ""))[:12],
        "vercel_env": os.getenv("VERCEL_ENV", ""),
        "login_configured": login_configured(),
        "database_configured": db.configured(),
        "woocommerce_configured": woocommerce_configured(),
        "listing_writes_enabled": listing_write_enabled(),
        "shipment_writes_enabled": write_enabled(),
        "production_read_only": production_read_only(),
    }
    if deep:
        database_ok, database_detail = check_database()
        woo_ok, woo_detail = check_woocommerce()
        payload["database_ok"] = database_ok
        payload["database_detail"] = database_detail
        payload["woocommerce_ok"] = woo_ok
        payload["woocommerce_detail"] = woo_detail
        payload["ok"] = database_ok is not False and woo_ok is not False
    return payload


class handler(BaseHTTPRequestHandler):
    def _json(self, status, payload, request_id):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store, max-age=0")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header(REQUEST_ID_HEADER, request_id)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        request_id = new_request_id()
        try:
            query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            deep = str((query.get("deep") or [""])[0]).lower() in {"1", "true", "yes"}
            if deep and not session_valid(self.headers):
                return self._json(
                    401,
                    {"ok": False, "authenticated": False, "error": "Sign in to run the deep health check."},
                    request_id,
                )
            payload = health_payload(deep=deep)
            payload["request_id"] = request_id
            return self._json(200 if payload["ok"] else 503, payload, request_id)
        except Exception as exc:
            log_exception("health", exc, request_id)
            return self._json(500, {"ok": False, "error": str(exc), "request_id": request_id}, request_id)
