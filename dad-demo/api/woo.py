from http.server import BaseHTTPRequestHandler
from html import escape
import base64
import hashlib
import hmac
import time
import json
import os
import re
import urllib.parse
import urllib.request


def html_description(description, features, specs):
    parts = []
    if description:
        parts.append(f"<h3>Product Overview</h3><p>{escape(str(description))}</p>")
    if features:
        items = "".join(f"<li>{escape(str(item))}</li>" for item in list(features)[:14])
        parts.append(f"<h3>Key Features</h3><ul>{items}</ul>")

    specs = dict(specs or {})
    dimensions = []
    other_specs = []
    for key, value in specs.items():
        row = (str(key), str(value))
        if re.search(r"height|width|depth|dimension|clearance|door open|cutout|opening", str(key), re.I):
            dimensions.append(row)
        else:
            other_specs.append(row)

    if dimensions:
        rows = "".join(
            f"<tr><th>{escape(k)}</th><td>{escape(v)}</td></tr>"
            for k, v in dimensions[:18]
        )
        parts.append(f"<h3>Dimensions</h3><table><tbody>{rows}</tbody></table>")

    if other_specs:
        rows = "".join(
            f"<tr><th>{escape(k)}</th><td>{escape(v)}</td></tr>"
            for k, v in other_specs[:50]
        )
        parts.append(f"<h3>Specifications</h3><table><tbody>{rows}</tbody></table>")
    return "".join(parts)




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
            requested_status = str(data.get("status") or "draft").lower()
            status = requested_status if requested_status in ("draft", "publish", "private") else "draft"
            regular_price = data.get("regular_price")
            sale_price = data.get("sale_price")

            product = {
                "name": data.get("title") or model or "Appliance",
                "type": "simple",
                "status": status,
                "sku": model,
                "description": html_description(
                    data.get("description") or "",
                    data.get("features") or [],
                    data.get("specs") or {},
                ),
                "short_description": (
                    f"<p>{escape(str(data.get('description') or ''))}</p>"
                    if data.get("description")
                    else ""
                ),
                "regular_price": "" if regular_price in (None, "") else str(regular_price),
                "manage_stock": True,
                "stock_quantity": int(data.get("quantity") or 1),
                "stock_status": "instock",
            }
            if sale_price not in (None, ""):
                product["sale_price"] = str(sale_price)
            else:
                product["sale_price"] = ""

            researched_images = []
            for src in [data.get("image_url"), *(data.get("images") or [])]:
                src = str(src or "").strip()
                if src.startswith(("http://", "https://")) and src not in researched_images:
                    researched_images.append(src)
            if researched_images:
                product["images"] = [{"src": src} for src in researched_images[:8]]

            if not (base and ck and cs):
                return self._json(
                    200,
                    {
                        "live": False,
                        "demo": True,
                        "status": status,
                        "action": "upsert",
                        "payload": product,
                        "message": "WooCommerce credentials are not configured; this is a safe sync simulation.",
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
                        "error": "Unlock Premier Intake before syncing live website inventory.",
                    },
                )

            headers = auth_headers(ck, cs)
            products_url = base + "/wp-json/wc/v3/products"
            existing = []
            if model:
                lookup_url = products_url + "?" + urllib.parse.urlencode({"sku": model, "per_page": 20})
                existing = request_json(lookup_url, headers, method="GET") or []
                existing = [p for p in existing if str(p.get("sku") or "").strip().upper() == model.upper()]

            if existing:
                product_id = existing[0].get("id")
                result = request_json(f"{products_url}/{product_id}", headers, method="PUT", payload=product)
                action = "updated"
            else:
                result = request_json(products_url, headers, method="POST", payload=product)
                action = "created"

            return self._json(
                200,
                {
                    "live": True,
                    "demo": False,
                    "status": result.get("status") if isinstance(result, dict) else status,
                    "action": action,
                    "id": result.get("id") if isinstance(result, dict) else None,
                    "permalink": result.get("permalink") if isinstance(result, dict) else None,
                    "name": result.get("name") if isinstance(result, dict) else product["name"],
                    "sku": result.get("sku") if isinstance(result, dict) else model,
                    "stock_quantity": result.get("stock_quantity") if isinstance(result, dict) else product["stock_quantity"],
                },
            )
        except Exception as e:
            return self._json(500, {"live": False, "error": str(e)})
