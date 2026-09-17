from http.server import BaseHTTPRequestHandler
import json, re, urllib.parse, urllib.request, urllib.error, html
from html.parser import HTMLParser

UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/153 Safari/537.36"
RETAIL_HINTS = (
    "homedepot.", "lowes.", "bestbuy.", "walmart.", "amazon.", "ebay.",
    "ajmadison.", "appliancesconnection.", "wayfair."
)
BAD_HOSTS = (
    "facebook.", "instagram.", "pinterest.", "youtube.", "tiktok.",
)
BRANDS = {
    "whirlpool": ("whirlpool.com",),
    "maytag": ("maytag.com",),
    "kitchenaid": ("kitchenaid.com",),
    "amana": ("amana.com",),
    "jennair": ("jennair.com",),
    "ge": ("geappliances.com",),
    "ge profile": ("geappliances.com",),
    "cafe": ("cafeappliances.com",),
    "frigidaire": ("frigidaire.com",),
    "electrolux": ("electrolux.com",),
    "lg": ("lg.com",),
    "samsung": ("samsung.com",),
    "bosch": ("bosch-home.com",),
    "miele": ("mieleusa.com",),
}

def fetch(url, timeout=8, max_bytes=1_500_000):
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": UA,
            "Accept-Language": "en-US,en;q=0.8",
            "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = resp.read(max_bytes)
        return data.decode("utf-8", "ignore"), resp.headers.get("content-type", "")

def strip_tags(value):
    value = re.sub(r"<script[\s\S]*?</script>|<style[\s\S]*?</style>", " ", value or "", flags=re.I)
    value = re.sub(r"<[^>]+>", " ", value)
    return re.sub(r"\s+", " ", html.unescape(value)).strip()

class LinkParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links = []
    def handle_starttag(self, tag, attrs):
        if tag.lower() != "a":
            return
        href = dict(attrs).get("href")
        if href:
            self.links.append(html.unescape(href))

def unwrap_search_url(href):
    if href.startswith("//"):
        href = "https:" + href
    if href.startswith("/url?"):
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(href).query)
        href = qs.get("q", qs.get("url", [href]))[0]
    parsed = urllib.parse.urlparse(href)
    if "duckduckgo.com" in parsed.netloc and parsed.path.startswith("/l/"):
        qs = urllib.parse.parse_qs(parsed.query)
        href = qs.get("uddg", [href])[0]
    return urllib.parse.unquote(href)

def good_candidate(url, model):
    try:
        p = urllib.parse.urlparse(url)
    except Exception:
        return False
    if p.scheme not in ("http", "https") or not p.netloc:
        return False
    host = p.netloc.lower().replace("www.", "")
    if any(x in host for x in BAD_HOSTS):
        return False
    if any(x in host for x in ("bing.com", "google.com", "duckduckgo.com", "search.brave.com")):
        return False
    return True

def infer_brand_domains(hint):
    h = (hint or "").lower()
    found = []
    for brand in sorted(BRANDS, key=len, reverse=True):
        if re.search(r"\b" + re.escape(brand) + r"\b", h):
            for d in BRANDS[brand]:
                if d not in found:
                    found.append(d)
    return found

def parse_links(page, model):
    parser = LinkParser()
    try:
        parser.feed(page)
    except Exception:
        pass
    out = []
    for href in parser.links:
        href = unwrap_search_url(href)
        if good_candidate(href, model) and href not in out:
            out.append(href)
    return out

def search_provider(url, model):
    page, _ = fetch(url, timeout=7, max_bytes=900_000)
    return parse_links(page, model)

