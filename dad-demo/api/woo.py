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
import time
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from auth_guard import session_valid, write_enabled
from product_text import clean_product_title
from premier_log import REQUEST_ID_HEADER, log, log_exception, new_request_id
from woo_category_taxonomy import (
    infer_product_taxonomy,
    taxonomy_payload,
)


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


REPAIR_TIME_BUDGET_SECONDS = 20
REPAIR_MAX_PAGES = 50


def memoized_get(request_fn):
    """Cache GET responses by URL for the lifetime of one repair run.

    Every managed product resolves the same handful of categories; without a
    cache each product costs three or more WooCommerce round trips and a large
    store cannot finish inside the serverless time limit.
    """
    cache = {}

    def wrapped(url, headers, method="GET", payload=None, timeout=15):
        if method != "GET":
            cache.clear()
            return request_fn(url, headers, method=method, payload=payload, timeout=timeout)
        if url not in cache:
            cache[url] = request_fn(url, headers, method="GET", timeout=timeout)
        return cache[url]

    return wrapped


def repair_premier_categories(products_url, headers, start_page=1, time_budget=REPAIR_TIME_BUDGET_SECONDS):
    checked = 0
    managed = 0
    moved = 0
    unchanged = 0
    errors = []
    partial = False
    next_page = None
    categories_url = products_url + "/categories"
    cached_request = memoized_get(request_json)
    started = time.monotonic()

    page = max(1, int(start_page or 1))
    while page <= REPAIR_MAX_PAGES:
        if time.monotonic() - started > time_budget:
            partial = True
            next_page = page
            break
        list_url = products_url + "?" + urllib.parse.urlencode(
            {"status": "any", "per_page": 100, "page": page}
        )
        rows = request_json(list_url, headers, method="GET", timeout=15) or []
        if not rows:
            break

        for product in rows:
            checked += 1
            if not premier_intake_managed(product):
                continue
            managed += 1

            inferred = infer_product_taxonomy(product)
            desired = taxonomy_payload(
                categories_url,
                headers,
                cached_request,
                condition="new",
                brand=inferred["brand"],
                appliance_category=inferred["appliance_category"],
            )
            if not desired:
                unchanged += 1
                continue

            current_ids = {
                int(category.get("id") or 0)
                for category in (product.get("categories") or [])
                if int(category.get("id") or 0)
            }
            desired_ids = {int(category.get("id") or 0) for category in desired}
            if current_ids == desired_ids:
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
        page += 1

    return {
        "checked": checked,
        "managed": managed,
        "moved": moved,
        "unchanged": unchanged,
        "errors": errors,
        "partial": partial,
        "next_page": next_page,
    }

STOCK_SYNC_META_KEY = "_premier_last_stock_sync"


def stock_sync_token(product):
    for row in (product or {}).get("meta_data") or []:
        if str((row or {}).get("key") or "") == STOCK_SYNC_META_KEY:
            return str((row or {}).get("value") or "").strip()
    return ""


def restock_update(existing, added_quantity, sync_token=""):
    """Build the minimal PUT for a SKU that already exists on the website.

    A shipment that contains a model Premier already sells is a restock, not a
    new listing. Only stock changes: the title, description, prices, images,
    categories and attributes stay exactly as they are on the website, because
    Website Inventory may have edited them since the product was first
    published. Stock is added to the current quantity, never replaced.
    """
    existing = existing or {}
    added = max(0, int(added_quantity or 0))
    manage_stock = bool(existing.get("manage_stock"))
    previous = None
    if manage_stock:
        try:
            previous = int(existing.get("stock_quantity") or 0)
        except (TypeError, ValueError):
            previous = 0
    new_quantity = (previous or 0) + added
    update = {
        "manage_stock": True,
        "stock_quantity": new_quantity,
        "stock_status": "instock" if new_quantity > 0 else "outofstock",
    }
    status = str(existing.get("status") or "").lower()
    if status in {"draft", "pending"}:
        update["status"] = "publish"
    if sync_token:
        update["meta_data"] = [{"key": STOCK_SYNC_META_KEY, "value": sync_token}]
    return update, previous, added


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


