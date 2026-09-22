from http.server import BaseHTTPRequestHandler
from html import escape
import base64
import hashlib
import hmac
import time
import json
import os
import sys
import re
import socket
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from auth_guard import session_valid, listing_write_enabled as live_write_enabled
from product_text import clean_product_title


NEW_APPLIANCE_CATEGORY = {"name": "New Appliances", "slug": "new-appliances"}
PREMIER_CONDITION_CATEGORY_NAMES = {
    "new appliances",
    "used appliances",
    "scratch & dent",
    "scratch & dent appliances",
}
PREMIER_CONDITION_CATEGORY_SLUGS = {
    "new-appliances",
    "used-appliances",
    "scratch-and-dent-appliances",
}


def category_by_slug(categories_url, headers, slug):
    lookup_url = categories_url + "?" + urllib.parse.urlencode(
        {"slug": slug, "per_page": 100}
    )
    rows = request_json(lookup_url, headers, method="GET", timeout=8) or []
    return next(
        (row for row in rows if str(row.get("slug") or "").strip().lower() == slug),
        rows[0] if rows else None,
    )


def apply_new_appliance_category(product, existing_product, category_id):
    preserved = []
    for category in (existing_product or {}).get("categories") or []:
        name = str(category.get("name") or "").strip().lower()
        slug = str(category.get("slug") or "").strip().lower()
        if name in PREMIER_CONDITION_CATEGORY_NAMES or slug in PREMIER_CONDITION_CATEGORY_SLUGS:
            continue
        current_id = category.get("id")
        if current_id:
            preserved.append({"id": current_id})
    product["categories"] = preserved + [{"id": category_id}]
    return product


def is_premier_managed_product(product):
    for item in product.get("meta_data") or []:
        if str(item.get("key") or "") != "_premier_intake_managed":
            continue
        return str(item.get("value") or "").strip().lower() in {"1", "true", "yes"}
    return False


def product_has_condition_category(product, names=None, slugs=None):
    names = {str(value).lower() for value in (names or set())}
    slugs = {str(value).lower() for value in (slugs or set())}
    for category in product.get("categories") or []:
        name = str(category.get("name") or "").strip().lower()
        slug = str(category.get("slug") or "").strip().lower()
        if name in names or slug in slugs:
            return True
    return False


def repair_premier_categories(products_url, categories_url, headers):
    category = category_by_slug(categories_url, headers, NEW_APPLIANCE_CATEGORY["slug"])
    if not category or not category.get("id"):
        raise RuntimeError('WooCommerce category "New Appliances" was not found.')
    category_id = category["id"]
    page = 1
    checked = 0
    repaired = []
    while page <= 20:
        list_url = products_url + "?" + urllib.parse.urlencode(
            {"per_page": 100, "page": page, "status": "any"}
        )
        rows = request_json(list_url, headers, method="GET", timeout=15) or []
        if not rows:
            break
        for existing in rows:
            checked += 1
            if not is_premier_managed_product(existing):
                continue
            wrong_condition = product_has_condition_category(
                existing,
                names={"used appliances", "scratch & dent", "scratch & dent appliances"},
                slugs={"used-appliances", "scratch-and-dent-appliances"},
            )
            already_new = product_has_condition_category(
                existing,
                names={"new appliances"},
                slugs={"new-appliances"},
            )
            if already_new and not wrong_condition:
                continue
            payload = {}
            apply_new_appliance_category(payload, existing, category_id)
            product_id = existing.get("id")
            if not product_id:
                continue
            request_json(
                f"{products_url}/{product_id}",
                headers,
                method="PUT",
                payload=payload,
                timeout=12,
            )
            repaired.append(
                {"id": product_id, "sku": str(existing.get("sku") or "").strip()}
            )
        if len(rows) < 100:
            break
        page += 1
    return {"checked": checked, "repaired": repaired}