def search_web(model, hint):
    brand_domains = infer_brand_domains(hint)
    queries = []
    if brand_domains:
        for domain in brand_domains[:2]:
            queries.append(f'"{model}" site:{domain}')
    queries.append(f'"{model}" appliance {hint}'.strip())

    providers = [
        ("bing", lambda q: "https://www.bing.com/search?" + urllib.parse.urlencode({"q": q, "count": "10"})),
        ("ddg-lite", lambda q: "https://lite.duckduckgo.com/lite/?" + urllib.parse.urlencode({"q": q})),
        ("ddg-html", lambda q: "https://html.duckduckgo.com/html/?" + urllib.parse.urlencode({"q": q})),
        ("brave", lambda q: "https://search.brave.com/search?" + urllib.parse.urlencode({"q": q, "source": "web"})),
    ]

    all_links = []
    diagnostics = []
    for query in queries:
        for name, make_url in providers:
            try:
                links = search_provider(make_url(query), model)
                diagnostics.append(f"{name}:{len(links)}")
                for link in links:
                    if link not in all_links:
                        all_links.append(link)
                if brand_domains and len(all_links) >= 5:
                    break
            except urllib.error.HTTPError as e:
                diagnostics.append(f"{name}:HTTP{e.code}")
            except Exception as e:
                diagnostics.append(f"{name}:{type(e).__name__}")
        if len(all_links) >= 8:
            break

    def rank(url):
        host = urllib.parse.urlparse(url).netloc.lower()
        return (
            0 if any(d in host for d in brand_domains) else 1,
            0 if model.lower() in url.lower() else 1,
            1 if any(x in host for x in RETAIL_HINTS) else 0,
        )
    all_links.sort(key=rank)
    return all_links[:12], ", ".join(diagnostics)

