from http.server import BaseHTTPRequestHandler
from html import escape, unescape
import base64
from decimal import Decimal, InvalidOperation
import json
import os
import socket
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from auth_guard import session_valid, listing_write_enabled
from product_text import clean_product_title, clean_product_description
from premier_log import REQUEST_ID_HEADER, log, log_exception, new_request_id
from woo_category_taxonomy import (
    infer_product_taxonomy,
    merge_taxonomy_attributes,
    taxonomy_payload,
)


class ProductUpdateError(Exception):
    def __init__(self, status, message, extra=None):
        super().__init__(message)
        self.status = status
        self.extra = dict(extra or {})


def check_not_modified_since(existing, expected_date_modified):
    """Refuse an edit based on a copy of the listing that WooCommerce has since changed.

    The client sends the date_modified it loaded. WooCommerce bumps it on every
    change (including stock changes from orders), so a mismatch means another
    device or WP admin edited the listing after this draft was started.
    """
    expected = str(expected_date_modified or "").strip()
    if not expected:
        return
    current = str((existing or {}).get("date_modified") or "").strip()
    if not current or current == expected:
        return
    raise ProductUpdateError(
        409,
        "This listing was changed on another device after you opened it. The newest version is shown; re-enter your change.",
        extra={"conflict": True, "product": product_view(existing)},
    )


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
    categories = []
    for category in item.get("categories") or []:
        if isinstance(category, dict) and category.get("name"):
            categories.append({
                "id": category.get("id"),
                "name": category.get("name"),
                "slug": category.get("slug") or "",
            })
    taxonomy = infer_product_taxonomy(item)
    brand = taxonomy["brand"]
    appliance_category = taxonomy["appliance_category"]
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
        "description": item.get("description") or "",
        "short_description": item.get("short_description") or "",
        "overview": overview_text(item.get("description"), item.get("short_description")),
        "images": images,
        "image": images[0]["src"] if images else "",
        "stock_status": item.get("stock_status") or "",
        "stock_quantity": item.get("stock_quantity"),
        "manage_stock": bool(item.get("manage_stock")),
        "categories": categories,
        "condition": taxonomy["condition"],
        "attributes": item.get("attributes") or [],
        "brand": brand,
        "appliance_category": appliance_category,
        "date_created": item.get("date_created") or "",
        "date_modified": item.get("date_modified") or "",
    }


def validated_price(value, label):
    if value is None or str(value).strip() == "":
        return ""
    if isinstance(value, bool):
        raise ProductUpdateError(400, f"{label} must be blank or a non-negative number.")
    text = str(value).strip()
    try:
        amount = Decimal(text)
    except (InvalidOperation, ValueError):
        raise ProductUpdateError(400, f"{label} must be blank or a non-negative number.")
    if not amount.is_finite() or amount < 0:
        raise ProductUpdateError(400, f"{label} must be blank or a non-negative number.")
    return text


def validated_stock_quantity(value):
    if isinstance(value, bool):
        raise ProductUpdateError(400, "Quantity must be a non-negative whole number.")
    text = str(value).strip()
    if not re.fullmatch(r"\d+", text):
        raise ProductUpdateError(400, "Quantity must be a non-negative whole number.")
    quantity = int(text)
    if quantity < 0:
        raise ProductUpdateError(400, "Quantity must be a non-negative whole number.")
    return quantity


def premier_taxonomy_meta(existing, condition, brand):
    wanted = {
        "_premier_intake_managed": "1",
        "_premier_listing_condition": normalize_condition(condition),
        "_premier_researched_brand": str(brand or "").strip(),
    }
    rows = []
    existing_by_key = {}
    for row in (existing or {}).get("meta_data") or []:
        key = str((row or {}).get("key") or "")
        if key in wanted and key not in existing_by_key:
            existing_by_key[key] = row
    for key, value in wanted.items():
        row = {"key": key, "value": value}
        current = existing_by_key.get(key) or {}
        if current.get("id"):
            row["id"] = int(current["id"])
        rows.append(row)
    return rows


