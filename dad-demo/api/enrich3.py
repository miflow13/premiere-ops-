from http.server import BaseHTTPRequestHandler
import html
import json
import os
import sys
import re
import urllib.error
import urllib.parse
import urllib.request
from html.parser import HTMLParser

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from auth_guard import session_valid

UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/153 Safari/537.36"
BRANDS = {
    "whirlpool": ("whirlpool.com",), "maytag": ("maytag.com",),
    "kitchenaid": ("kitchenaid.com",), "amana": ("amana.com",),
    "jennair": ("jennair.com",), "jenn-air": ("jennair.com",),
    "ge profile": ("geappliances.com",), "ge": ("geappliances.com",),
    "cafe": ("cafeappliances.com",), "café": ("cafeappliances.com",),
    "frigidaire": ("frigidaire.com",), "electrolux": ("electrolux.com",),
    "lg": ("lg.com",), "samsung": ("samsung.com",),
    "bosch": ("bosch-home.com",), "miele": ("mieleusa.com",),
    "haier": ("haierappliances.com",),
}
DOMAIN_BRAND = {
    "whirlpool.com": "Whirlpool", "maytag.com": "Maytag", "kitchenaid.com": "KitchenAid",
    "amana.com": "Amana", "jennair.com": "JennAir", "geappliances.com": "GE Appliances",
    "cafeappliances.com": "Café", "frigidaire.com": "Frigidaire", "electrolux.com": "Electrolux",
    "lg.com": "LG", "samsung.com": "Samsung", "bosch-home.com": "Bosch",
    "mieleusa.com": "Miele", "haierappliances.com": "Haier",
}
WHIRLPOOL_FAMILY = {"whirlpool.com", "maytag.com", "kitchenaid.com", "amana.com", "jennair.com"}
RETAILERS = ("homedepot.com", "lowes.com", "bestbuy.com", "ajmadison.com", "appliancesconnection.com")
BAD_TITLE = re.compile(r"customer care|owners? center|service\s*&\s*support|welcome to|support center|product help|owner support|search results?|manuals?", re.I)
APPLIANCE_WORDS = re.compile(r"refrigerator|fridge|freezer|range|oven|cooktop|dishwasher|washer|dryer|microwave|ice maker|hood|compactor|cu\.?\s*ft", re.I)


def fetch(url, timeout=7, max_bytes=1_600_000, headers=None):
    h = {"User-Agent": UA, "Accept-Language": "en-US,en;q=0.8", "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8"}
    if headers:
        h.update(headers)
    req = urllib.request.Request(url, headers=h)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read(max_bytes).decode("utf-8", "ignore"), resp.headers.get("content-type", "")


def fetch_resilient(url):
    try:
        page, ctype = fetch(url)
        return page, ctype, "direct"
    except Exception as first:
        headers = {"Accept": "text/plain"}
        key = os.getenv("JINA_API_KEY", "").strip()
        if key:
            headers["Authorization"] = f"Bearer {key}"
        try:
            page, ctype = fetch("https://r.jina.ai/" + url, 9, 1_600_000, headers)
            return page, ctype, "reader"
        except Exception as second:
            raise RuntimeError(f"direct={type(first).__name__};reader={type(second).__name__}")


def clean(value):
    value = value or ""
    value = re.sub(r"<script[\s\S]*?</script>|<style[\s\S]*?</style>", " ", value, flags=re.I)
    value = re.sub(r"<[^>]+>", " ", value)
    value = re.sub(r"[`*_>#|]+", " ", value)
    return re.sub(r"\s+", " ", html.unescape(value)).strip()


def meta(page, key):
    pats = [
        rf'<meta[^>]+property=["\']{re.escape(key)}["\'][^>]+content=["\']([^"\']+)',
        rf'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']{re.escape(key)}["\']',
        rf'<meta[^>]+name=["\']{re.escape(key)}["\'][^>]+content=["\']([^"\']+)',
        rf'<meta[^>]+content=["\']([^"\']+)["\'][^>]+name=["\']{re.escape(key)}["\']',
    ]
    for pat in pats:
        m = re.search(pat, page, re.I)
        if m:
            return html.unescape(m.group(1)).strip()
    return ""


