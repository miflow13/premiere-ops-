from http.server import BaseHTTPRequestHandler
from html.parser import HTMLParser
import html
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from auth_guard import session_valid
from premier_log import REQUEST_ID_HEADER, log_exception, new_request_id

UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/154 Safari/537.36"
TRUSTED = (
    "homedepot.com", "lowes.com", "bestbuy.com", "ajmadison.com",
    "appliancesconnection.com", "abt.com", "pcrichard.com", "build.com",
    "plessers.com", "warnersstellian.com", "designerappliances.com",
    "airportappliance.com", "us-appliance.com", "grandappliance.com",
    "appliancefactory.com", "brandsmartusa.com", "abcwarehouse.com",
    "ferguson.com",
)
BLOCKED = (
    "google.com", "bing.com", "duckduckgo.com", "facebook.com",
    "instagram.com", "pinterest.com", "youtube.com", "tiktok.com",
    "ebay.com", "amazon.com", "walmart.com",
)


def fetch(url, timeout=7, max_bytes=1500000, headers=None):
    h = {
        "User-Agent": UA,
        "Accept-Language": "en-US,en;q=0.8",
        "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
    }
    if headers:
        h.update(headers)
    req = urllib.request.Request(url, headers=h)
    with urllib.request.urlopen(req, timeout=timeout) as response:
        return response.read(max_bytes).decode("utf-8", "ignore")


def clean(value):
    value = re.sub(r"<script[\s\S]*?</script>|<style[\s\S]*?</style>", " ", value or "", flags=re.I)
    value = re.sub(r"<[^>]+>", " ", value)
    return re.sub(r"\s+", " ", html.unescape(value)).strip()


def compact(value):
    return re.sub(r"[^A-Z0-9]", "", str(value or "").upper())


def money(value):
    if value in (None, ""):
        return None
    match = re.search(r"(?:USD\s*)?\$?\s*([0-9]{2,5}(?:,[0-9]{3})*(?:\.\d{1,2})?)", str(value), re.I)
    if not match:
        return None
    try:
        n = float(match.group(1).replace(",", ""))
    except ValueError:
        return None
    return round(n, 2) if 50 <= n <= 25000 else None


def flatten(obj):
    if isinstance(obj, dict):
        yield obj
        for value in obj.values():
            yield from flatten(value)
    elif isinstance(obj, list):
        for value in obj:
            yield from flatten(value)


