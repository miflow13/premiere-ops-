from http.server import BaseHTTPRequestHandler
import html, json, os, re, sys, urllib.error, urllib.parse, urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from auth_guard import session_valid

UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/153 Safari/537.36"
BRANDS = {
    "whirlpool": ("whirlpool.com",),
    "maytag": ("maytag.com",),
    "kitchenaid": ("kitchenaid.com",),
    "amana": ("amana.com",),
    "jennair": ("jennair.com",),
    "jenn-air": ("jennair.com",),
    "ge profile": ("geappliances.com",),
    "ge": ("geappliances.com",),
    "cafe": ("cafeappliances.com",),
    "café": ("cafeappliances.com",),
    "frigidaire": ("frigidaire.com",),
    "electrolux": ("electrolux.com",),
    "lg": ("lg.com",),
    "samsung": ("samsung.com",),
    "bosch": ("bosch-home.com",),
    "miele": ("mieleusa.com",),
    "haier": ("haierappliances.com",),
}
WHIRLPOOL_FAMILY = {"whirlpool.com", "maytag.com", "kitchenaid.com", "amana.com", "jennair.com"}
DOMAIN_BRAND = {d: b.title() for b, ds in BRANDS.items() for d in ds}
DOMAIN_BRAND.update({
    "kitchenaid.com": "KitchenAid",
    "jennair.com": "JennAir",
    "geappliances.com": "GE Appliances",
    "cafeappliances.com": "Café",
    "lg.com": "LG",
})
BAD_TITLE = re.compile(r"(?:customer care|owners? center|service\s*&\s*support|welcome to|support center|product help|owner support)", re.I)
APPLIANCE_WORDS = re.compile(r"(?:refrigerator|fridge|freezer|range|oven|cooktop|dishwasher|washer|dryer|microwave|ice maker|compactor|hood|appliance|cu\.?\s*ft)", re.I)


def fetch(url, timeout=6, max_bytes=1_600_000, headers=None):
    h = {
        "User-Agent": UA,
        "Accept-Language": "en-US,en;q=0.8",
        "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
    }
    if headers:
        h.update(headers)
    req = urllib.request.Request(url, headers=h)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(max_bytes).decode("utf-8", "ignore"), r.headers.get("content-type", "")


def fetch_resilient(url):
    try:
        page, ctype = fetch(url)
        return page, ctype, "direct"
    except Exception as direct_error:
        headers = {"Accept": "text/plain"}
        key = os.getenv("JINA_API_KEY", "").strip()
        if key:
            headers["Authorization"] = f"Bearer {key}"
        try:
            page, ctype = fetch("https://r.jina.ai/" + url, 9, 1_600_000, headers)
            return page, ctype, "reader"
        except Exception as reader_error:
            raise RuntimeError(
                f"direct={type(direct_error).__name__};reader={type(reader_error).__name__}"
            )


def clean(value):
    value = re.sub(r"<script[\s\S]*?</script>|<style[\s\S]*?</style>", " ", value or "", flags=re.I)
    value = re.sub(r"<[^>]+>", " ", value)
    value = re.sub(r"[`*_>#|]+", " ", value)
    return re.sub(r"\s+", " ", html.unescape(value)).strip()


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
    out = []
    domains = infer_domains(hint)
    for domain in domains:
        base = f"https://www.{domain}"
        if domain in WHIRLPOOL_FAMILY:
            out.extend(f"{base}/owners-center-pdp.{model}{suffix}.html" for suffix in ("", "00", "01"))
        elif domain == "geappliances.com":
            out.extend([
                f"{base}/appliance/{model}",
                f"{base}/ge/service-and-support/literature.htm?search={urllib.parse.quote(model)}",
            ])
        elif domain == "lg.com":
            out.append(f"{base}/us/search?q={urllib.parse.quote(model)}")
        elif domain == "samsung.com":
            out.append(f"{base}/us/search/searchMain/?searchTerm={urllib.parse.quote(model)}")
        elif domain == "bosch-home.com":
            out.append(f"{base}/us/en/search-result?search={urllib.parse.quote(model)}")
        elif domain == "mieleusa.com":
            out.append(f"{base}/e/search-{urllib.parse.quote(model)}")
        else:
            out.append(f"{base}/search?q={urllib.parse.quote(model)}")
    return list(dict.fromkeys(out)), domains