MAX_LISTING_IMAGES = 8
# api/*.py may run for 30 seconds (vercel.json). The read plus the photo import
# must fit inside that, or Vercel stops the function partway through.
ATTACH_READ_TIMEOUT = 6
ATTACH_WRITE_TIMEOUT = 20


class ImageAttachRefused(RuntimeError):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def listing_image_urls(values):
    """Web photo URLs for a listing, deduplicated, at most MAX_LISTING_IMAGES."""
    urls = []
    for src in values or []:
        src = str(src or "").strip()
        if src.startswith(("http://", "https://")) and src not in urls:
            urls.append(src)
    return urls[:MAX_LISTING_IMAGES]


def attach_listing_images(products_url, headers, product_id, model, image_urls, check_only=False):
    """Give a listing its photos when it has none.

    Photos already on the website are never replaced, because they may have been
    chosen in Website Inventory. ``check_only`` reports the photo count without
    writing, to confirm an import that outlived its request.
    """
    url = f"{products_url}/{product_id}"
    current = request_json(url, headers, timeout=ATTACH_READ_TIMEOUT) or {}
    sku = str(current.get("sku") or "").strip()
    if sku.upper() != str(model or "").strip().upper():
        raise ImageAttachRefused(409, f"Listing {product_id} is model {sku or 'unknown'}, not {model}.")
    count = len(current.get("images") or [])
    if check_only or count or not image_urls:
        return {"attached": 0, "image_count": count}
    result = request_json(
        url,
        headers,
        method="PUT",
        payload={"images": [{"src": src} for src in image_urls]},
        timeout=ATTACH_WRITE_TIMEOUT,
    ) or {}
    count = len(result.get("images") or [])
    return {"attached": count, "image_count": count}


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
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _attach_images(self, data, products_url, headers):
        try:
            product_id = int(data.get("product_id") or 0)
        except (TypeError, ValueError):
            product_id = 0
        model = str(data.get("model") or "").strip()
        if product_id <= 0 or not model:
            return self._json(400, {"error": "Missing product id or model number."})
        image_urls = listing_image_urls(data.get("images"))
        check_only = bool(data.get("check_only"))
        base = {"live": True, "action": "attach_images", "id": product_id, "sku": model}
        try:
            outcome = attach_listing_images(
                products_url, headers, product_id, model, image_urls, check_only=check_only
            )
        except ImageAttachRefused as exc:
            return self._json(exc.status, {**base, "error": str(exc)})
        except WooRequestTimeout:
            # WooCommerce keeps importing after the request gives up, so this is
            # not a failure yet; the client re-checks with check_only.
            log("woo.attach_images", request_id=self._request_id(), product_id=product_id, sku=model, outcome="pending")
            return self._json(202, {**base, "pending": True, "message": "WooCommerce is still importing the photos."})
        except RuntimeError as exc:
            log("woo.attach_images", request_id=self._request_id(), product_id=product_id, sku=model, outcome="rejected")
            return self._json(502, {**base, "error": f"WooCommerce could not add the photos. {exc}"})
        log(
            "woo.attach_images",
            request_id=self._request_id(),
            product_id=product_id,
            sku=model,
            outcome="checked" if check_only else ("attached" if outcome["attached"] else "kept-existing"),
            image_count=outcome["image_count"],
        )
        return self._json(200, {**base, "pending": False, **outcome})

    def do_POST(self):
        data = {}
        try:
            length = int(self.headers.get("content-length", "0"))
            data = json.loads(self.rfile.read(length) or b"{}")
            if not isinstance(data, dict):
                data = {}
            base = os.getenv("WC_BASE_URL", "").rstrip("/")
            ck = os.getenv("WC_CONSUMER_KEY", "")
            cs = os.getenv("WC_CONSUMER_SECRET", "")
            live_writes_allowed = write_enabled()
            action = str(data.get("action") or "").strip().lower()

            model = str(data.get("model") or "").strip()
            requested_status = str(data.get("status") or "draft").lower()
            status = requested_status if requested_status in ("draft", "publish", "private") else "draft"
            regular_price = data.get("regular_price")
            sale_price = data.get("sale_price")
            brand = str(data.get("brand") or "").strip()
            item = str(data.get("item") or data.get("appliance_category") or "").strip()
            condition = "new"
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
                    {"key": "_premier_listing_condition", "value": condition},
                ],
            }
            if sale_price not in (None, ""):
                product["sale_price"] = str(sale_price)
            else:
                product["sale_price"] = ""

            # Photos are not part of the create. WooCommerce downloads every photo
            # inside the request, which used to run past the timeout and publish
            # the listing without them. The client attaches them afterwards with
            # action=attach_images.
            image_urls = listing_image_urls([data.get("image_url"), *(data.get("images") or [])])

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
                        "shipment_write_enabled": False,
                        "error": "Live WooCommerce shipment publishing is locked on this deployment.",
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

            if action in {"repair_categories", "repair_managed_categories"}:
                try:
                    start_page = int(data.get("page") or 1)
                except (TypeError, ValueError):
                    start_page = 1
                repair = repair_premier_categories(products_url, headers, start_page=start_page)
                log(
                    "woo.repair_categories",
                    request_id=self._request_id(),
                    start_page=start_page,
                    checked=repair["checked"],
                    managed=repair["managed"],
                    moved=repair["moved"],
                    errors=len(repair["errors"]),
                    partial=repair["partial"],
                )
                return self._json(
                    200,
                    {
                        "live": True,
                        "action": "repair_categories",
                        "repaired": repair["moved"],
                        **repair,
                    },
                )

            if action == "attach_images":
                return self._attach_images(data, products_url, headers)

            existing = []
            if model:
                lookup_url = products_url + "?" + urllib.parse.urlencode({"sku": model, "per_page": 20})
                existing = request_json(lookup_url, headers, method="GET") or []
                existing = [p for p in existing if str(p.get("sku") or "").strip().upper() == model.upper()]

            sync_token = str(data.get("sync_token") or "").strip()[:200]
            previous_stock = None
            added_quantity = 0
            if existing:
                current = existing[0]
                product_id = current.get("id")
                # Fill an empty listing; never offer to replace photos it has.
                pending_images = [] if current.get("images") else image_urls
                if sync_token and stock_sync_token(current) == sync_token:
                    # This exact shipment already restocked the product. A client
                    # retry, a double-started sync, or a second device must not
                    # add the units again.
                    result = current
                    image_warning = None
                    action = "already-synced"
                else:
                    update, previous_stock, added_quantity = restock_update(
                        current, product["stock_quantity"], sync_token
                    )
                    result = request_json(
                        f"{products_url}/{product_id}",
                        headers,
                        method="PUT",
                        payload=update,
                        timeout=15,
                    )
                    image_warning = None
                    action = "restocked"
            else:
                product["categories"] = taxonomy_payload(
                    products_url + "/categories",
                    headers,
                    request_json,
                    condition=condition,
                    brand=brand,
                    appliance_category=item,
                )
                if sync_token:
                    # Same token as a restock writes, so a retry of a create that
                    # finished after its response was lost cannot add stock twice.
                    product["meta_data"].append({"key": STOCK_SYNC_META_KEY, "value": sync_token})
                result, image_warning = write_product_with_image_fallback(
                    products_url, headers, product
                )
                action = "created"
                pending_images = image_urls
                added_quantity = product["stock_quantity"]

            log(
                "woo.upsert",
                request_id=self._request_id(),
                sku=model,
                action=action,
                product_id=result.get("id") if isinstance(result, dict) else None,
                previous_stock=previous_stock,
                added=added_quantity,
                image_warning=bool(image_warning),
                pending_images=len(pending_images),
            )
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
                    "previous_stock_quantity": previous_stock,
                    "added_quantity": added_quantity,
                    "image_warning": image_warning or "",
                    "pending_images": pending_images,
                },
            )
        except Exception as e:
            log_exception("woo.upsert", e, self._request_id(), sku=str(data.get("model") or "")[:80])
            return self._json(500, {"live": False, "error": str(e)})