def infer_domains(hint):
    h = (hint or "").lower()
    out = []
    for brand in sorted(BRANDS, key=len, reverse=True):
        if re.search(r"\b" + re.escape(brand) + r"\b", h):
            for domain in BRANDS[brand]:
                if domain not in out:
                    out.append(domain)
    return out


def manufacturer_urls(model, hint):
    domains = infer_domains(hint)
    urls = []
    for domain in domains:
        base = f"https://www.{domain}"
        if domain in WHIRLPOOL_FAMILY:
            urls += [f"{base}/owners-center-pdp.{model}{suffix}.html" for suffix in ("", "00", "01")]
        elif domain == "geappliances.com":
            urls += [f"{base}/appliance/{model}", f"{base}/ge/service-and-support/literature.htm?search={urllib.parse.quote(model)}"]
        elif domain == "frigidaire.com":
            urls += [f"{base}/en/search?search={urllib.parse.quote(model)}"]
        elif domain == "electrolux.com":
            urls += [f"{base}/en/search/?q={urllib.parse.quote(model)}"]
        elif domain == "lg.com":
            urls += [f"{base}/us/search?q={urllib.parse.quote(model)}"]
        elif domain == "samsung.com":
            urls += [f"{base}/us/search/searchMain/?searchTerm={urllib.parse.quote(model)}"]
        elif domain == "bosch-home.com":
            urls += [f"{base}/us/en/search-result?search={urllib.parse.quote(model)}"]
        else:
            urls += [f"{base}/search?q={urllib.parse.quote(model)}"]
    return list(dict.fromkeys(urls)), domains


def flatten_jsonld(obj):
    if isinstance(obj, dict):
        yield obj
        for value in obj.values():
            yield from flatten_jsonld(value)
    elif isinstance(obj, list):
        for value in obj:
            yield from flatten_jsonld(value)


