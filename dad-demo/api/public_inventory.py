from http.server import BaseHTTPRequestHandler
from html.parser import HTMLParser
import html
import json
import math
import os
import sys
import re
import urllib.parse
import urllib.request

BASE = "https://premierappliancesolution.com"
CATEGORIES = [
    ("New Appliances", "/product-category/new-appliances/"),
    ("Used Appliances", "/product-category/used-appliances/"),
    ("Scratch & Dent Appliances", "/product-category/scratch-and-dent-appliances/"),
]
UA = "Mozilla/5.0 (compatible; PremierIntake/1.0; +https://premierappliancesolution.com)"

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from auth_guard import session_valid


def fetch(url, timeout=12):
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": UA,
            "Accept-Language": "en-US,en;q=0.8",
            "Accept": "text/html,application/xhtml+xml",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", "ignore")


def money_value(value):
    if not value:
        return ""
    match = re.search(r"(?:\$|USD\s*)\s*([0-9][0-9,]*(?:\.\d{1,2})?)", value, re.I)
    return match.group(1).replace(",", "") if match else ""


def clean(value):
    return re.sub(r"\s+", " ", html.unescape(value or "")).strip()


class ProductArchiveParser(HTMLParser):
    def __init__(self, fallback_category):
        super().__init__(convert_charrefs=True)
        self.fallback_category = fallback_category
        self.products = []
        self.current = None
        self.capture_title = False
        self.capture_price = False
        self.capture_del = False
        self.capture_ins = False
        self.title_parts = []
        self.price_parts = []
        self.del_parts = []
        self.ins_parts = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = (attrs.get("class") or "").split()
        if tag == "li" and "product" in classes:
            cats = []
            for cls in classes:
                if cls.startswith("product_cat-"):
                    slug = cls[len("product_cat-"):]
                    cats.append(slug.replace("-", " ").title())
            self.current = {
                "name": "",
                "permalink": "",
                "image": "",
                "price_text": "",
                "regular_price": "",
                "sale_price": "",
                "categories": cats or [self.fallback_category],
            }
            return
        if not self.current:
            return
        if tag == "a" and not self.current["permalink"]:
            href = attrs.get("href") or ""
            if href.startswith("/"):
                href = BASE + href
            if href.startswith("http"):
                self.current["permalink"] = href
        if tag == "img" and not self.current["image"]:
            src = attrs.get("data-lazy-src") or attrs.get("data-src") or attrs.get("src") or ""
            if src.startswith("//"):
                src = "https:" + src
            self.current["image"] = src
        if tag in ("h2", "h3") and ("woocommerce-loop-product__title" in classes or "product-title" in classes):
            self.capture_title = True
            self.title_parts = []
        if tag == "span" and "price" in classes:
            self.capture_price = True
            self.price_parts = []
        if tag == "del" and self.capture_price:
            self.capture_del = True
            self.del_parts = []
        if tag == "ins" and self.capture_price:
            self.capture_ins = True
            self.ins_parts = []

    def handle_data(self, data):
        if not self.current:
            return
        if self.capture_title:
            self.title_parts.append(data)
        if self.capture_price:
            self.price_parts.append(data)
        if self.capture_del:
            self.del_parts.append(data)
        if self.capture_ins:
            self.ins_parts.append(data)

    def handle_endtag(self, tag):
        if not self.current:
            return
        if tag in ("h2", "h3") and self.capture_title:
            self.capture_title = False
            self.current["name"] = clean(" ".join(self.title_parts))
        elif tag == "del" and self.capture_del:
            self.capture_del = False
            self.current["regular_price"] = money_value(clean(" ".join(self.del_parts)))
        elif tag == "ins" and self.capture_ins:
            self.capture_ins = False
            self.current["sale_price"] = money_value(clean(" ".join(self.ins_parts)))
        elif tag == "span" and self.capture_price:
            self.capture_price = False
            text = clean(" ".join(self.price_parts))
            self.current["price_text"] = text
            amounts = re.findall(r"\$\s*([0-9][0-9,]*(?:\.\d{1,2})?)", text)
            amounts = [x.replace(",", "") for x in amounts]
            if not self.current["regular_price"] and amounts:
                self.current["regular_price"] = amounts[0]
            if not self.current["sale_price"] and len(amounts) > 1:
                self.current["sale_price"] = amounts[-1]
        elif tag == "li":
            if self.current.get("name") and self.current.get("permalink"):
                self.products.append(self.current)
            self.current = None
            self.capture_title = self.capture_price = False
            self.capture_del = self.capture_ins = False


def parse_page(page_html, category):
    parser = ProductArchiveParser(category)
    parser.feed(page_html)
    return parser.products


def page_count(page_html, product_count):
    match = re.search(r"Showing\s+(?:\d+|all)(?:\s*[–-]\s*\d+)?\s+of\s+(\d+)\s+results", clean(page_html), re.I)
    if match:
        total = int(match.group(1))
        return max(1, math.ceil(total / 12)) if total else 1
    return 1 if product_count else 0


def scrape_inventory():
    products = []
    seen = set()
    category_counts = {}
    errors = []

    for category, path in CATEGORIES:
        try:
            first_url = BASE + path
            first_html = fetch(first_url)
            first_products = parse_page(first_html, category)
            pages = min(10, page_count(first_html, len(first_products)))
            batches = [first_products]
            for page in range(2, pages + 1):
                try:
                    page_html = fetch(f"{first_url}page/{page}/")
                    batches.append(parse_page(page_html, category))
                except Exception as exc:
                    errors.append(f"{category} page {page}: {type(exc).__name__}")
            count = 0
            for batch in batches:
                for product in batch:
                    key = product["permalink"].rstrip("/")
                    if key in seen:
                        continue
                    seen.add(key)
                    count += 1
                    regular = product.get("regular_price") or ""
                    sale = product.get("sale_price") or ""
                    current = sale or regular
                    products.append(
                        {
                            "id": 0,
                            "name": product.get("name") or "Untitled appliance",
                            "sku": "",
                            "status": "publish",
                            "permalink": product.get("permalink") or "",
                            "regular_price": regular,
                            "sale_price": sale,
                            "price": current,
                            "stock_status": "instock",
                            "stock_quantity": None,
                            "manage_stock": False,
                            "image": product.get("image") or "",
                            "date_created": "",
                            "date_modified": "",
                            "categories": [{"name": c} for c in (product.get("categories") or [category])],
                            "source": "public-site",
                        }
                    )
            category_counts[category] = count
        except Exception as exc:
            category_counts[category] = 0
            errors.append(f"{category}: {type(exc).__name__}: {exc}")

    return products, category_counts, errors


class handler(BaseHTTPRequestHandler):
    def _json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "s-maxage=300, stale-while-revalidate=900")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if not session_valid(self.headers):
            return self._json(
                401,
                {
                    "source": "public-site",
                    "writable": False,
                    "authenticated": False,
                    "error": "Sign in to Premier Intake to view website inventory.",
                },
            )
        try:
            products, category_counts, errors = scrape_inventory()
            return self._json(
                200,
                {
                    "source": "public-site",
                    "writable": False,
                    "configured": False,
                    "products": products,
                    "total": len(products),
                    "category_counts": category_counts,
                    "errors": errors,
                    "site_url": BASE,
                    "message": "Inventory is being read from Premier Appliance Solutions' public WooCommerce pages. Exact stock quantities and write access require the WooCommerce API connection.",
                },
            )
        except Exception as exc:
            return self._json(500, {"source": "public-site", "writable": False, "error": str(exc)})
