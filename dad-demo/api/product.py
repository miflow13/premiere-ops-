from http.server import BaseHTTPRequestHandler
from html import escape, unescape
import base64
import json
import os
import socket
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from auth_guard import session_valid, write_enabled
from product_text import clean_product_title, clean_product_description


def auth_headers(ck, cs):
    token = base64.b64encode(f"{ck}:{cs}".encode()).decode()
    return {
        "Content-Type": "application/json",
        "Authorization": "Basic " + token,
        "User-Agent": "PremierIntake/1.0",
    }


def request_json(url, headers, method="GET", payload=None, timeout=18):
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
        raise RuntimeError(f"WooCommerce {exc.code}" + (f": {detail}" if detail else "")) from exc
    except (TimeoutError, socket.timeout) as exc:
        raise RuntimeError(
            "WooCommerce took too long to finish this update. Refresh Website Inventory before trying again."
        ) from exc
    except urllib.error.URLError as exc:
        if isinstance(getattr(exc, "reason", None), (TimeoutError, socket.timeout)):
            raise RuntimeError(
                "WooCommerce took too long to finish this update. Refresh Website Inventory before trying again."
            ) from exc
        raise


def strip_html(value):
    text = str(value or "")
    for _ in range(2):
        decoded = unescape(text)
        if decoded == text:
            break
        text = decoded
    text = re.sub(r"<script[\s\S]*?</script>|<style[\s\S]*?</style>", " ", text, flags=re.I)
    text = re.sub(r"<[^>]+>", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def overview_text(description, short_description=""):
    text = str(description or "")
    match = re.search(
        r"<h3>\s*Product Overview\s*</h3>\s*<p>([\s\S]*?)</p>",
        text,
        re.I,
    )
    if match:
        return clean_product_description(strip_html(match.group(1)), 1600)
    return clean_product_description(strip_html(short_description), 1600)


def replace_overview(description, overview):
    existing = str(description or "")
    overview = str(overview or "").strip()
    section = f"<h3>Product Overview</h3><p>{escape(overview)}</p>" if overview else ""
    pattern = re.compile(
        r"<h3>\s*Product Overview\s*</h3>\s*<p>[\s\S]*?</p>",
        re.I,
    )
    if pattern.search(existing):
        return pattern.sub(section, existing, count=1)
    return section + existing


def product_view(item):
    images = []
    for image in item.get("images") or []:
        if not isinstance(image, dict):
            continue
        src = str(image.get("src") or "").strip()
        if not src:
            continue
        images.append({
            "id": image.get("id"),
            "src": src,
            "name": image.get("name") or "",
            "alt": image.get("alt") or "",
        })
    return {
        "id": item.get("id"),
        "name": item.get("name") or "Untitled product",
        "sku": item.get("sku") or "",
        "status": item.get("status") or "",
        "permalink": item.get("permalink") or "",
        "regular_price": item.get("regular_price") or "",
        "sale_price": item.get("sale_price") or "",
        "price": item.get("price") or "",
        "description": item.get("description") or "",
        "short_description": item.get("short_description") or "",
        "overview": overview_text(item.get("description"), item.get("short_description")),
        "images": images,
        "image": images[0]["src"] if images else "",
        "stock_status": item.get("stock_status") or "",
        "stock_quantity": item.get("stock_quantity"),
        "manage_stock": bool(item.get("manage_stock")),
    }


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
        if not session_valid(self.headers):
            return self._json(401, {"authenticated": False, "error": "Sign in to Premier Intake first."})
        if not write_enabled():
            return self._json(403, {"error": "Live WooCommerce editing is locked."})
        try:
            length = int(self.headers.get("content-length", "0"))
            data = json.loads(self.rfile.read(length) or b"{}")
            base = os.getenv("WC_BASE_URL", "").rstrip("/")
            ck = os.getenv("WC_CONSUMER_KEY", "")
            cs = os.getenv("WC_CONSUMER_SECRET", "")
            if not (base and ck and cs):
                return self._json(503, {"error": "WooCommerce is not configured."})

            product_id = data.get("product_id")
            model = str(data.get("model") or "").strip()
            headers = auth_headers(ck, cs)
            products_url = base + "/wp-json/wc/v3/products"

            existing = None
            needs_existing_description = "description" in data
            if product_id and not needs_existing_description:
                existing = {"id": int(product_id), "description": ""}
            elif product_id:
                existing = request_json(f"{products_url}/{int(product_id)}", headers, timeout=8)
            elif model:
                lookup = products_url + "?" + urllib.parse.urlencode({"sku": model, "per_page": 20})
                rows = request_json(lookup, headers, timeout=8) or []
                rows = [row for row in rows if str(row.get("sku") or "").strip().upper() == model.upper()]
                existing = rows[0] if rows else None
            if not existing:
                return self._json(404, {"error": f"No WooCommerce product found for {model or product_id}."})

            update = {}
            if "name" in data:
                name = clean_product_title(data.get("name"))
                if not name:
                    return self._json(400, {"error": "Product title cannot be blank."})
                update["name"] = name
            if "description" in data:
                update["description"] = replace_overview(existing.get("description") or "", data.get("description"))
            if "images" in data:
                incoming = data.get("images")
                if not isinstance(incoming, list):
                    return self._json(400, {"error": "images must be a list."})
                images = []
                for image in incoming[:12]:
                    if not isinstance(image, dict):
                        continue
                    if image.get("id"):
                        images.append({"id": int(image["id"])})
                    else:
                        src = str(image.get("src") or "").strip()
                        if src.startswith(("https://", "http://")):
                            images.append({"src": src})
                update["images"] = images

            if not update:
                return self._json(400, {"error": "Nothing to update."})
            result = request_json(
                f"{products_url}/{existing['id']}",
                headers,
                method="PUT",
                payload=update,
            )
            return self._json(200, {"live": True, "product": product_view(result)})
        except Exception as exc:
            return self._json(500, {"error": str(exc)})