def meta(page, key):
    patterns = [
        rf'<meta[^>]+property=["\']{re.escape(key)}["\'][^>]+content=["\']([^"\']+)',
        rf'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']{re.escape(key)}["\']',
        rf'<meta[^>]+name=["\']{re.escape(key)}["\'][^>]+content=["\']([^"\']+)',
        rf'<meta[^>]+content=["\']([^"\']+)["\'][^>]+name=["\']{re.escape(key)}["\']',
    ]
    for pattern in patterns:
        match = re.search(pattern, page, re.I)
        if match:
            return html.unescape(match.group(1)).strip()
    return ""


def jsonld_product(page):
    raws = re.findall(
        r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>([\s\S]*?)</script>',
        page,
        re.I,
    )
    for raw in raws:
        try:
            data = json.loads(html.unescape(raw).strip())
        except Exception:
            continue
        stack = data if isinstance(data, list) else [data]
        while stack:
            obj = stack.pop()
            if isinstance(obj, list):
                stack.extend(obj)
                continue
            if not isinstance(obj, dict):
                continue
            typ = obj.get("@type")
            types = typ if isinstance(typ, list) else [typ]
            if any(str(t).lower() == "product" for t in types if t):
                return obj
            for value in obj.values():
                if isinstance(value, (dict, list)):
                    stack.append(value)
    return None


def image_value(value):
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        for item in value:
            found = image_value(item)
            if found:
                return found
    if isinstance(value, dict):
        return value.get("url") or value.get("contentUrl") or ""
    return ""


def absolute_image(url, source_url):
    if not url:
        return ""
    url = html.unescape(str(url)).strip()
    if url.startswith("//"):
        url = "https:" + url
    return urllib.parse.urljoin(source_url, url)


def extract_image(page, product, model, source_url):
    candidates = []
    if product:
        candidates.append(image_value(product.get("image")))
    candidates.extend([meta(page, "og:image"), meta(page, "twitter:image")])
    # Reader output and many product pages expose absolute image URLs in the body.
    candidates.extend(re.findall(r'https?://[^\s\)\]\>"\']+\.(?:jpg|jpeg|png|webp)(?:\?[^\s\)\]\>"\']*)?', page, re.I))
    normalized = []
    for candidate in candidates:
        url = absolute_image(candidate, source_url)
        low = url.lower()
        if not url or any(word in low for word in ("logo", "icon", "sprite", "favicon", "placeholder")):
            continue
        if url not in normalized:
            normalized.append(url)
    if not normalized:
        return ""
    model_low = model.lower()
    normalized.sort(key=lambda u: (0 if model_low in u.lower() else 1, 0 if any(x in u.lower() for x in ("product", "pdp", "appliance")) else 1))
    return normalized[0]


def manifest_title(hint, brand):
    text = clean(hint)
    if not text:
        return ""
    if brand:
        match = re.search(re.escape(brand), text, re.I)
        if match:
            candidate = text[match.start():].strip(" -–—|")
            if len(candidate) >= 8:
                return candidate
    # If the manifest supplied a category followed by a fuller description, prefer the fuller half.
    parts = [p.strip() for p in re.split(r"\s{2,}|\s+[-–—]\s+", text) if p.strip()]
    if len(parts) >= 2:
        long_part = max(parts, key=len)
        if len(long_part) >= 12:
            return long_part
    return text[:220]


