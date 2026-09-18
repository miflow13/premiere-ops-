from http.server import BaseHTTPRequestHandler
from concurrent.futures import ThreadPoolExecutor, as_completed
import base64
import html
import importlib.util
import json
import os
import re
import urllib.parse

_here = os.path.dirname(__file__)
_spec = importlib.util.spec_from_file_location(
    "premier_enrich4", os.path.join(_here, "enrich4.py")
)
_base = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_base)

RETAILERS = (
    "homedepot.com",
    "lowes.com",
    "bestbuy.com",
    "ajmadison.com",
    "appliancesconnection.com",
)

MANUFACTURER_DOMAINS = tuple(getattr(_base, "DOMAIN_BRAND", {}).keys())
TRUSTED_PRODUCT_DOMAINS = tuple(dict.fromkeys(RETAILERS + MANUFACTURER_DOMAINS))


def _host_matches(host, domains):
    host = str(host or "").lower().split(":", 1)[0].rstrip(".")
    return any(host == domain or host.endswith("." + domain) for domain in domains)


def _decode_search_target(value):
    value = urllib.parse.unquote(str(value or "").strip())
    if value.startswith(("http://", "https://")):
        return value

    candidates = [value]
    if re.match(r"^a\d", value):
        candidates.append(value[2:])

    for token in candidates:
        if not token:
            continue
        try:
            padded = token + "=" * (-len(token) % 4)
            decoded = base64.urlsafe_b64decode(padded.encode()).decode(
                "utf-8", "ignore"
            )
            decoded = urllib.parse.unquote(decoded).strip()
            if decoded.startswith(("http://", "https://")):
                return decoded
        except Exception:
            pass
    return ""


def _unwrap_search_url(url):
    current = urllib.parse.unquote(str(url or "").strip())

    # Bing commonly wraps external results in /ck/a links whose "u"
    # parameter is URL-safe base64 (often prefixed with "a1").
    # DuckDuckGo uses an explicit uddg target. Unwrap both before
    # filtering by trusted product domains.
    for _ in range(3):
        parsed = urllib.parse.urlparse(current)
        host = parsed.netloc.lower()
        query = urllib.parse.parse_qs(parsed.query)
        target = ""

        if "duckduckgo.com" in host:
            target = str((query.get("uddg") or [""])[0])
            if target:
                target = urllib.parse.unquote(target)
        elif "bing.com" in host:
            for key in ("u", "url", "q", "target", "r"):
                for value in query.get(key, []):
                    target = _decode_search_target(value)
                    if target:
                        break
                if target:
                    break

        if not target or target == current:
            break
        current = target

    return current

