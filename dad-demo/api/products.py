from http.server import BaseHTTPRequestHandler
import base64
import html
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from auth_guard import session_valid, listing_write_enabled, write_enabled
from product_text import clean_product_description
from woo_category_taxonomy import infer_product_taxonomy
from premier_log import REQUEST_ID_HEADER, log, log_exception, new_request_id


def auth_headers(consumer_key, consumer_secret):
    token = base64.b64encode(f"{consumer_key}:{consumer_secret}".encode()).decode()
    return {
        "Authorization": "Basic " + token,
        "User-Agent": "PremierIntake/1.0",
        "Accept": "application/json",
    }


def client_status_for_woo_error(status):
    """Keep upstream Woo auth failures distinct from Premier session auth."""
    try:
        status = int(status)
    except (TypeError, ValueError):
        return 502
    return 502 if status in (401, 403) else status


def _product_attribute_value(item, name):
    target = str(name or "").strip().lower()
    for attribute in item.get("attributes") or []:
        if str(attribute.get("name") or "").strip().lower() != target:
            continue
        options = attribute.get("options") or []
        return str(options[0] if options else "").strip()
    return ""


def _strip_html(value):
    text = str(value or "")
    for _ in range(2):
        decoded = html.unescape(text)
        if decoded == text:
            break
        text = decoded
    text = re.sub(r"<script[\s\S]*?</script>|<style[\s\S]*?</style>", " ", text, flags=re.I)
    text = re.sub(r"<[^>]+>", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def _overview(item):
    description = str(item.get("description") or "")
    match = re.search(
        r"<h3>\s*Product Overview\s*</h3>\s*<p>([\s\S]*?)</p>",
        description,
        re.I,
    )
    if match:
        return clean_product_description(_strip_html(match.group(1)), 1600)
    return clean_product_description(_strip_html(item.get("short_description") or ""), 1600)


def product_view(item):
    image_rows = []
    for image in item.get("images") or []:
        if not isinstance(image, dict):
            continue
        src = str(image.get("src") or "").strip()
        if not src:
            continue
        image_rows.append({
            "id": image.get("id"),
            "src": src,
            "name": image.get("name") or "",
            "alt": image.get("alt") or "",
        })
    image = image_rows[0]["src"] if image_rows else ""
    categories = []
    for category in item.get("categories") or []:
        if isinstance(category, dict) and category.get("name"):
            categories.append({
                "id": category.get("id"),
                "name": category.get("name"),
                "slug": category.get("slug") or "",
            })
    taxonomy = infer_product_taxonomy(item)
    brand = taxonomy["brand"] or _product_attribute_value(item, "Brand")
    appliance_category = taxonomy["appliance_category"] or _product_attribute_value(item, "Appliance Type")
    return {
        "id": item.get("id"),
        "name": item.get("name") or "Untitled product",
        "sku": item.get("sku") or "",
        "status": item.get("status") or "",
        "permalink": item.get("permalink") or "",
        "regular_price": item.get("regular_price") or "",
        "sale_price": item.get("sale_price") or "",
        "price": item.get("price") or "",
        "on_sale": bool(item.get("on_sale")),
        "stock_status": item.get("stock_status") or "",
        "stock_quantity": item.get("stock_quantity"),
        "manage_stock": bool(item.get("manage_stock")),
        "categories": categories,
        "condition": taxonomy["condition"],
        "attributes": item.get("attributes") or [],
        "brand": brand,
        "appliance_category": appliance_category,
        "description": item.get("description") or "",
        "short_description": item.get("short_description") or "",
        "overview": _overview(item),
        "images": image_rows,
        "image": image or "",
        "date_created": item.get("date_created") or "",
        "date_modified": item.get("date_modified") or "",
    }


class handler(BaseHTTPRequestHandler):
    def _request_id(self):
        if not getattr(self, "premier_request_id", ""):
            self.premier_request_id = new_request_id()
        return self.premier_request_id

    def _json(self, status, payload):
        request_id = self._request_id()
        if isinstance(payload, dict) and status >= 400 and "request_id" not in payload:
            payload = {**payload, "request_id": request_id}
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header(REQUEST_ID_HEADER, request_id)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if not session_valid(self.headers):
            return self._json(
                401,
                {
                    "authenticated": False,
                    "configured": False,
                    "writable": False,
                    "products": [],
                    "error": "Sign in to Premier Intake to view website inventory.",
                },
            )
        try:
            base = os.getenv("WC_BASE_URL", "").rstrip("/")
            ck = os.getenv("WC_CONSUMER_KEY", "")
            cs = os.getenv("WC_CONSUMER_SECRET", "")
            writable = listing_write_enabled()
            shipment_writable = write_enabled()

            if not (base and ck and cs):
                return self._json(
                    200,
                    {
                        "configured": False,
                        "writable": False,
                        "shipment_writable": False,
                        "products": [],
                        "page": 1,
                        "total": 0,
                        "total_pages": 0,
                        "message": "WooCommerce credentials are not configured yet.",
                    },
                )

            parsed = urllib.parse.urlparse(self.path)
            query = urllib.parse.parse_qs(parsed.query)
            page = max(1, int((query.get("page") or ["1"])[0]))
            per_page = min(100, max(1, int((query.get("per_page") or ["50"])[0])))
            search = str((query.get("search") or [""])[0]).strip()[:120]
            status = str((query.get("status") or ["publish"])[0]).strip().lower()
            if status not in {"publish", "draft", "pending", "private", "any"}:
                status = "publish"

            params = {
                "page": page,
                "per_page": per_page,
                "status": status,
                "orderby": "date",
                "order": "desc",
            }
            if search:
                params["search"] = search

            url = base + "/wp-json/wc/v3/products?" + urllib.parse.urlencode(params)
            req = urllib.request.Request(url, headers=auth_headers(ck, cs))
            with urllib.request.urlopen(req, timeout=15) as resp:
                raw = resp.read().decode()
                rows = json.loads(raw) if raw else []
                total = int(resp.headers.get("X-WP-Total", len(rows)))
                total_pages = int(resp.headers.get("X-WP-TotalPages", 1 if rows else 0))

            return self._json(
                200,
                {
                    "configured": True,
                    "writable": writable,
                    "shipment_writable": shipment_writable,
                    "products": [product_view(item) for item in rows],
                    "page": page,
                    "total": total,
                    "total_pages": total_pages,
                    "status": status,
                    "search": search,
                },
            )
        except urllib.error.HTTPError as exc:
            try:
                detail = exc.read().decode()[:1200]
            except Exception:
                detail = ""
            log("products.upstream_error", request_id=self._request_id(), upstream_status=exc.code, detail=detail[:300])
            return self._json(
                client_status_for_woo_error(exc.code),
                {
                    "configured": True,
                    "writable": False,
                    "authenticated": True,
                    "upstream": "woocommerce",
                    "upstream_status": exc.code,
                    "error": f"WooCommerce request failed ({exc.code})",
                    "detail": detail,
                },
            )
        except Exception as exc:
            log_exception("products.list", exc, self._request_id())
            return self._json(500, {"configured": True, "writable": False, "error": str(exc)})
