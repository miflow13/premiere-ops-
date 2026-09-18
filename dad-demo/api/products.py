from http.server import BaseHTTPRequestHandler
import base64
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from auth_guard import session_valid, write_enabled


def auth_headers(consumer_key, consumer_secret):
    token = base64.b64encode(f"{consumer_key}:{consumer_secret}".encode()).decode()
    return {
        "Authorization": "Basic " + token,
        "User-Agent": "PremierIntake/1.0",
        "Accept": "application/json",
    }


def product_view(item):
    images = item.get("images") or []
    image = images[0].get("src") if images and isinstance(images[0], dict) else ""
    categories = []
    for category in item.get("categories") or []:
        if isinstance(category, dict) and category.get("name"):
            categories.append({"id": category.get("id"), "name": category.get("name")})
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
        "image": image or "",
        "date_created": item.get("date_created") or "",
        "date_modified": item.get("date_modified") or "",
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
            writable = write_enabled()

            if not (base and ck and cs):
                return self._json(
                    200,
                    {
                        "configured": False,
                        "writable": False,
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
            return self._json(
                exc.code,
                {"configured": True, "writable": False, "error": f"WooCommerce request failed ({exc.code})", "detail": detail},
            )
        except Exception as exc:
            return self._json(500, {"configured": True, "writable": False, "error": str(exc)})