SPEC_KEY = re.compile(
    r"height|width|depth|dimension|capacity|appliance type|product type|"
    r"freezer type|refrigerator type|door style|door swing|door texture|"
    r"color|finish|handle|cabinet|counter[- ]?depth|ice|water|dispenser|"
    r"defrost|temperature|shelf|shelves|drawer|lighting|light|filter|"
    r"fingerprint|energy star|ada|smart|wifi|wi-fi|voltage|volt|amp|"
    r"weight|installation|clearance|cutout|opening|compressor|control|"
    r"reversible|garage|warranty|noise|decibel|annual energy|kwh|"
    r"freezer capacity|refrigerator capacity|total capacity",
    re.I,
)
NAV_NOISE = re.compile(
    r"^(title(?::.*)?|url source|published time|visit |order status|"
    r"find a store|contact us|help$|live chat|content & manuals|"
    r"hello,? my account|hi,? my account|my account|my orders|"
    r"my subscriptions|wishlist|registered appliances|my appliances|"
    r"profile information|address book|saved payment|manage my preferences|"
    r"sign out|sign in|trigger|total$|proceed to checkout|"
    r"skip to main content|enable accessibility|current location|your location|"
    r"image\s*\d+|free delivery|shop now|explore |shop all |"
    r"major appliances|countertop appliances|privacy|terms|cookie|"
    r"cart|navigation|header|footer)",
    re.I,
)
BAD_PAGE = re.compile(
    r"owners?-center|owner support|customer care|service & support|"
    r"support center|product help|manuals?|literature",
    re.I,
)
BAD_FEATURE = re.compile(
    r"find a store|contact us|live chat|my account|shop all|explore |"
    r"owners? center|customer care|service & support|proceed to checkout",
    re.I,
)
BAD_SPEC_KEY = re.compile(
    r"^(?:min-width|max-width|min-height|max-height|line-height|font-size|"
    r"font-weight|margin(?:-[a-z]+)?|padding(?:-[a-z]+)?|display|position|"
    r"overflow(?:-[xy])?|z-index|flex(?:-[a-z]+)?|grid(?:-[a-z]+)?|"
    r"background(?:-[a-z]+)?|border(?:-[a-z]+)?|box-shadow|transform|"
    r"transition|opacity)$",
    re.I,
)
CODE_NOISE = re.compile(
    r"<\s*/?\s*(?:div|span|a|meta|script|style|link|img|input|button|section|"
    r"article|table|tr|td|th)\b|(?:class|style|itemprop|itemscope|content|"
    r"href|src)\s*=|schema\.org|bazaarvoice|@media|\b(?:const|let|var)\s+"
    r"[A-Za-z_$]|\bdocument\.|\bwindow\.|=>|\{\s*[A-Za-z_-]+\s*:|"
    r"\}\s*;?",
    re.I,
)


def _looks_like_code(value):
    raw = html.unescape(str(value or "")).strip()
    if not raw:
        return False
    if CODE_NOISE.search(raw):
        return True
    # CSS/JS declarations tend to carry braces/semicolons or assignment-like
    # fragments; normal appliance copy rarely does.
    if ("{" in raw or "}" in raw) and not re.search(r"\b(?:cu\.?\s*ft|inch|inches)\b", raw, re.I):
        return True
    if raw.count(";") >= 2:
        return True
    return False
DIMENSION_PATTERNS = {
    "Height": (
        r"^product height", r"^overall height", r"^height$",
        r"height to top of door hinge", r"height to top of door",
        r"height to top of case", r"assembled height",
    ),
    "Width": (
        r"^product width", r"^actual width", r"^overall width", r"^width$",
        r"assembled width", r"refrigerator width",
    ),
    "Depth": (
        r"^product depth", r"^overall depth", r"^depth$",
        r"depth \(including handles", r"depth including handles",
        r"assembled depth",
    ),
}


def _clean(value):
    text = html.unescape(str(value or ""))
    text = re.sub(r"!\[[^\]]*\]\([^\)]+\)", " ", text)
    text = re.sub(r"\[([^\]]+)\]\([^\)]+\)", r"\1", text)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"[*_>#]", " ", text)
    return re.sub(r"\s+", " ", text).strip(" |-:\t")


def _is_noise(key, value):
    raw_key, raw_value = str(key or ""), str(value or "")
    if _looks_like_code(raw_key) or _looks_like_code(raw_value):
        return True

    key = _clean(raw_key)
    value = _clean(raw_value)
    both = f"{key} {value}"
    if not key or not value:
        return True
    if NAV_NOISE.search(key) or BAD_SPEC_KEY.search(key):
        return True
    if re.search(r"https?://|www\.|javascript:?|data:image", both, re.I):
        return True
    if key.startswith("[") or key.startswith("!["):
        return True
    if value.lower() in {"nbsp", "&nbsp;", "null", "undefined", "none"}:
        return True
    return False


def _keep_spec(key, value):
    key = _clean(key)
    value = _clean(value)
    if _is_noise(key, value):
        return False
    if len(key) > 100 or len(value) > 260:
        return False
    return bool(SPEC_KEY.search(key))


