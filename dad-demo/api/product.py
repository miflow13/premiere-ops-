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
from woo_category_taxonomy import (
    infer_product_taxonomy,
    merge_taxonomy_attributes,
    normalize_condition,
    taxonomy_payload,
)


class ProductUpdateError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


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


NEW_APPLIANCES_NAME = "New Appliances"
NEW_APPLIANCES_SLUG = "new-appliances"


def product_category_slug(value):
    return re.sub(r"[^a-z0-9]+", "-", str(value or "").strip().lower()).strip("-")[:180]


def product_attribute_value(product, name):
    target = str(name or "").strip().lower()
    for attribute in (product or {}).get("attributes") or []:
        if str(attribute.get("name") or "").strip().lower() != target:
            continue
        options = attribute.get("options") or []
        return str(options[0] if options else "").strip()
    return ""


def resolve_or_create_category(products_url, headers, name, slug="", create=True):
    name = re.sub(r"\s+", " ", str(name or "").strip())
    slug = product_category_slug(slug or name)
    categories_url = products_url + "/categories"

    lookup = categories_url + "?" + urllib.parse.urlencode({"slug": slug, "per_page": 100})
    rows = request_json(lookup, headers, timeout=8) or []
    category = next(
        (row for row in rows if str(row.get("slug") or "").strip().lower() == slug),
        None,
    )

    if not category and name:
        lookup = categories_url + "?" + urllib.parse.urlencode({"search": name, "per_page": 100})
        rows = request_json(lookup, headers, timeout=8) or []
        category = next(
            (row for row in rows if str(row.get("name") or "").strip().lower() == name.lower()),
            None,
        )

    if not category and create and name:
        category = request_json(
            categories_url,
            headers,
            method="POST",
            payload={"name": name, "slug": slug},
            timeout=12,
        ) or {}

    category_id = int((category or {}).get("id") or 0)
    if not category_id:
        raise ProductUpdateError(400, f'WooCommerce category "{name}" could not be found.')
    return {"id": category_id, "name": str(category.get("name") or name), "slug": str(category.get("slug") or slug)}


def required_premier_categories(products_url, headers, brand, appliance_category):
    brand = re.sub(r"\s+", " ", str(brand or "").strip())
    appliance_category = re.sub(r"\s+", " ", str(appliance_category or "").strip())
    if not brand:
        raise ProductUpdateError(400, "Brand is required for Premier website categories.")
    if not appliance_category or appliance_category.lower() == "appliance":
        raise ProductUpdateError(400, "Appliance category is required for Premier website categories.")

    rows = [
        resolve_or_create_category(products_url, headers, NEW_APPLIANCES_NAME, NEW_APPLIANCES_SLUG, create=False),
        resolve_or_create_category(products_url, headers, brand, create=True),
        resolve_or_create_category(products_url, headers, appliance_category, create=True),
    ]
    result = []
    seen = set()
    for category in rows:
        if category["id"] in seen:
            continue
        result.append({"id": category["id"]})
        seen.add(category["id"])
    return result


def taxonomy_attributes(existing, brand, appliance_category):
    rows = []
    replaced = {"brand", "appliance type"}
    for attribute in (existing or {}).get("attributes") or []:
        name = str(attribute.get("name") or "").strip()
        if name.lower() in replaced:
            continue
        clean = dict(attribute)
        clean.pop("id", None)
        rows.append(clean)
    rows.extend([
        {"name": "Brand", "visible": True, "variation": False, "options": [brand]},
        {"name": "Appliance Type", "visible": True, "variation": False, "options": [appliance_category]},
    ])
    return rows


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
    brand = product_attribute_value(item, "Brand")
    appliance_category = product_attribute_value(item, "Appliance Type")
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
        if not listing_write_enabled():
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
            action = str(data.get("action") or "").strip().lower()

            existing = None
            needs_existing = (
                "description" in data
                or "stock_quantity" in data
                or "brand" in data
                or "appliance_category" in data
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

            if action == "trash":
                result = request_json(
                    f"{products_url}/{existing['id']}?force=false",
                    headers,
                    method="DELETE",
                )
                return self._json(200, {
                    "live": True,
                    "removed": True,
                    "product": product_view(result) if isinstance(result, dict) else {"id": existing["id"], "status": "trash"},
                })
            if action:
                return self._json(400, {"error": f"Unsupported product action: {action}"})

            update = build_update(data, existing)

            if "brand" in data or "appliance_category" in data:
                brand = str(
                    data.get("brand")
                    if "brand" in data
                    else product_attribute_value(existing, "Brand")
                ).strip()
                appliance_category = str(
                    data.get("appliance_category")
                    if "appliance_category" in data
                    else product_attribute_value(existing, "Appliance Type")
                ).strip()
                update["categories"] = required_premier_categories(
                    products_url, headers, brand, appliance_category
                )
                update["attributes"] = taxonomy_attributes(
                    existing, brand, appliance_category
                )

            if not update:
                return self._json(400, {"error": "Nothing to update."})
            result = request_json(
                f"{products_url}/{existing['id']}",
                headers,
                method="PUT",
                payload=update,
            )
            return self._json(200, {"live": True, "product": product_view(result)})
        except ProductUpdateError as exc:
            return self._json(exc.status, {"error": str(exc)})
        except (TypeError, ValueError, json.JSONDecodeError) as exc:
            return self._json(400, {"error": str(exc) or "Invalid product update."})
        except Exception as exc:
            return self._json(500, {"error": str(exc)})