def jsonld_prices(page):
    current = []
    regular = []
    for raw in re.findall(r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>([\s\S]*?)</script>', page, re.I):
        try:
            data = json.loads(html.unescape(raw).strip())
        except Exception:
            continue
        for obj in flatten(data):
            if not isinstance(obj, dict):
                continue
            typ = obj.get("@type")
            types = typ if isinstance(typ, list) else [typ]
            if not any(str(x).lower() == "product" for x in types if x):
                continue
            offers = obj.get("offers")
            offers = offers if isinstance(offers, list) else [offers]
            for offer in offers:
                if not isinstance(offer, dict):
                    continue
                for key in ("price", "lowPrice"):
                    p = money(offer.get(key))
                    if p is not None:
                        current.append(p)
                for key in ("highPrice", "price"):
                    p = money(offer.get(key))
                    if p is not None:
                        regular.append(p)
    return (min(current) if current else None, max(regular) if regular else None)


def visible_prices(page):
    text = clean(page)
    current = None
    regular = None
    current_patterns = (
        r"(?i)(?:sale price|our price|now|today(?:'s)? price|special price)\s*(?:is|:|-)?\s*\$\s*([0-9][0-9,]*(?:\.\d{1,2})?)",
        r"(?i)(?:price)\s*(?:is|:|-)?\s*\$\s*([0-9][0-9,]*(?:\.\d{1,2})?)",
    )
    regular_patterns = (
        r"(?i)(?:regular price|list price|msrp|was)\s*(?:is|:|-)?\s*\$\s*([0-9][0-9,]*(?:\.\d{1,2})?)",
    )
    for pattern in current_patterns:
        match = re.search(pattern, text)
        if match:
            current = money(match.group(1))
            if current is not None:
                break
    for pattern in regular_patterns:
        match = re.search(pattern, text)
        if match:
            regular = money(match.group(1))
            if regular is not None:
                break
    return current, regular


def exact_model(page, url, model):
    target = compact(model)
    if not target:
        return False
    return target in compact(url) or target in compact(clean(page))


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


def search_links(model, hint):
    query = f'"{model}" {hint} appliance price'.strip()
    urls = []
    engines = [
        "https://www.bing.com/search?" + urllib.parse.urlencode({"q": query, "count": "12"}),
        "https://lite.duckduckgo.com/lite/?" + urllib.parse.urlencode({"q": query}),
    ]
    for endpoint in engines:
        try:
            page = fetch(endpoint, timeout=5, max_bytes=1000000)
            parser = LinkParser()
            parser.feed(page)
            for href in parser.links:
                if href.startswith("//"):
                    href = "https:" + href
                parsed = urllib.parse.urlparse(href)
                if "duckduckgo.com" in parsed.netloc and parsed.path.startswith("/l/"):
                    href = urllib.parse.parse_qs(parsed.query).get("uddg", [href])[0]
                host = urllib.parse.urlparse(href).netloc.lower().replace("www.", "")
                if not href.startswith("http") or any(bad in host for bad in BLOCKED):
                    continue
                if href not in urls:
                    urls.append(href)
            if urls:
                break
        except Exception:
            continue
    def rank(url):
        host = urllib.parse.urlparse(url).netloc.lower().replace("www.", "")
        trusted = next((i for i, domain in enumerate(TRUSTED) if domain in host), 99)
        exact = 0 if compact(model) in compact(url) else 1
        return trusted, exact
    return sorted(urls, key=rank)[:10]


def candidate_result(url, model):
    try:
        page = fetch(url)
    except Exception:
        return None
    if not exact_model(page, url, model):
        return None
    current, regular = jsonld_prices(page)
    vis_current, vis_regular = visible_prices(page)
    current = current or vis_current
    regular = vis_regular or regular
    if current is None:
        return None
    if regular is not None and regular < current:
        regular = None
    host = urllib.parse.urlparse(url).netloc.lower().replace("www.", "")
    score = (30 if any(domain in host for domain in TRUSTED) else 10) + (8 if compact(model) in compact(url) else 0)
    return {
        "status": "found",
        "current_price": current,
        "sale_price": current,
        "regular_price": regular,
        "source_url": url,
        "source_host": host,
        "confidence": "high" if score >= 38 else "medium",
        "_score": score,
    }


def resolve(model, hint, source_url):
    urls = []
    if source_url:
        urls.append(source_url)
    for url in search_links(model, hint):
        if url not in urls:
            urls.append(url)
    found = []
    for url in urls[:8]:
        result = candidate_result(url, model)
        if result:
            found.append(result)
            if result["_score"] >= 38:
                break
    if not found:
        return {
            "status": "not_found",
            "current_price": None,
            "sale_price": None,
            "regular_price": None,
            "source_url": "",
            "source_host": "",
            "confidence": "low",
        }
    found.sort(key=lambda row: row["_score"], reverse=True)
    best = found[0]
    best.pop("_score", None)
    return best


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
        try:
            length = int(self.headers.get("content-length", "0"))
            data = json.loads(self.rfile.read(length) or b"{}")
            model = re.sub(r"\s+", "", str(data.get("model") or "").upper())[:80]
            if not model:
                return self._json(400, {"error": "model is required"})
            hint = " ".join(
                str(data.get(key) or "").strip()
                for key in ("brand", "item", "description")
            )[:500]
            source_url = str(data.get("source_url") or "").strip()
            return self._json(200, resolve(model, hint, source_url))
        except Exception as exc:
            log_exception("market_price", exc, self._request_id())
            return self._json(500, {"error": f"Price lookup failed: {exc}"})