def _dimension_value(specs, kind):
    for pattern in DIMENSION_PATTERNS[kind]:
        for key, value in (specs or {}).items():
            if re.search(pattern, str(key), re.I):
                value = _clean(value)
                if value:
                    return value
    return ""


def _normalize_specs(specs):
    out = {}
    for key, value in (specs or {}).items():
        key = _clean(key)
        value = _clean(value)
        if _keep_spec(key, value):
            out.setdefault(key, value)

    for kind in ("Height", "Width", "Depth"):
        value = _dimension_value(out, kind)
        if value:
            out[kind] = value
    return out


def _parse_dimension_summary(page):
    out = {}
    text = str(page or "")
    patterns = (
        r"Dimensions\s*:\s*H\s*([0-9.]+\s*(?:in|\"))\s*,?\s*W\s*([0-9.]+\s*(?:in|\"))\s*,?\s*D\s*([0-9.]+\s*(?:in|\"))",
        r"Height\s*([0-9.]+\s*(?:in|\"))\s*[,|]\s*Width\s*([0-9.]+\s*(?:in|\"))\s*[,|]\s*Depth\s*([0-9.]+\s*(?:in|\"))",
    )
    for pattern in patterns:
        match = re.search(pattern, text, re.I)
        if match:
            out["Height"], out["Width"], out["Depth"] = (
                _clean(match.group(1)),
                _clean(match.group(2)),
                _clean(match.group(3)),
            )
            break
    return out


def _markdown_specs(page):
    out = {}
    lines = str(page or "").splitlines()

    for raw in lines:
        line = raw.strip()
        if not line:
            continue

        if "|" in line:
            cells = [_clean(x) for x in line.strip("|").split("|")]
            cells = [x for x in cells if x and not re.fullmatch(r"-+", x)]
            if len(cells) >= 2:
                key, value = cells[0], cells[1]
                if _keep_spec(key, value):
                    out.setdefault(key, value)

        match = re.match(
            r"^\s*(?:[-*•]\s*)?(?:\*\*)?([^:]{2,90}?)(?:\*\*)?\s*:\s*(.{1,240})$",
            line,
        )
        if match:
            key, value = _clean(match.group(1)), _clean(match.group(2))
            if _keep_spec(key, value):
                out.setdefault(key, value)

    for index, raw in enumerate(lines):
        heading = re.match(r"^\s*#{3,6}\s+(.+?)\s*$", raw)
        if not heading:
            continue
        key = _clean(heading.group(1))
        if not SPEC_KEY.search(key) or NAV_NOISE.search(key):
            continue
        for next_raw in lines[index + 1:index + 5]:
            value = _clean(next_raw.strip("| "))
            if not value:
                continue
            if next_raw.lstrip().startswith("#"):
                break
            if _keep_spec(key, value):
                out.setdefault(key, value)
            break

    out.update({k: v for k, v in _parse_dimension_summary(page).items() if v})
    return _normalize_specs(out)


def _clean_feature(value):
    raw = str(value or "")
    if _looks_like_code(raw):
        return ""
    text = _clean(raw)
    if not (8 <= len(text) <= 220):
        return ""
    if BAD_FEATURE.search(text):
        return ""
    if re.search(
        r"https?://|www\.|javascript|schema\.org|bazaarvoice|"
        r"\b(?:const|let|var)\s+[A-Za-z_$]|\bprice\s*:\s*price\b|"
        r"^(?:min|max)-(?:width|height)\b|^@media\b",
        text,
        re.I,
    ):
        return ""
    return text


