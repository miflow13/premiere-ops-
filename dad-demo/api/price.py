from http.server import BaseHTTPRequestHandler
import base64
import hashlib
import hmac
import time
import json
import os
import urllib.parse
import urllib.request




def write_capable():
    raw = os.getenv("WC_WRITE_ENABLED", "").strip().lower()
    if raw in {"0", "false", "no", "off"}:
        return False
    # Once the app password is configured, Read/Write Woo keys can be used.
    # WC_WRITE_ENABLED=true still works, but is no longer required separately.
    return bool(os.getenv("PREMIER_APP_PASSWORD", "").strip())


def write_session_valid(headers):
    secret = os.getenv("PREMIER_APP_PASSWORD", "")
    if not secret:
        return False
    token = ""
    for part in str(headers.get("Cookie", "")).split(";"):
        name, sep, value = part.strip().partition("=")
        if sep and name == "premier_session":
            token = value
            break
    if not token:
        return False
    try:
        padded = token + "=" * (-len(token) % 4)
        raw = base64.urlsafe_b64decode(padded.encode()).decode()
        expiry_text, signature = raw.split(":", 1)
        expiry = int(expiry_text)
        if expiry < int(time.time()):
            return False
        expected = hmac.new(secret.encode(), str(expiry).encode(), hashlib.sha256).hexdigest()
        return hmac.compare_digest(signature, expected)
    except Exception:
        return False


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
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode()
        return json.loads(raw) if raw else None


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
            write_enabled = write_capable()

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

            if not write_enabled:
                return self._json(
                    403,
                    {
                        "live": False,
                        "demo": False,
                        "write_enabled": False,
                        "error": "Live WooCommerce writes are locked.",
                    },
                )
            if not write_session_valid(self.headers):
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