def flatten_jsonld(obj):
    if isinstance(obj, dict):
        yield obj
        for v in obj.values():
            yield from flatten_jsonld(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from flatten_jsonld(v)

def product_jsonld(page):
    scripts = re.findall(
        r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>([\s\S]*?)</script>',
        page, flags=re.I
    )
    for raw in scripts:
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

def brand_value(v):
    if isinstance(v, str):
        return v
    if isinstance(v, dict):
        return v.get("name") or ""
    return ""

def image_value(v):
    if isinstance(v, str):
        return v
    if isinstance(v, list) and v:
        return image_value(v[0])
    if isinstance(v, dict):
        return v.get("url") or ""
    return ""

def meta(page, key):
    patterns = [
        rf'<meta[^>]+property=["\']{re.escape(key)}["\'][^>]+content=["\']([^"\']+)["\']',
        rf'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']{re.escape(key)}["\']',
        rf'<meta[^>]+name=["\']{re.escape(key)}["\'][^>]+content=["\']([^"\']+)["\']',
        rf'<meta[^>]+content=["\']([^"\']+)["\'][^>]+name=["\']{re.escape(key)}["\']',
    ]
    for pattern in patterns:
        m = re.search(pattern, page, flags=re.I)
        if m:
            return html.unescape(m.group(1)).strip()
    return ""

def common_specs_from_text(text):
    specs = {}
    patterns = {
        "Height": r"\bHeight\s*:?\s*([0-9]+(?:\.[0-9]+)?(?:[-/][0-9]+)?\s*(?:in(?:ches)?|\"))",
        "Width": r"\bWidth\s*:?\s*([0-9]+(?:\.[0-9]+)?(?:[-/][0-9]+)?\s*(?:in(?:ches)?|\"))",
        "Depth": r"\bDepth\s*:?\s*([0-9]+(?:\.[0-9]+)?(?:[-/][0-9]+)?\s*(?:in(?:ches)?|\"))",
        "Capacity": r"\bCapacity\s*:?\s*([0-9]+(?:\.[0-9]+)?\s*(?:cu\.?\s*ft\.?|cubic feet))",
        "Voltage": r"\b(?:Volts?|Voltage)\s*:?\s*([0-9]{2,3}\s*V?)",
        "Amps": r"\bAmps?\s*:?\s*([0-9]+(?:\.[0-9]+)?)",
    }
    for key, pattern in patterns.items():
        m = re.search(pattern, text, flags=re.I)
        if m:
            specs[key] = m.group(1).strip()
    if re.search(r"\bENERGY\s*STAR\b", text, flags=re.I):
        specs.setdefault("ENERGY STAR", "Yes")
    return specs

def extract_specs(page, product):
    specs = {}
    props = (product or {}).get("additionalProperty")
    if isinstance(props, dict):
        props = [props]
    if isinstance(props, list):
        for p in props:
            if isinstance(p, dict):
                name = str(p.get("name") or p.get("propertyID") or "").strip()
                value = p.get("value")
                if name and value not in (None, "") and len(specs) < 16:
                    specs[name] = strip_tags(str(value))[:180]
    for m in re.finditer(
        r"<tr[^>]*>\s*<(?:th|td)[^>]*>([\s\S]{1,180}?)</(?:th|td)>\s*<td[^>]*>([\s\S]{1,260}?)</td>",
        page, flags=re.I
    ):
        k, v = strip_tags(m.group(1)), strip_tags(m.group(2))
        if 2 <= len(k) <= 70 and 1 <= len(v) <= 180 and k.lower() not in ("price", "quantity", "sku"):
            specs.setdefault(k, v)
            if len(specs) >= 16:
                break
    text = strip_tags(page)
    for k, v in common_specs_from_text(text).items():
        specs.setdefault(k, v)
    return specs

def evaluate(url, model, preferred_domains):
    page, _ = fetch(url)
    text = strip_tags(page)
    low = text.lower()
    mlow = model.lower()
    product = product_jsonld(page)

    title = (product or {}).get("name") or meta(page, "og:title")
    if not title:
        m = re.search(r"<title[^>]*>([\s\S]*?)</title>", page, flags=re.I)
        title = strip_tags(m.group(1)) if m else ""

    desc = (
        (product or {}).get("description")
        or meta(page, "og:description")
        or meta(page, "description")
    )
    brand = brand_value((product or {}).get("brand"))
    specs = extract_specs(page, product)
    host = urllib.parse.urlparse(url).netloc.lower().replace("www.", "")

    exact = (
        mlow in low
        or mlow in url.lower()
        or mlow in str(title).lower()
        or mlow in str((product or {}).get("model", "")).lower()
        or mlow in str((product or {}).get("sku", "")).lower()
        or mlow in str((product or {}).get("mpn", "")).lower()
    )

    score = 0
    if exact:
        score += 12
    if product:
        score += 5
    if desc:
        score += 2
    score += min(len(specs), 10) * 0.45
    if any(d in host for d in preferred_domains):
        score += 6
    if any(x in host for x in RETAIL_HINTS):
        score -= 1.5

    return {
        "score": score,
        "exact": exact,
        "title": strip_tags(str(title))[:220],
        "description": strip_tags(str(desc))[:1400],
        "brand": strip_tags(str(brand))[:80],
        "specs": specs,
        "source_url": url,
        "source_host": host,
        "image": image_value((product or {}).get("image")),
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
        try:
            length = int(self.headers.get("content-length", "0"))
            data = json.loads(self.rfile.read(length) or b"{}")
            model = re.sub(r"\s+", "", str(data.get("model") or "").upper())[:80]
            hint = str(data.get("hint") or "")[:400]
            if not model:
                return self._json(400, {"error": "model is required"})

            preferred = infer_brand_domains(hint)
            candidates, diagnostic = search_web(model, hint)
            best = None
            checked = 0
            for url in candidates[:8]:
                try:
                    item = evaluate(url, model, preferred)
                    checked += 1
                    if best is None or item["score"] > best["score"]:
                        best = item
                    if item["exact"] and item["score"] >= 19:
                        break
                except Exception:
                    continue

            if not best:
                return self._json(200, {
                    "status": "not_found",
                    "model": model,
                    "confidence": "low",
                    "specs": {},
                    "diagnostic": f"{diagnostic}; candidates={len(candidates)}; checked={checked}",
                })

            status = "found" if best["exact"] and (best["title"] or best["description"]) else "review"
            confidence = (
                "high" if best["exact"] and best["score"] >= 18
                else "medium" if best["exact"]
                else "low"
            )
            out = {
                "status": status,
                "model": model,
                "confidence": confidence,
                "diagnostic": f"{diagnostic}; candidates={len(candidates)}; checked={checked}",
                **{k: v for k, v in best.items() if k not in ("score", "exact")}
            }
            return self._json(200, out)
        except Exception as e:
            return self._json(500, {
                "status": "error",
                "error": f"{type(e).__name__}: {e}",
                "specs": {}
            })