def _features_from_page(page, current=None):
    out = []
    for value in current or []:
        value = _clean_feature(value)
        if value and value not in out:
            out.append(value)

    text = str(page or "")
    for heading in ("Overview", "Highlights", "Key Features", "Features", "Product Features"):
        match = re.search(
            rf"(?is)(?:^|\n)#+\s*{re.escape(heading)}\s*\n(.+?)(?=\n#+\s|\Z)",
            text,
        )
        if not match:
            continue
        for raw in match.group(1).splitlines():
            if not re.match(r"^\s*[-*•]\s+", raw):
                continue
            value = _clean_feature(re.sub(r"^\s*[-*•]\s*", "", raw))
            if value and value not in out:
                out.append(value)
            if len(out) >= 14:
                return out
    return out[:14]


def _marketing_description(page, fallback=""):
    text = str(page or "")
    for heading in ("Overview", "Product Overview", "About This Product", "Product Description"):
        match = re.search(
            rf"(?is)(?:^|\n)#+\s*{re.escape(heading)}\s*\n(.+?)(?=\n#+\s|\Z)",
            text,
        )
        if not match:
            continue
        paragraphs = []
        for raw in match.group(1).splitlines():
            if raw.lstrip().startswith(("-", "*", "•", "#", "|")):
                continue
            value = _clean(raw)
            if len(value) >= 35 and not BAD_PAGE.search(value):
                paragraphs.append(value)
            if sum(map(len, paragraphs)) >= 1200:
                break
        description = " ".join(paragraphs)[:1600]
        if len(description) >= 70:
            return description

    fallback = _clean(fallback)
    if len(fallback) >= 70 and not BAD_PAGE.search(fallback):
        return fallback
    return ""


def _fetch_fast(url):
    try:
        page, ctype = _base.fetch(url, timeout=3, max_bytes=1500000)
        return page, ctype, "direct"
    except Exception as direct:
        headers = {"Accept": "text/plain"}
        key = os.getenv("JINA_API_KEY", "").strip()
        if key:
            headers["Authorization"] = f"Bearer {key}"
        try:
            page, ctype = _base.fetch(
                "https://r.jina.ai/" + url,
                timeout=6,
                max_bytes=1500000,
                headers=headers,
            )
            return page, ctype, "reader"
        except Exception as reader:
            raise RuntimeError(
                f"direct={type(direct).__name__};reader={type(reader).__name__}"
            )


def _merge_specs(primary, candidate):
    out = _normalize_specs(primary)
    for key, value in _normalize_specs(candidate).items():
        existing = next((x for x in out if x.lower() == key.lower()), None)
        if not existing:
            out[key] = value
    return _normalize_specs(out)


def _evaluate_retailer(url, model, hint):
    page, _, via = _fetch_fast(url)
    host = urllib.parse.urlparse(url).netloc.lower().replace("www.", "")
    if not _host_matches(host, TRUSTED_PRODUCT_DOMAINS):
        return None

    item = _base.evaluate(url, page, (), via, model, hint)
    if not item.get("exact"):
        return None

    # The direct fetch is raw HTML. Running the markdown line parser over
    # raw HTML mistakes CSS declarations (max-width, height, etc.) for specs.
    # Only use markdown extraction for the reader/plain-text fallback.
    markdown_specs = _markdown_specs(page) if via == "reader" else {}
    item["specs"] = _merge_specs(
        item.get("specs") or {},
        markdown_specs,
    )
    item["features"] = _features_from_page(page, item.get("features") or [])
    description = _marketing_description(page, item.get("description") or "")
    if description:
        item["description"] = description
    item["_page_source"] = via
    item["_retailer"] = _host_matches(host, RETAILERS)
    item["_manufacturer"] = _host_matches(host, MANUFACTURER_DOMAINS)
    return item


def _extract_search_urls(page):
    urls = []
    try:
        urls.extend(_base.search_links(page))
    except Exception:
        pass

    # Some search result pages expose destination URLs outside normal anchor
    # tags. Collect those too, then normalize/unwrap them below.
    raw = html.unescape(str(page or ""))
    urls.extend(
        re.findall(
            r'https?://[^\s<>"\']+',
            raw,
        )
    )

    out = []
    for url in urls:
        url = _unwrap_search_url(url.rstrip(".,);]"))
        if not url.startswith(("http://", "https://")):
            continue
        if url not in out:
            out.append(url)
    return out


