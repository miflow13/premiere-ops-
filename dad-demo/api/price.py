from http.server import BaseHTTPRequestHandler
import base64
import hashlib
import hmac
import time
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from auth_guard import session_valid, write_enabled as live_write_enabled




def auth_headers(ck, cs):
    token = base64.b64encode(f"{ck}:{cs}".encode()).decode()
    return {
        "Content-Type": "application/json",
        "Authorization": "Basic " + token,
        "User-Agent": "PremierIntake/1.0",
    }


def request_json(url, headers, method="GET", payload=None, timeout=15):
    body = None if payload is None else json.dumps(payload).encode()
    req = urllib.request.Request(url, data=body, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", "ignore")
        detail = ""
        try:
            parsed = json.loads(raw) if raw else {}
            detail = str(parsed.get("message") or parsed.get("code") or "").strip()
        except Exception:
            detail = raw.strip()[:300]
        message = f"WooCommerce {exc.code}"
        if detail:
            message += f": {detail}"
        raise RuntimeError(message) from exc


class handler(BaseHTTPRequestHandler):
    def _json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        try:
            length = int(self.headers.get("content-length", "0"))
            data = json.loads(self.rfile.read(length) or b"{}")
            base = os.getenv("WC_BASE_URL", "").rstrip("/")
            ck = os.getenv("WC_CONSUMER_KEY", "")
            cs = os.getenv("WC_CONSUMER_SECRET", "")
            live_writes_allowed = live_write_enabled()

            model = str(data.get("model") or "").strip()
            product_id = data.get("product_id")
            regular_price = data.get("regular_price")
            sale_price = data.get("sale_price")

            if not model and not product_id:
                return self._json(400, {"error": "model or product_id is required"})

            payload = {
                "regular_price": "" if regular_price in (None, "") else str(regular_price),
                "sale_price": "" if sale_price in (None, "") else str(sale_price),
            }

            if not (base and ck and cs):
                return self._json(
                    200,
                    {
                        "live": False,
                        "demo": True,
                        "action": "price-update",
                        "id": product_id,
                        "sku": model,
                        "regular_price": payload["regular_price"],
                        "sale_price": payload["sale_price"],
                        "message": "WooCommerce credentials are not configured; this is a safe price-update simulation.",
                    },
                )

            if not live_writes_allowed:
                return self._json(
                    403,
                    {
                        "live": False,
                        "demo": False,
                        "write_enabled": False,
                        "error": "Live WooCommerce writes are locked.",
                    },
                )
            if not session_valid(self.headers):
                return self._json(
                    401,
                    {
                        "live": False,
                        "write_enabled": True,
                        "authenticated": False,
                        "error": "Unlock Premier Intake before making live website changes.",
                    },
                )

            headers = auth_headers(ck, cs)
            products_url = base + "/wp-json/wc/v3/products"

            product = None
            if product_id:
                try:
                    product = request_json(f"{products_url}/{int(product_id)}", headers)
                except Exception:
                    product = None

            if product is None and model:
                lookup_url = products_url + "?" + urllib.parse.urlencode({"sku": model, "per_page": 20})
                matches = request_json(lookup_url, headers) or []
                matches = [
                    item for item in matches
                    if str(item.get("sku") or "").strip().upper() == model.upper()
                ]
                product = matches[0] if matches else None

            if not product:
                return self._json(
                    404,
                    {
                        "live": True,
                        "error": f"No WooCommerce product found for model / SKU {model}. Finish the shipment sync first.",
                    },
                )

            pid = product.get("id")
            result = request_json(
                f"{products_url}/{pid}",
                headers,
                method="PUT",
                payload=payload,
            )

            return self._json(
                200,
                {
                    "live": True,
                    "demo": False,
                    "action": "price-updated",
                    "id": result.get("id"),
                    "sku": result.get("sku") or model,
                    "name": result.get("name"),
                    "permalink": result.get("permalink"),
                    "regular_price": result.get("regular_price"),
                    "sale_price": result.get("sale_price"),
                    "status": result.get("status"),
                },
            )
        except Exception as exc:
            return self._json(500, {"live": False, "error": str(exc)})