def html_description(description, features, specs, brand="", model="", item=""):
    parts = []

    identity = []
    if brand:
        identity.append(("Brand", str(brand)))
    if model:
        identity.append(("Model", str(model)))
    if item:
        identity.append(("Appliance Type", str(item)))
    if identity:
        rows = "".join(
            f"<tr><th>{escape(k)}</th><td>{escape(v)}</td></tr>"
            for k, v in identity
        )
        parts.append(f"<h3>Product Details</h3><table><tbody>{rows}</tbody></table>")

    if description:
        parts.append(f"<h3>Product Overview</h3><p>{escape(str(description))}</p>")

    clean_features = [str(item).strip() for item in (features or []) if str(item).strip()]
    if clean_features:
        items = "".join(f"<li>{escape(item)}</li>" for item in clean_features[:24])
        parts.append(f"<h3>Key Features</h3><ul>{items}</ul>")

    specs = dict(specs or {})
    dimensions = []
    other_specs = []
    for key, value in specs.items():
        key = str(key).strip()
        value = str(value).strip()
        if not key or not value:
            continue
        row = (key, value)
        if re.search(
            r"height|width|depth|dimension|clearance|door open|cutout|opening",
            key,
            re.I,
        ):
            dimensions.append(row)
        else:
            other_specs.append(row)

    if dimensions:
        rows = "".join(
            f"<tr><th>{escape(k)}</th><td>{escape(v)}</td></tr>"
            for k, v in dimensions[:30]
        )
        parts.append(f"<h3>Dimensions</h3><table><tbody>{rows}</tbody></table>")

    if other_specs:
        rows = "".join(
            f"<tr><th>{escape(k)}</th><td>{escape(v)}</td></tr>"
            for k, v in other_specs[:80]
        )
        parts.append(f"<h3>Specifications</h3><table><tbody>{rows}</tbody></table>")

    return "".join(parts)


def product_attributes(brand="", model="", item=""):
    rows = []
    for name, value in (
        ("Brand", brand),
        ("Model Number", model),
        ("Appliance Type", item),
    ):
        value = str(value or "").strip()
        if value:
            rows.append(
                {
                    "name": name,
                    "visible": True,
                    "variation": False,
                    "options": [value],
                }
            )
    return rows


def short_description(description, features):
    description = str(description or "").strip()
    clean_features = [str(item).strip() for item in (features or []) if str(item).strip()]
    parts = []
    if description:
        parts.append(f"<p>{escape(description[:700])}</p>")
    if clean_features:
        items = "".join(f"<li>{escape(item)}</li>" for item in clean_features[:5])
        parts.append(f"<ul>{items}</ul>")
    return "".join(parts)




def auth_headers(ck, cs):
    token = base64.b64encode(f"{ck}:{cs}".encode()).decode()
    return {
        "Content-Type": "application/json",
        "Authorization": "Basic " + token,
        "User-Agent": "PremierIntake/1.0",
    }


class WooRequestTimeout(RuntimeError):
    pass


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
    except (TimeoutError, socket.timeout) as exc:
        raise WooRequestTimeout(
            "WooCommerce timed out while processing this product."
        ) from exc
    except urllib.error.URLError as exc:
        if isinstance(getattr(exc, "reason", None), (TimeoutError, socket.timeout)):
            raise WooRequestTimeout(
                "WooCommerce timed out while processing this product."
            ) from exc
        raise


def product_by_sku(products_url, headers, sku, timeout=4):
    sku = str(sku or "").strip()
    if not sku:
        return None
    lookup_url = products_url + "?" + urllib.parse.urlencode(
        {"sku": sku, "per_page": 20}
    )
    rows = request_json(lookup_url, headers, method="GET", timeout=timeout) or []
    exact = [
        row for row in rows
        if str(row.get("sku") or "").strip().upper() == sku.upper()
    ]
    return exact[0] if exact else None



NEW_APPLIANCES_SLUG = "new-appliances"
NEW_APPLIANCES_NAME = "New Appliances"
_CATEGORY_CACHE = {}


def resolve_product_category(products_url, headers, slug=NEW_APPLIANCES_SLUG, name=NEW_APPLIANCES_NAME):
    cache_key = (products_url, slug)
    cached = _CATEGORY_CACHE.get(cache_key)
    if cached:
        return cached

    categories_url = products_url + "/categories"
    lookup_url = categories_url + "?" + urllib.parse.urlencode(
        {"slug": slug, "per_page": 100}
    )
    rows = request_json(lookup_url, headers, method="GET", timeout=8) or []
    category = next(
        (
            row
            for row in rows
            if str(row.get("slug") or "").strip().lower() == slug.lower()
        ),
        None,
    )

    if not category:
        lookup_url = categories_url + "?" + urllib.parse.urlencode(
            {"search": name, "per_page": 100}
        )
        rows = request_json(lookup_url, headers, method="GET", timeout=8) or []
        category = next(
            (
                row
                for row in rows
                if str(row.get("name") or "").strip().lower() == name.lower()
            ),
            None,
        )

    category_id = int((category or {}).get("id") or 0)
    if not category_id:
        raise RuntimeError(
            f'WooCommerce category "{name}" ({slug}) could not be found.'
        )

    resolved = {
        "id": category_id,
        "name": str(category.get("name") or name),
        "slug": str(category.get("slug") or slug),
    }
    _CATEGORY_CACHE[cache_key] = resolved
    return resolved