def _search_retailer_urls(model, hint):
    key = os.getenv("JINA_API_KEY", "").strip()
    diagnostics = []
    brand_hint = " ".join(str(hint or "").split()[:3])

    retailer_filter = " OR ".join(f"site:{domain}" for domain in RETAILERS[:4])
    manufacturer_domains = list(MANUFACTURER_DOMAINS)
    manufacturer_chunks = [
        " OR ".join(f"site:{domain}" for domain in manufacturer_domains[i:i + 5])
        for i in range(0, len(manufacturer_domains), 5)
    ]

    queries = [
        f'"{model}" ({retailer_filter})',
        f'"{model}" {brand_hint} appliance dimensions specifications',
        f'"{model}" appliance manufacturer',
    ]
    queries.extend(f'"{model}" ({chunk})' for chunk in manufacturer_chunks)

    links = []

    for query in queries:
        engine_urls = []

        if key:
            try:
                page, _ = _base.fetch(
                    "https://s.jina.ai/?" + urllib.parse.urlencode({"q": query}),
                    timeout=5,
                    max_bytes=900000,
                    headers={"Authorization": f"Bearer {key}"},
                )
                found = _extract_search_urls(page)
                diagnostics.append(f"search:jina:{len(found)}")
                engine_urls.extend(found)
            except Exception as exc:
                diagnostics.append(f"search:jina:{type(exc).__name__}")

        # Always try both public search fallbacks. A result set from one engine
        # may contain only redirect/anti-bot pages while the other exposes the
        # manufacturer's canonical product page.
        for name, search_url in (
            (
                "bing",
                "https://www.bing.com/search?"
                + urllib.parse.urlencode({"q": query, "count": "15"}),
            ),
            (
                "ddg",
                "https://lite.duckduckgo.com/lite/?"
                + urllib.parse.urlencode({"q": query}),
            ),
        ):
            try:
                page, _ = _base.fetch(search_url, timeout=5, max_bytes=900000)
                found = _extract_search_urls(page)
                diagnostics.append(f"search:{name}:{len(found)}")
                engine_urls.extend(found)
            except Exception as exc:
                diagnostics.append(f"search:{name}:{type(exc).__name__}")

        for url in engine_urls:
            host = urllib.parse.urlparse(url).netloc.lower()
            if not _host_matches(host, TRUSTED_PRODUCT_DOMAINS):
                continue
            path = urllib.parse.urlparse(url).path.lower()
            if re.search(r"/questions?/|/reviews?/|/search|searchpage", path):
                continue
            if url not in links:
                links.append(url)

        # Once we have a healthy pool of trusted product/manufacturer URLs,
        # avoid unnecessary search traffic.
        if len(links) >= 10:
            break

    diagnostics.append(f"trusted:{len(links)}")

    def rank(url):
        host = urllib.parse.urlparse(url).netloc.lower()
        path = urllib.parse.urlparse(url).path.lower()
        model_in_url = model.lower() in url.lower()
        product_like = bool(re.search(r"/p/|/pd/|product|appliance", path))
        manufacturer = _host_matches(host, MANUFACTURER_DOMAINS)
        retailer_rank = (
            0 if "lowes.com" in host else
            1 if "homedepot.com" in host else
            2 if "ajmadison.com" in host else
            3
        )
        return (
            0 if model_in_url else 1,
            0 if manufacturer else 1,
            0 if product_like else 1,
            retailer_rank,
        )

    links.sort(key=rank)
    return links[:10], diagnostics