def product_jsonld(page):
    for raw in re.findall(r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>([\s\S]*?)</script>', page, re.I):
        try:
            data = json.loads(html.unescape(raw).strip())
        except Exception:
            continue
        for obj in flatten_jsonld(data):
            typ = obj.get("@type")
            types = typ if isinstance(typ, list) else [typ]
            if any(str(t).lower() == "product" for t in types if t):
                return obj
    return None


def brand_value(value):
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        return value.get("name") or ""
    return ""


def image_values(value):
    out = []
    if isinstance(value, str) and value.strip():
        out.append(value.strip())
    elif isinstance(value, list):
        for item in value:
            out.extend(image_values(item))
    elif isinstance(value, dict):
        out.extend(image_values(value.get("url")))
        out.extend(image_values(value.get("contentUrl")))
    return out


def abs_url(url, base):
    url = html.unescape(str(url or "")).strip()
    if not url or url.startswith(("data:", "blob:")):
        return ""
    if url.startswith("//"):
        url = "https:" + url
    return urllib.parse.urljoin(base, url)


def candidate_titles(page, product):
    values = []
    if product and product.get("name"):
        values.append(clean(str(product.get("name"))))
    for key in ("og:title", "twitter:title"):
        if meta(page, key):
            values.append(clean(meta(page, key)))
    values += [clean(x) for x in re.findall(r"<h1[^>]*>([\s\S]*?)</h1>", page, re.I)[:3]]
    m = re.search(r"<title[^>]*>([\s\S]*?)</title>", page, re.I)
    if m:
        values.append(clean(m.group(1)))
    m = re.search(r"(?mi)^Title:\s*(.+)$", page)
    if m:
        values.append(clean(m.group(1)))
    values += [clean(x) for x in re.findall(r"(?m)^#\s+(.+)$", page)[:3]]
    return [v for v in dict.fromkeys(values) if v]


def choose_title(page, product, model, brand, hint):
    best, best_score = "", -999
    for title in candidate_titles(page, product):
        low = title.lower()
        score = (12 if model.lower() in low else 0) + (7 if APPLIANCE_WORDS.search(title) else 0) + (2 if brand and brand.lower() in low else 0)
        if BAD_TITLE.search(title):
            score -= 25
        if len(title) > 180:
            score -= 3
        if score > best_score:
            best, best_score = title, score
    if best and best_score >= 3 and not BAD_TITLE.search(best):
        return best[:220]
    text = clean(hint)
    if brand:
        m = re.search(re.escape(brand), text, re.I)
        if m:
            text = text[m.start():]
    return text.strip(" -–—|")[:220]


def extract_specs(page, product):
    out = {}
    props = (product or {}).get("additionalProperty")
    if isinstance(props, dict):
        props = [props]
    if isinstance(props, list):
        for prop in props:
            if not isinstance(prop, dict):
                continue
            key = clean(str(prop.get("name") or prop.get("propertyID") or ""))
            value = clean(str(prop.get("value") or ""))
            if key and value and len(key) <= 70 and len(value) <= 180:
                out.setdefault(key, value)
            if len(out) >= 20:
                break
    for m in re.finditer(r"<tr[^>]*>\s*<(?:th|td)[^>]*>([\s\S]{1,160}?)</(?:th|td)>\s*<td[^>]*>([\s\S]{1,240}?)</td>", page, re.I):
        key, value = clean(m.group(1)), clean(m.group(2))
        if 2 <= len(key) <= 70 and 1 <= len(value) <= 180 and key.lower() not in ("price", "quantity", "sku"):
            out.setdefault(key, value)
        if len(out) >= 20:
            break
    text = clean(page)
    patterns = {
        "Height": r"\bHeight\s*:?-?\s*([0-9]+(?:\.[0-9]+)?(?:[-/][0-9]+)?\s*(?:in(?:ches)?|\"))",
        "Width": r"\bWidth\s*:?-?\s*([0-9]+(?:\.[0-9]+)?(?:[-/][0-9]+)?\s*(?:in(?:ches)?|\"))",
        "Depth": r"\bDepth\s*:?-?\s*([0-9]+(?:\.[0-9]+)?(?:[-/][0-9]+)?\s*(?:in(?:ches)?|\"))",
        "Capacity": r"\b(?:Capacity\s*:?-?\s*)?([0-9]+(?:\.[0-9]+)?\s*(?:cu\.?\s*ft\.?|cubic feet))",
    }
    for key, pat in patterns.items():
        m = re.search(pat, text, re.I)
        if m:
            out.setdefault(key, m.group(1).strip())
    if re.search(r"\bENERGY\s*STAR\b", text, re.I):
        out.setdefault("ENERGY STAR", "Yes")
    return out


def extract_features(page, product, specs):
    out = []
    section = re.search(r"(?is)(?:^|\n)#{1,4}\s*(?:Key Features|Features|Highlights)\s*\n(.+?)(?=\n#{1,4}\s|\Z)", page)
    if section:
        for line in section.group(1).splitlines():
            line = clean(re.sub(r"^\s*[-*•]+\s*", "", line))
            if 8 <= len(line) <= 220 and line not in out:
                out.append(line)
            if len(out) >= 10:
                break
    if not out:
        for key, value in specs.items():
            if re.search(r"height|width|depth|voltage|amps?", key, re.I):
                continue
            bullet = f"{key}: {value}"
            if bullet not in out:
                out.append(bullet)
            if len(out) >= 8:
                break
    return out


def collect_images(page, product, model, source_url, title):
    candidates = []
    candidates += image_values((product or {}).get("image"))
    product_like = bool(APPLIANCE_WORDS.search(title or "") or model.lower() in (title or "").lower())
    if product_like:
        candidates += [meta(page, "og:image"), meta(page, "twitter:image")]
    model_re = re.escape(model)
    for tag in re.findall(r"<img\b[^>]*>", page, re.I):
        if not re.search(model_re, html.unescape(tag), re.I):
            continue
        m = re.search(r"(?:src|data-src|data-original)=[\"']([^\"']+)", tag, re.I)
        if m:
            candidates.append(m.group(1))
    out = []
    for candidate in candidates:
        url = abs_url(candidate, source_url)
        low = url.lower()
        if not url or any(x in low for x in ("logo", "icon", "sprite", "favicon", "badge", "placeholder", "energy-star")):
            continue
        if url not in out:
            out.append(url)
        if len(out) >= 8:
            break
    return out


def evaluate(url, page, domains, via, model, hint):
    product = product_jsonld(page) if "<script" in page.lower() else None
    host = urllib.parse.urlparse(url).netloc.lower().replace("www.", "")
    brand = brand_value((product or {}).get("brand"))
    if not brand:
        for domain, label in DOMAIN_BRAND.items():
            if domain in host:
                brand = label
                break
    brand = clean(str(brand))[:80]
    title = choose_title(page, product, model, brand, hint)
    description = clean(str((product or {}).get("description") or meta(page, "og:description") or meta(page, "description") or ""))[:1600]
    if BAD_TITLE.search(description or ""):
        description = ""
    specs = extract_specs(page, product)
    features = extract_features(page, product, specs)
    images = collect_images(page, product, model, url, title)
    return {
        "title": title, "description": description, "brand": brand, "features": features,
        "specs": specs, "images": images, "image_url": images[0] if images else "",
        "source_url": url, "source_host": host, "text": clean(page).lower(),
        "product": product or {}, "via": via,
    }


def score(item, model, domains):
    m = model.lower()
    product = item.get("product") or {}
    exact = m in item.get("text", "") or m in item.get("source_url", "").lower() or m in item.get("title", "").lower() or any(m in str(product.get(k, "")).lower() for k in ("model", "sku", "mpn"))
    points = (15 if exact else 0) + (5 if product else 0) + (3 if item.get("description") else 0) + min(len(item.get("specs") or {}), 10) * .6 + min(len(item.get("features") or []), 8) * .25 + (2 if item.get("images") else 0) + (7 if any(d in item.get("source_host", "") for d in domains) else 0)
    return exact, points


class LinkParser(HTMLParser):
    def __init__(self):
        super().__init__(); self.links = []
    def handle_starttag(self, tag, attrs):
        if tag.lower() == "a":
            href = dict(attrs).get("href")
            if href:
                self.links.append(html.unescape(href))


def search_links(page):
    parser = LinkParser()
    try:
        parser.feed(page)
    except Exception:
        pass
    out = []
    for href in parser.links:
        if href.startswith("//"):
            href = "https:" + href
        parsed = urllib.parse.urlparse(href)
        if "duckduckgo.com" in parsed.netloc and parsed.path.startswith("/l/"):
            href = urllib.parse.parse_qs(parsed.query).get("uddg", [href])[0]
        if href.startswith("http") and href not in out:
            out.append(href)
    return out


def fallback_urls(model, hint, domains):
    q = f'"{model}" appliance {hint}'.strip()
    urls, diag = [], []
    key = os.getenv("JINA_API_KEY", "").strip()
    if key:
        try:
            page, _ = fetch("https://s.jina.ai/?" + urllib.parse.urlencode({"q": q}), 8, 1_000_000, {"Authorization": f"Bearer {key}"})
            urls = re.findall(r"https?://[^\s\)\]\>\"']+", page)
            diag.append(f"jina:{len(urls)}")
        except Exception as e:
            diag.append(f"jina:{type(e).__name__}")
    if not urls:
        for name, url in [
            ("bing", "https://www.bing.com/search?" + urllib.parse.urlencode({"q": q, "count": "10"})),
            ("ddg", "https://lite.duckduckgo.com/lite/?" + urllib.parse.urlencode({"q": q})),
        ]:
            try:
                page, _ = fetch(url, 6, 900_000)
                found = search_links(page)
                diag.append(f"{name}:{len(found)}")
                urls += found
                if found:
                    break
            except Exception as e:
                diag.append(f"{name}:{type(e).__name__}")
    urls = list(dict.fromkeys(urls))
    def rank(url):
        host = urllib.parse.urlparse(url).netloc.lower()
        return (0 if any(d in host for d in domains) else 1, 0 if any(r in host for r in RETAILERS) else 1, 0 if model.lower() in url.lower() else 1)
    urls.sort(key=rank)
    return urls[:8], diag


def resolve(model, hint):
    urls, domains = manufacturer_urls(model, hint)
    best, diagnostics = None, []
    for url in urls[:4]:
        try:
            page, _, via = fetch_resilient(url)
            item = evaluate(url, page, domains, via, model, hint)
            exact, points = score(item, model, domains)
            item.update(exact=exact, score=points)
            diagnostics.append(f"manufacturer:{urllib.parse.urlparse(url).netloc}:{via}:{'match' if exact else 'miss'}")
            if best is None or points > best.get("score", -999):
                best = item
            if exact and item.get("images") and (item.get("description") or item.get("specs")):
                break
        except Exception as e:
            diagnostics.append(f"manufacturer:{type(e).__name__}")
    if not best or not best.get("exact") or not best.get("images"):
        fallbacks, diag = fallback_urls(model, hint, domains)
        diagnostics += diag
        for url in fallbacks[:6]:
            try:
                page, _, via = fetch_resilient(url)
                item = evaluate(url, page, domains, via, model, hint)
                exact, points = score(item, model, domains)
                item.update(exact=exact, score=points)
                if best is None or points > best.get("score", -999) or (exact and item.get("images") and not best.get("images")):
                    best = item
                if exact and item.get("images") and points >= 18:
                    break
            except Exception:
                continue
    if not best or not best.get("exact"):
        return {"status": "not_found", "model": model, "confidence": "low", "features": [], "specs": {}, "images": [], "diagnostic": "; ".join(diagnostics)[:900]}
    return {
        "status": "found" if best.get("title") or best.get("description") else "review",
        "model": model, "confidence": "high" if best.get("score", 0) >= 20 else "medium",
        "title": best.get("title", ""), "description": best.get("description", ""),
        "brand": best.get("brand", ""), "features": best.get("features", []),
        "specs": best.get("specs", {}), "images": best.get("images", []),
        "image_url": (best.get("images") or [""])[0], "image": (best.get("images") or [""])[0],
        "source_url": best.get("source_url", ""), "source_host": best.get("source_host", ""),
        "lookup_via": best.get("via", ""), "diagnostic": "; ".join(diagnostics)[:900],
    }


class handler(BaseHTTPRequestHandler):
    def send_json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers(); self.wfile.write(body)

    def do_POST(self):
        if not session_valid(self.headers):
            return self.send_json(401, {"status": "error", "authenticated": False, "error": "Sign in to Premier Intake first.", "specs": {}})
        try:
            data = json.loads(self.rfile.read(int(self.headers.get("content-length", "0"))) or b"{}")
            model = re.sub(r"\s+", "", str(data.get("model") or "").upper())[:80]
            hint = " ".join(str(data.get(k) or "") for k in ("item", "description", "hint"))[:650]
            if not model:
                return self.send_json(400, {"error": "model is required"})
            self.send_json(200, resolve(model, hint))
        except Exception as e:
            self.send_json(500, {"status": "error", "error": f"{type(e).__name__}: {e}", "features": [], "specs": {}, "images": []})