def category_is_inventory_condition(category):
    slug = str((category or {}).get("slug") or "").strip().lower()
    name = re.sub(
        r"\s+",
        " ",
        str((category or {}).get("name") or "").strip().lower(),
    )
    if slug in {
        "new-appliances",
        "used-appliances",
        "scratch-and-dent-appliances",
        "scratch-dent-appliances",
    }:
        return True
    return name in {
        "new appliance",
        "new appliances",
        "used appliance",
        "used appliances",
        "scratch & dent",
        "scratch & dent appliance",
        "scratch & dent appliances",
        "scratch and dent",
        "scratch and dent appliance",
        "scratch and dent appliances",
    }


def new_appliances_category_payload(existing_categories, new_category):
    rows = []
    seen = set()
    for category in existing_categories or []:
        if category_is_inventory_condition(category):
            continue
        category_id = int((category or {}).get("id") or 0)
        if category_id and category_id not in seen:
            rows.append({"id": category_id})
            seen.add(category_id)
    if new_category["id"] not in seen:
        rows.append({"id": new_category["id"]})
    return rows


def premier_intake_managed(product):
    for row in (product or {}).get("meta_data") or []:
        if str(row.get("key") or "") != "_premier_intake_managed":
            continue
        return str(row.get("value") or "").strip().lower() in {
            "1",
            "true",
            "yes",
        }
    return False


def repair_premier_categories(products_url, headers):
    new_category = resolve_product_category(products_url, headers)
    checked = 0
    managed = 0
    moved = 0
    unchanged = 0
    errors = []

    for page in range(1, 51):
        list_url = products_url + "?" + urllib.parse.urlencode(
            {"status": "publish", "per_page": 100, "page": page}
        )
        rows = request_json(list_url, headers, method="GET", timeout=15) or []
        if not rows:
            break

        for product in rows:
            checked += 1
            if not premier_intake_managed(product):
                continue
            managed += 1

            categories = product.get("categories") or []
            desired = new_appliances_category_payload(categories, new_category)
            current_ids = {
                int(category.get("id") or 0)
                for category in categories
                if int(category.get("id") or 0)
            }
            desired_ids = {category["id"] for category in desired}
            has_new = new_category["id"] in current_ids
            has_wrong_condition = any(
                category_is_inventory_condition(category)
                and int(category.get("id") or 0) != new_category["id"]
                for category in categories
            )

            if current_ids == desired_ids and has_new and not has_wrong_condition:
                unchanged += 1
                continue

            product_id = int(product.get("id") or 0)
            if not product_id:
                errors.append(
                    {
                        "sku": str(product.get("sku") or ""),
                        "error": "Missing WooCommerce product id",
                    }
                )
                continue
            try:
                request_json(
                    f"{products_url}/{product_id}",
                    headers,
                    method="PUT",
                    payload={"categories": desired},
                    timeout=15,
                )
                moved += 1
            except Exception as exc:
                errors.append(
                    {
                        "id": product_id,
                        "sku": str(product.get("sku") or ""),
                        "error": str(exc),
                    }
                )

        if len(rows) < 100:
            break

    return {
        "checked": checked,
        "managed": managed,
        "moved": moved,
        "unchanged": unchanged,
        "errors": errors,
        "category": new_category,
    }