def candidate_titles(page, product):
    values = []
    if product and product.get("name"):
        values.append(clean(str(product.get("name"))))
    for key in ("og:title", "twitter:title"):
        value = meta(page, key)
        if value:
            values.append(clean(value))
    for match in re.findall(r"<h1[^>]*>([\s\S]*?)</h1>", page, re.I):
        values.append(clean(match))
    match = re.search(r"<title[^>]*>([\s\S]*?)</title>", page, re.I)
    if match:
        values.append(clean(match.group(1)))
    match = re.search(r"(?mi)^Title:\s*(.+)$", page)
    if match:
        values.append(clean(match.group(1)))
    values.extend(clean(x) for x in re.findall(r"(?m)^#\s+(.+)$", page)[:3])
    return [v for v in dict.fromkeys(values) if v]


def choose_title(page, product, model, brand, hint):
    candidates = candidate_titles(page, product)
    model_low = model.lower()
    best = ""
    best_score = -999
    for title in candidates:
        score = 0
        low = title.lower()
        if model_low in low:
            score += 12
        if APPLIANCE_WORDS.search(title):
            score += 7
        if re.search(r"\d+(?:\.\d+)?\s*cu\.?\s*ft", title, re.I):
            score += 4
        if brand and brand.lower() in low:
            score += 2
        if BAD_TITLE.search(title):
            score -= 20
        if len(title) > 180:
            score -= 3
        if score > best_score:
            best, best_score = title, score
    if best and best_score >= 3 and not BAD_TITLE.search(best):
        return best[:220]
    return manifest_title(hint, brand)[:220]


def overview(page):
    match = re.search(r"(?is)(?:^|\n)#{1,3}\s*Overview\s*\n(.+?)(?=\n#{1,3}\s|\Z)", page)
    if match:
        return clean(match.group(1))[:1400]
    text = clean(page)
    match = re.search(r"\bOverview\b\s+(.{60,1800}?)(?:\bFeatures\b|\bSpecifications\b|\bReviews\b|$)", text, re.I)
    return clean(match.group(1))[:1400] if match else ""


def extract_specs(page):
    text = clean(page)
    out = {}
    patterns = {
        "Height": r"\b(?:Height|H)\s*:?-?\s*([0-9]+(?:\.[0-9]+)?(?:[-/][0-9]+)?\s*(?:in(?:ches)?|\"))",
        "Width": r"\b(?:Width|W)\s*:?-?\s*([0-9]+(?:\.[0-9]+)?(?:[-/][0-9]+)?\s*(?:in(?:ches)?|\"))",
        "Depth": r"\b(?:Depth|D)\s*:?-?\s*([0-9]+(?:\.[0-9]+)?(?:[-/][0-9]+)?\s*(?:in(?:ches)?|\"))",
        "Capacity": r"\b(?:Capacity\s*:?-?\s*)?([0-9]+(?:\.[0-9]+)?\s*(?:cu\.?\s*ft\.?|cubic feet))",
    }
    for key, pattern in patterns.items():
        match = re.search(pattern, text, re.I)
        if match:
            out[key] = match.group(1).strip()
    if re.search(r"\bENERGY\s*STAR\b", text, re.I):
        out["ENERGY STAR"] = "Yes"
    return out


def evaluate(url, page, domains, via, model, hint):
    product = jsonld_product(page) if "<script" in page.lower() else None
    host = urllib.parse.urlparse(url).netloc.lower().replace("www.", "")
    brand = ""
    if product:
        brand = product.get("brand", "")
        if isinstance(brand, dict):
            brand = brand.get("name", "")
    if not brand:
        for domain, known_brand in DOMAIN_BRAND.items():
            if domain in host:
                brand = known_brand
                break
    title = choose_title(page, product, model, clean(str(brand)), hint)
    description = ""
    if product:
        description = clean(str(product.get("description") or ""))
    if not description:
        description = clean(meta(page, "og:description") or meta(page, "description") or overview(page))
    if BAD_TITLE.search(description or ""):
        description = ""
    image = extract_image(page, product, model, url)
    return {
        "title": title,
        "description": description[:1400],
        "brand": clean(str(brand))[:80],
        "specs": extract_specs(page),
        "image": image,
        "source_url": url,
        "source_host": host,
        "text": clean(page).lower(),
        "product": product or {},
        "via": via,
    }