def _fetch_retailers(urls, model, hint):
    selected = list(dict.fromkeys(urls))[:4]
    if not selected:
        return [], []

    items, diagnostics = [], []
    with ThreadPoolExecutor(max_workers=min(4, len(selected))) as pool:
        futures = {
            pool.submit(_evaluate_retailer, url, model, hint): url
            for url in selected
        }
        for future in as_completed(futures):
            url = futures[future]
            host = urllib.parse.urlparse(url).netloc.lower()
            try:
                item = future.result()
                if item:
                    items.append(item)
                    diagnostics.append(f"retailer:{host}:match")
                else:
                    diagnostics.append(f"retailer:{host}:miss")
            except Exception as exc:
                diagnostics.append(f"retailer:{host}:{type(exc).__name__}")
    return items, diagnostics


def _manufacturer_fallback(model, hint):
    urls, domains = _base.manufacturer_urls(model, hint)
    diagnostics = []
    for url in urls[:2]:
        try:
            page, _, via = _fetch_fast(url)
            item = _base.evaluate(url, page, domains, via, model, hint)
            if item.get("exact"):
                safe_specs = {}
                for key, value in (item.get("specs") or {}).items():
                    if re.search(r"capacity|energy star", str(key), re.I):
                        if _keep_spec(key, value):
                            safe_specs[_clean(key)] = _clean(value)
                item["specs"] = safe_specs
                item["features"] = []
                item["description"] = ""
                item["_retailer"] = False
                return item, diagnostics
        except Exception as exc:
            diagnostics.append(f"manufacturer:{type(exc).__name__}")
    return None, diagnostics


def _fallback_features(specs):
    out = []
    for key, value in (specs or {}).items():
        if re.search(
            r"capacity|energy star|ice|lighting|defrost|temperature|shelf|"
            r"drawer|fingerprint|filter|dispenser|smart|door style|finish",
            str(key),
            re.I,
        ):
            text = f"{_clean(key)}: {_clean(value)}"
            if text not in out:
                out.append(text)
        if len(out) >= 10:
            break
    return out


def _premier_description(title, specs, features):
    title = _clean(title)
    parts = [title] if title else []

    capacity = next(
        (_clean(v) for k, v in specs.items() if re.search(r"capacity", k, re.I)),
        "",
    )
    appliance_type = next(
        (_clean(v) for k, v in specs.items() if re.search(r"appliance type|product type|freezer type", k, re.I)),
        "",
    )
    finish = next(
        (_clean(v) for k, v in specs.items() if re.search(r"color|finish", k, re.I)),
        "",
    )
    details = [x for x in (capacity, appliance_type, finish) if x]
    if details:
        parts.append("This model features " + ", ".join(details) + ".")

    clean_features = []
    for feature in features:
        feature = _clean_feature(feature)
        if feature and feature not in clean_features:
            clean_features.append(feature)
        if len(clean_features) >= 3:
            break
    if clean_features:
        parts.append("Highlights include " + "; ".join(clean_features) + ".")

    height = _dimension_value(specs, "Height")
    width = _dimension_value(specs, "Width")
    depth = _dimension_value(specs, "Depth")
    if height and width and depth:
        parts.append(
            f"Overall dimensions are approximately {height} high, "
            f"{width} wide, and {depth} deep."
        )
    return " ".join(parts)[:1500]