def build_update(data, existing):
    update = {}
    if "name" in data:
        name = clean_product_title(data.get("name"))
        if not name:
            raise ProductUpdateError(400, "Product title cannot be blank.")
        update["name"] = name
    if "description" in data:
        update["description"] = replace_overview(existing.get("description") or "", data.get("description"))
    if "regular_price" in data:
        update["regular_price"] = validated_price(data.get("regular_price"), "Regular price")
    if "sale_price" in data:
        update["sale_price"] = validated_price(data.get("sale_price"), "Sale price")
    if "stock_quantity" in data:
        if not bool(existing.get("manage_stock")):
            raise ProductUpdateError(
                409,
                "Quantity cannot be changed because WooCommerce stock management is off for this product.",
            )
        update["stock_quantity"] = validated_stock_quantity(data.get("stock_quantity"))
    if "images" in data:
        incoming = data.get("images")
        if not isinstance(incoming, list):
            raise ProductUpdateError(400, "images must be a list.")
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
    return update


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

    def do_POST(self):
        if not session_valid(self.headers):
            return self._json(401, {"authenticated": False, "error": "Sign in to Premier Intake first."})
        if not listing_write_enabled():
            return self._json(403, {"error": "Live WooCommerce editing is locked."})
        data = {}
        try:
            length = int(self.headers.get("content-length", "0"))
            data = json.loads(self.rfile.read(length) or b"{}")
            if not isinstance(data, dict):
                data = {}
            base = os.getenv("WC_BASE_URL", "").rstrip("/")
            ck = os.getenv("WC_CONSUMER_KEY", "")
            cs = os.getenv("WC_CONSUMER_SECRET", "")
            if not (base and ck and cs):
                return self._json(503, {"error": "WooCommerce is not configured."})

            product_id = data.get("product_id")
            model = str(data.get("model") or "").strip()
            headers = auth_headers(ck, cs)
            products_url = base + "/wp-json/wc/v3/products"
            action = str(data.get("action") or "").strip().lower()
            expected_date_modified = str(data.get("expected_date_modified") or "").strip()

            existing = None
            needs_existing = (
                "description" in data
                or "stock_quantity" in data
                or "brand" in data
                or "appliance_category" in data
                or bool(expected_date_modified)
            )
            if product_id and not needs_existing:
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
            check_not_modified_since(existing, expected_date_modified)

            if action == "trash":
                result = request_json(
                    f"{products_url}/{existing['id']}?force=false",
                    headers,
                    method="DELETE",
                )
                log("product.trash", request_id=self._request_id(), product_id=existing["id"], sku=model)
                return self._json(200, {
                    "live": True,
                    "removed": True,
                    "product": product_view(result) if isinstance(result, dict) else {"id": existing["id"], "status": "trash"},
                })
            if action:
                return self._json(400, {"error": f"Unsupported product action: {action}"})

            update = build_update(data, existing)

            if "brand" in data or "appliance_category" in data:
                inferred = infer_product_taxonomy(existing)
                condition = "new"
                brand = str(
                    data.get("brand") if "brand" in data else inferred["brand"]
                ).strip()
                appliance_category = str(
                    data.get("appliance_category")
                    if "appliance_category" in data
                    else inferred["appliance_category"]
                ).strip()
                if not brand:
                    raise ProductUpdateError(
                        400, "Brand is required for Premier website categories."
                    )
                if not appliance_category or appliance_category.lower() == "appliance":
                    raise ProductUpdateError(
                        400, "Appliance category is required for Premier website categories."
                    )
                update["categories"] = taxonomy_payload(
                    products_url + "/categories",
                    headers,
                    request_json,
                    condition=condition,
                    brand=brand,
                    appliance_category=appliance_category,
                )
                update["attributes"] = merge_taxonomy_attributes(
                    existing, brand=brand, appliance_category=appliance_category
                )
                update["meta_data"] = premier_taxonomy_meta(
                    existing, condition=condition, brand=brand
                )

            if not update:
                return self._json(400, {"error": "Nothing to update."})
            result = request_json(
                f"{products_url}/{existing['id']}",
                headers,
                method="PUT",
                payload=update,
            )
            log("product.update", request_id=self._request_id(), product_id=existing["id"], sku=model, fields=sorted(update))
            return self._json(200, {"live": True, "product": product_view(result)})
        except ProductUpdateError as exc:
            if exc.status == 409 and exc.extra.get("conflict"):
                log("product.conflict", request_id=self._request_id(), product_id=data.get("product_id"))
            return self._json(exc.status, {"error": str(exc), **exc.extra})
        except (TypeError, ValueError, json.JSONDecodeError) as exc:
            return self._json(400, {"error": str(exc) or "Invalid product update."})
        except Exception as exc:
            log_exception("product.update", exc, self._request_id())
            return self._json(500, {"error": str(exc)})