def scored(item, model, domains):
    m = model.lower()
    product = item["product"]
    exact = (
        m in item["text"]
        or m in item["source_url"].lower()
        or m in item["title"].lower()
        or any(m in str(product.get(k, "")).lower() for k in ("model", "sku", "mpn"))
    )
    score = (
        (15 if exact else 0)
        + (5 if product else 0)
        + (3 if item["description"] else 0)
        + min(len(item["specs"]), 8) * 0.6
        + (7 if any(d in item["source_host"] for d in domains) else 0)
        + (2 if item.get("image") else 0)
    )
    return exact, score


def direct_lookup(model, hint):
    urls, domains = manufacturer_urls(model, hint)
    best = None
    diagnostics = []
    for url in urls[:4]:
        try:
            page, _, via = fetch_resilient(url)
            item = evaluate(url, page, domains, via, model, hint)
            exact, score = scored(item, model, domains)
            item.update(exact=exact, score=score)
            diagnostics.append(f"manufacturer:{urllib.parse.urlparse(url).netloc}:{via}:{'match' if exact else 'miss'}")
            if best is None or score > best["score"]:
                best = item
            if exact:
                break
        except urllib.error.HTTPError as error:
            diagnostics.append(f"manufacturer:HTTP{error.code}")
        except Exception as error:
            diagnostics.append(f"manufacturer:{type(error).__name__}")
    return best, domains, diagnostics


def resolve(model, hint):
    best, domains, diagnostics = direct_lookup(model, hint)
    if not best or not best.get("exact"):
        # Keep fallback intentionally conservative: search manufacturer domain first via Jina search when configured.
        query = f'"{model}" appliance {hint}'.strip()
        key = os.getenv("JINA_API_KEY", "").strip()
        if key:
            try:
                page, _ = fetch(
                    "https://s.jina.ai/?" + urllib.parse.urlencode({"q": query}),
                    8,
                    1_000_000,
                    {"Authorization": f"Bearer {key}"},
                )
                urls = re.findall(r"https?://[^\s\)\]\>\"']+", page)
                urls = list(dict.fromkeys(urls))[:6]
                diagnostics.append(f"jina:{len(urls)}")
                for url in urls:
                    try:
                        candidate_page, _, via = fetch_resilient(url)
                        item = evaluate(url, candidate_page, domains, via, model, hint)
                        exact, score = scored(item, model, domains)
                        item.update(exact=exact, score=score)
                        if best is None or score > best.get("score", -999):
                            best = item
                        if exact:
                            break
                    except Exception:
                        pass
            except Exception as error:
                diagnostics.append(f"jina:{type(error).__name__}")
        else:
            diagnostics.append("jina:no-key")
    if not best or not best.get("exact"):
        return {
            "status": "not_found",
            "model": model,
            "confidence": "low",
            "specs": {},
            "diagnostic": "; ".join(diagnostics)[:900],
        }
    return {
        "status": "found" if best["title"] or best["description"] else "review",
        "model": model,
        "confidence": "high" if best["score"] >= 20 else "medium",
        "title": best["title"],
        "description": best["description"],
        "brand": best["brand"],
        "specs": best["specs"],
        "image": best.get("image", ""),
        "source_url": best["source_url"],
        "source_host": best["source_host"],
        "lookup_via": best["via"],
        "diagnostic": "; ".join(diagnostics)[:900],
    }


class handler(BaseHTTPRequestHandler):
    def send_json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if not session_valid(self.headers):
            return self.send_json(401, {"status": "error", "authenticated": False, "error": "Sign in to Premier Intake first.", "specs": {}})
        try:
            data = json.loads(self.rfile.read(int(self.headers.get("content-length", "0"))) or b"{}")
            model = re.sub(r"\s+", "", str(data.get("model") or "").upper())[:80]
            hint = str(data.get("hint") or "")[:500]
            if not model:
                return self.send_json(400, {"error": "model is required"})
            self.send_json(200, resolve(model, hint))
        except Exception as error:
            self.send_json(500, {"status": "error", "error": f"{type(error).__name__}: {error}", "specs": {}})