def _aggregate(model, hint, retailers, manufacturer, diagnostics):
    items = list(retailers)
    if manufacturer:
        items.append(manufacturer)

    if not items:
        return {
            "status": "not_found",
            "model": model,
            "confidence": "low",
            "title": "",
            "description": "",
            "brand": "",
            "features": [],
            "specs": {},
            "dimensions": {"height": "", "width": "", "depth": ""},
            "images": [],
            "image_candidates": [],
            "image_url": "",
            "image": "",
            "detail_sources": [],
            "diagnostic": "; ".join(diagnostics)[:1000],
        }

    retailer_best = max(
        retailers,
        key=lambda x: (
            len(x.get("specs") or {}),
            len(x.get("features") or []),
            len(x.get("description") or ""),
        ),
        default=None,
    )
    best = retailer_best or manufacturer

    specs = {}
    features = []
    descriptions = []
    sources = []
    images = []
    image_candidates = []
    seen_images = set()

    for item in items:
        specs = _merge_specs(specs, item.get("specs") or {})
        for feature in item.get("features") or []:
            feature = _clean_feature(feature)
            if feature and feature not in features:
                features.append(feature)
        description = _clean(item.get("description") or "")
        if len(description) >= 70 and not BAD_PAGE.search(description):
            descriptions.append(description)
        source = item.get("source_url") or ""
        if source and source not in sources:
            sources.append(source)

        for candidate in item.get("image_candidates") or []:
            url = candidate.get("url") if isinstance(candidate, dict) else candidate
            if url and url not in seen_images:
                image_candidates.append(candidate)
                seen_images.add(url)
        for url in item.get("images") or []:
            if url and url not in images:
                images.append(url)

    if len(features) < 4:
        for feature in _fallback_features(specs):
            if feature not in features:
                features.append(feature)

    title = _clean(best.get("title") or "")
    brand = _clean(best.get("brand") or "")
    if not brand and manufacturer:
        brand = _clean(manufacturer.get("brand") or "")
    if not title and manufacturer:
        title = _clean(manufacturer.get("title") or "")

    description = max(descriptions, key=len) if descriptions else ""
    if not description:
        description = _premier_description(title, specs, features)

    height = _dimension_value(specs, "Height")
    width = _dimension_value(specs, "Width")
    depth = _dimension_value(specs, "Depth")

    image_url = ""
    if image_candidates:
        first = image_candidates[0]
        image_url = first.get("url") if isinstance(first, dict) else str(first)
    if not image_url and images:
        image_url = images[0]

    enough_details = bool(description and (len(specs) >= 4 or len(features) >= 3))
    missing = []
    if not height:
        missing.append("height")
    if not width:
        missing.append("width")
    if not depth:
        missing.append("depth")
    if len(features) < 2:
        missing.append("features")

    return {
        # Every item in this aggregate already passed an exact-model check.
        # Missing optional specs are surfaced via missing_fields, but they are
        # not a product-match failure and should not block the shipment.
        "status": "found",
        "model": model,
        "confidence": "high" if retailers and enough_details else "medium",
        "title": title,
        "description": description,
        "about_product": description,
        "brand": brand,
        "features": features[:14],
        "specs": specs,
        "dimensions": {
            "height": height,
            "width": width,
            "depth": depth,
        },
        "images": images[:10],
        "image_candidates": image_candidates[:10],
        "image_url": image_url,
        "image": image_url,
        "source_url": best.get("source_url") or "",
        "source_host": best.get("source_host") or "",
        "detail_sources": sources[:6],
        "missing_fields": missing,
        "details_complete": not missing,
        "diagnostic": "; ".join(diagnostics)[:1000],
    }


def resolve(model, hint):
    retailer_urls, diagnostics = _search_retailer_urls(model, hint)
    retailers, retailer_diag = _fetch_retailers(retailer_urls, model, hint)
    diagnostics.extend(retailer_diag)

    manufacturer, manufacturer_diag = _manufacturer_fallback(model, hint)
    diagnostics.extend(manufacturer_diag)

    return _aggregate(
        model,
        hint,
        retailers,
        manufacturer,
        diagnostics,
    )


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
            hint = " ".join(
                str(data.get(k) or "")
                for k in ("item", "description", "hint")
            )[:700]
            if not model:
                return self._json(400, {"error": "model is required"})
            return self._json(200, resolve(model, hint))
        except Exception as exc:
            return self._json(
                500,
                {
                    "status": "error",
                    "error": f"{type(exc).__name__}: {exc}",
                    "features": [],
                    "specs": {},
                    "images": [],
                    "image_candidates": [],
                },
            )