def write_product_with_image_fallback(products_url, headers, product, existing_id=None):
    """Write safely, recovering from slow remote-image imports without duplicate creates."""
    method = "PUT" if existing_id else "POST"
    url = f"{products_url}/{existing_id}" if existing_id else products_url
    sku = str(product.get("sku") or "").strip()
    has_images = bool(product.get("images"))
    first_timeout = 6 if has_images else 15

    try:
        result = request_json(
            url,
            headers,
            method=method,
            payload=product,
            timeout=first_timeout,
        )
        return result, None
    except WooRequestTimeout as exc:
        # A POST can finish in WooCommerce even if our client times out waiting
        # for the response. Re-read by SKU before retrying to avoid duplicates.
        if not existing_id and sku:
            recovered = product_by_sku(products_url, headers, sku, timeout=4)
            if recovered:
                return recovered, (
                    "WooCommerce finished creating the product after the response timed out."
                )
        if not has_images:
            raise
        first_error = str(exc)
    except RuntimeError as exc:
        if not has_images:
            raise
        first_error = str(exc)

    retry_product = dict(product)
    retry_product.pop("images", None)
    try:
        result = request_json(
            url,
            headers,
            method=method,
            payload=retry_product,
            timeout=12,
        )
        return result, first_error
    except WooRequestTimeout as exc:
        # Same duplicate-safety check after the no-image retry.
        if not existing_id and sku:
            recovered = product_by_sku(products_url, headers, sku, timeout=4)
            if recovered:
                return recovered, (
                    first_error
                    + " Retried without images; WooCommerce finished after the response timed out."
                )
        raise WooRequestTimeout(
            "WooCommerce timed out twice while creating this product, including a retry without remote images."
        ) from exc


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
            live_writes_allowed = live_write_enabled()
            action = str(data.get("action") or "").strip().lower()

            model = str(data.get("model") or "").strip()
            requested_status = str(data.get("status") or "draft").lower()
            status = requested_status if requested_status in ("draft", "publish", "private") else "draft"
            regular_price = data.get("regular_price")
            sale_price = data.get("sale_price")
            brand = str(data.get("brand") or "").strip()
            item = str(data.get("item") or "").strip()
            source_url = str(data.get("source_url") or "").strip()
            confidence = str(data.get("confidence") or "").strip()
            features = data.get("features") or []
            specs = data.get("specs") or {}

            product = {
                "name": clean_product_title(data.get("title")) or model or "Appliance",
                "type": "simple",
                "status": status,
                "sku": model,
                "description": html_description(
                    data.get("description") or "",
                    features,
                    specs,
                    brand,
                    model,
                    item,
                ),
                "short_description": short_description(
                    data.get("description") or "",
                    features,
                ),
                "attributes": product_attributes(brand, model, item),
                "regular_price": "" if regular_price in (None, "") else str(regular_price),
                "manage_stock": True,
                "stock_quantity": int(data.get("quantity") or 1),
                "stock_status": "instock",
                "catalog_visibility": "visible",
                "meta_data": [
                    {"key": "_premier_intake_managed", "value": "1"},
                    {"key": "_premier_research_source", "value": source_url},
                    {"key": "_premier_research_confidence", "value": confidence},
                    {"key": "_premier_researched_brand", "value": brand},
                    {"key": "_premier_listing_condition", "value": "new"},
                ],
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
                        "error": "Unlock Premier Intake before syncing live website inventory.",
                    },
                )

            headers = auth_headers(ck, cs)
            products_url = base + "/wp-json/wc/v3/products"
            categories_url = base + "/wp-json/wc/v3/products/categories"

            if str(data.get("action") or "").strip().lower() == "repair_managed_categories":
                repair = repair_premier_categories(products_url, categories_url, headers)
                return self._json(
                    200,
                    {
                        "live": True,
                        "repaired": len(repair["repaired"]),
                        "checked": repair["checked"],
                        "products": repair["repaired"],
                        "category": NEW_APPLIANCE_CATEGORY["name"],
                    },
                )

            existing = []
            if model:
                lookup_url = products_url + "?" + urllib.parse.urlencode({"sku": model, "per_page": 20})
                existing = request_json(lookup_url, headers, method="GET") or []
                existing = [p for p in existing if str(p.get("sku") or "").strip().upper() == model.upper()]

            new_category = category_by_slug(
                categories_url,
                headers,
                NEW_APPLIANCE_CATEGORY["slug"],
            )
            if not new_category or not new_category.get("id"):
                raise RuntimeError('WooCommerce category "New Appliances" was not found.')
            apply_new_appliance_category(
                product,
                existing[0] if existing else None,
                new_category["id"],
            )

            if existing:
                product_id = existing[0].get("id")
                result, image_warning = write_product_with_image_fallback(
                    products_url, headers, product, existing_id=product_id
                )
                action = "updated"
            else:
                result, image_warning = write_product_with_image_fallback(
                    products_url, headers, product
                )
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
                    "image_warning": image_warning or "",
                },
            )
        except Exception as e:
            return self._json(500, {"live": False, "error": str(e)})
