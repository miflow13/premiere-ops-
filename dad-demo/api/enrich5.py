from http.server import BaseHTTPRequestHandler
from concurrent.futures import ThreadPoolExecutor, as_completed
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

RETAILER_DOMAINS = (
    "homedepot.com",
    "lowes.com",
    "bestbuy.com",
    "ajmadison.com",
    "appliancesconnection.com",
)
BAD_MARKETING = re.compile(
    r"owners? center|customer care|support center|manual|register your product|"
    r"service and support|replacement parts|installation instructions",
    re.I,
)
DIMENSION_PATTERNS = {
    "Height": (
        r"^height$", r"^product height", r"overall height", r"height to top",
        r"assembled height",
    ),
    "Width": (
        r"^width$", r"^product width", r"overall width", r"assembled width",
    ),
    "Depth": (
        r"^depth$", r"^product depth", r"overall depth", r"assembled depth",
        r"depth with", r"depth without", r"depth including",
    ),
}
PREFERRED_FEATURE = re.compile(
    r"capacity|defrost|ice maker|lighting|fast freeze|temperature|"
    r"door|shelves|finish|color|energy star|control|alarm|fingerprint|"
    r"flex|storage|filter",
    re.I,
)
NAV_NOISE = re.compile(
    r"^(title(?::.*)?|url source|visit |order status|find a store|contact us|"
    r"help$|live chat|content & manuals|hi,? my account|my account|my orders|"
    r"my subscriptions|wishlist|registered appliances|image\s*\d+|"
    r"privacy|terms|cookie|sign in|sign out|cart|menu|navigation|footer|header)",
    re.I,
)


def _clean(value):
    value = str(value or "")
    value = re.sub(r"!\[[^\]]*\]\([^\)]+\)", " ", value)
    value = re.sub(r"\[([^\]]+)\]\([^\)]+\)", r"\1", value)
    value = re.sub(r"[*_>#\`]", " ", value)
    return re.sub(r"\s+", " ", value).strip(" |-:\t")


def _is_noise(key, value):
    key = _clean(key)
    value = _clean(value)
    raw = f"{key} {value}".lower()
    if NAV_NOISE.search(key):
        return True
    if "javascript:" in raw or "javascript void" in raw:
        return True
    if re.search(r"https?://|\]\(|www\.", raw):
        return True
    if key.startswith("[") or key.startswith("!["):
        return True
    if len(key) < 2 or len(value) < 1:
        return True
    return False


def _valid_feature(value):
    text = _clean(value)
    if not (8 <= len(text) <= 220):
        return ""
    if NAV_NOISE.search(text):
        return ""
    if re.search(r"https?://|www\.|javascript", text, re.I):
        return ""
    if re.search(r"\b(owner'?s? center|find a store|contact us|live chat|my account)\b", text, re.I):
        return ""
    return text


def _dimension_value(specs, kind):
    for pattern in DIMENSION_PATTERNS[kind]:
        for key, value in (specs or {}).items():
            if re.search(pattern, str(key), re.I) and str(value or "").strip():
                return str(value).strip()
    return ""


def _normalize_specs(specs):
    out = {}
    for key, value in (specs or {}).items():
        key = _clean(key)
        value = _clean(value)
        if not key or not value or len(key) > 100 or len(value) > 260:
            continue
        if _is_noise(key, value):
            continue
        out.setdefault(key, value)
    for kind in ("Height", "Width", "Depth"):
        value = _dimension_value(out, kind)
        if value:
            out[kind] = value
    return out


def _good_description(text):
    text = _clean(text)
    return len(text) >= 70 and not BAD_MARKETING.search(text)


def _section(page, headings):
    heading_re = "|".join(re.escape(x) for x in headings)
    match = re.search(
        rf"(?is)(?:^|\n)#+\s*(?:{heading_re})\s*\n(.+?)(?=\n#+\s|\Z)",
        str(page or ""),
    )
    if not match:
        return ""
    pieces = []
    for raw in match.group(1).splitlines():
        line = _clean(raw)
        if not line or len(line) < 18:
            continue
        if re.match(
            r"^(specifications?|dimensions?|details?|features?|reviews?|"
            r"frequently bought|compare)",
            line,
            re.I,
        ):
            break
        pieces.append(line)
        if sum(len(x) for x in pieces) > 1400:
            break
    return " ".join(pieces)[:1600]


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
                if (
                    2 <= len(key) <= 100
                    and 1 <= len(value) <= 260
                    and key.lower() != value.lower()
                    and not re.search(r"price|quantity|sku|model number", key, re.I)
                ):
                    out.setdefault(key, value)

        match = re.match(
            r"^\s*(?:[-*•]\s*)?(?:\*\*)?([^:]{2,90}?)(?:\*\*)?\s*:\s*(.{1,240})$",
            line,
        )
        if match:
            key = _clean(match.group(1))
            value = _clean(match.group(2))
            if key and value and not re.search(r"price|quantity|sku", key, re.I):
                out.setdefault(key, value)

        if len(out) >= 70:
            break

    cleaned = [_clean(x) for x in lines]
    labels = re.compile(
        r"^(product\s+)?(height|width|depth)(?:\s*\([^\)]*\))?$|"
        r"^(total\s+)?capacity(?:\s*\([^\)]*\))?$|"
        r"^appliance type$|^freezer type$|^defrost type$|"
        r"^color/finish family$|^color finish name$|^ice maker$|"
        r"^energy star certified$|^number of shelves$|^door style$|"
        r"^installation type$|^voltage$|^amperage$|^weight$",
        re.I,
    )
    for index, line in enumerate(cleaned[:-1]):
        if labels.search(line):
            value = cleaned[index + 1]
            if value and len(value) <= 260:
                out.setdefault(line, value)

    return _normalize_specs(out)


def _features_from_page(page, current=None):
    out = []
    for value in current or []:
        text = _valid_feature(value)
        if text and text not in out:
            out.append(text)

    for heading in ("Highlights", "Key Features", "Features", "Product Features"):
        match = re.search(
            rf"(?is)(?:^|\n)#+\s*{re.escape(heading)}\s*\n(.+?)(?=\n#+\s|\Z)",
            str(page or ""),
        )
        if not match:
            continue
        for raw in match.group(1).splitlines():
            text = _valid_feature(re.sub(r"^\s*[-*•]+\s*", "", raw))
            if text and text not in out:
                out.append(text)
            if len(out) >= 14:
                return out
    return out[:14]


def _fetch_fast(url):
    try:
        page, ctype = _base.fetch(url, timeout=3, max_bytes=1_500_000)
        return page, ctype, "direct"
    except Exception as direct:
        headers = {"Accept": "text/plain"}
        key = os.getenv("JINA_API_KEY", "").strip()
        if key:
            headers["Authorization"] = f"Bearer {key}"
        try:
            page, ctype = _base.fetch(
                "https://r.jina.ai/" + url,
                timeout=5,
                max_bytes=1_500_000,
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
        if existing:
            continue
        out[key] = value
    return _normalize_specs(out)


def _evaluate_url(url, domains, model, hint):
    page, _, via = _fetch_fast(url)
    item = _base.evaluate(url, page, domains, via, model, hint)
    if not item.get("exact"):
        return None

    item["specs"] = _merge_specs(
        item.get("specs") or {},
        _markdown_specs(page),
    )
    item["features"] = _features_from_page(page, item.get("features") or [])

    section_description = _section(
        page,
        ("Product Overview", "About This Product", "Product Description", "Overview"),
    )
    current_description = _clean(item.get("description") or "")
    if _good_description(section_description) and (
        not _good_description(current_description)
        or len(section_description) > len(current_description)
    ):
        item["description"] = section_description

    source_url = str(item.get("source_url") or url)
    source_path = urllib.parse.urlparse(source_url).path.lower()
    source_title = _clean(item.get("title") or "")
    item["_support_page"] = bool(
        re.search(r"owners?-center|support|manual|literature|service|producthelp", source_path)
        or BAD_MARKETING.search(source_title)
    )
    item["_page_source"] = via
    return item


def _evaluate_many(urls, domains, model, hint, limit):
    selected = list(dict.fromkeys(urls))[:limit]
    if not selected:
        return [], []

    items = []
    diagnostics = []
    workers = min(4, len(selected))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {
            pool.submit(_evaluate_url, url, domains, model, hint): url
            for url in selected
        }
        for future in as_completed(futures):
            url = futures[future]
            try:
                item = future.result()
                if item:
                    items.append(item)
                    diagnostics.append(
                        f"match:{urllib.parse.urlparse(url).netloc}:{item.get('_page_source', '')}"
                    )
                else:
                    diagnostics.append(
                        f"miss:{urllib.parse.urlparse(url).netloc}"
                    )
            except Exception as exc:
                diagnostics.append(
                    f"skip:{urllib.parse.urlparse(url).netloc}:{type(exc).__name__}"
                )
    return items, diagnostics


def _search_detail_urls(model, hint, manufacturer_domains):
    diagnostics = []
    key = os.getenv("JINA_API_KEY", "").strip()
    brand_hint = " ".join(str(hint or "").split()[:4])
    query = f'"{model}" {brand_hint} appliance specifications dimensions features -support -"owners center" -manual'
    links = []

    if key:
        try:
            page, _ = _base.fetch(
                "https://s.jina.ai/?" + urllib.parse.urlencode({"q": query}),
                timeout=4,
                max_bytes=800_000,
                headers={"Authorization": f"Bearer {key}"},
            )
            links = re.findall(r"https?://[^\s\)\]\>\"']+", page)
            diagnostics.append(f"search:jina:{len(links)}")
        except Exception as exc:
            diagnostics.append(f"search:jina:{type(exc).__name__}")

    if not links:
        try:
            url = "https://www.bing.com/search?" + urllib.parse.urlencode(
                {"q": query, "count": "12"}
            )
            page, _ = _base.fetch(url, timeout=3, max_bytes=700_000)
            links = _base.search_links(page)
            diagnostics.append(f"search:bing:{len(links)}")
        except Exception as exc:
            diagnostics.append(f"search:bing:{type(exc).__name__}")

    if not links:
        try:
            url = "https://lite.duckduckgo.com/lite/?" + urllib.parse.urlencode(
                {"q": query}
            )
            page, _ = _base.fetch(url, timeout=3, max_bytes=700_000)
            links = _base.search_links(page)
            diagnostics.append(f"search:ddg:{len(links)}")
        except Exception as exc:
            diagnostics.append(f"search:ddg:{type(exc).__name__}")

    allowed = tuple(manufacturer_domains) + RETAILER_DOMAINS
    urls = []
    for url in links:
        host = urllib.parse.urlparse(url).netloc.lower()
        if allowed and not any(domain in host for domain in allowed):
            continue
        if url not in urls:
            urls.append(url)

    def rank(url):
        parsed = urllib.parse.urlparse(url)
        host = parsed.netloc.lower()
        path = (parsed.path or "").lower()
        support = bool(
            re.search(r"owners?-center|support|manual|literature|service", path)
        )
        manufacturer = any(domain in host for domain in manufacturer_domains)
        product_like = bool(re.search(r"/p(?:[./-])|product|appliance", path))
        model_in_url = model.lower() in url.lower()
        return (
            1 if support else 0,
            0 if manufacturer else 1,
            0 if product_like else 1,
            0 if model_in_url else 1,
        )

    urls.sort(key=rank)
    return urls[:6], diagnostics


def _needs_more(items):
    if not items:
        return True
    specs = {}
    features = []
    descriptions = []
    for item in items:
        specs = _merge_specs(specs, item.get("specs") or {})
        features.extend(item.get("features") or [])
        descriptions.append(item.get("description") or "")
    return (
        not any(_good_description(x) for x in descriptions)
        or not _dimension_value(specs, "Height")
        or not _dimension_value(specs, "Width")
        or not _dimension_value(specs, "Depth")
        or len(specs) < 8
        or len(set(features)) < 4
    )


def _feature_fallbacks(specs):
    out = []
    for key, value in (specs or {}).items():
        if not PREFERRED_FEATURE.search(str(key)):
            continue
        value = _clean(value)
        if not value or value.lower() in {"no", "none", "n/a", "not applicable"}:
            continue
        text = f"{_clean(key)}: {value}"
        if text not in out:
            out.append(text)
        if len(out) >= 10:
            break
    return out


def _spec_value(specs, patterns):
    for key, value in (specs or {}).items():
        if any(re.search(pattern, str(key), re.I) for pattern in patterns):
            value = _clean(value)
            if value:
                return value
    return ""


def _premier_description(title, specs, features):
    title = _clean(title)
    appliance_type = _spec_value(
        specs,
        (r"appliance type", r"freezer type", r"configuration", r"product type"),
    )
    capacity = _spec_value(specs, (r"capacity",))
    finish = _spec_value(
        specs,
        (r"color/finish", r"finish name", r"appliance color", r"color$"),
    )

    parts = [title] if title else []
    attributes = []
    if capacity:
        attributes.append(capacity)
    if appliance_type:
        attributes.append(appliance_type)
    if finish:
        attributes.append(finish)
    if attributes:
        parts.append("This model combines " + ", ".join(attributes) + ".")

    clean_features = []
    for feature in features or []:
        feature = _clean(feature)
        if 8 <= len(feature) <= 120 and feature not in clean_features:
            clean_features.append(feature)
        if len(clean_features) >= 3:
            break
    if clean_features:
        parts.append("Key features include " + "; ".join(clean_features) + ".")

    height = _dimension_value(specs, "Height")
    width = _dimension_value(specs, "Width")
    depth = _dimension_value(specs, "Depth")
    if height and width and depth:
        parts.append(
            f"Overall dimensions are approximately {height} high, {width} wide, and {depth} deep."
        )

    return " ".join(parts)[:1500]


def _aggregate(model, hint, items, diagnostics):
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
            "diagnostic": "; ".join(diagnostics)[:1200],
        }

    manufacturer_domains = _base.infer_domains(hint)

    def item_rank(item):
        host = item.get("source_host") or ""
        manufacturer = any(domain in host for domain in manufacturer_domains)
        support_page = bool(item.get("_support_page"))
        return (
            0 if support_page else 1,
            1 if manufacturer else 0,
            float(item.get("score") or 0),
            len(item.get("specs") or {}),
            len(item.get("description") or ""),
        )

    ordered = sorted(items, key=item_rank, reverse=True)
    best = ordered[0]

    specs = {}
    features = []
    descriptions = []
    sources = []
    images = []
    image_candidates = []
    seen_images = set()

    for item in ordered:
        specs = _merge_specs(specs, item.get("specs") or {})
        for feature in item.get("features") or []:
            feature = _valid_feature(feature)
            if feature and feature not in features:
                features.append(feature)
        description = _clean(item.get("description") or "")
        if _good_description(description):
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
        for feature in _feature_fallbacks(specs):
            if feature not in features:
                features.append(feature)

    title = _clean(best.get("title") or "")
    brand = _clean(best.get("brand") or "")
    description = max(descriptions, key=len) if descriptions else ""
    if not _good_description(description):
        description = _premier_description(title, specs, features)

    height = _dimension_value(specs, "Height")
    width = _dimension_value(specs, "Width")
    depth = _dimension_value(specs, "Depth")
    usable = bool(description) and (len(specs) >= 3 or len(features) >= 2)
    missing = []
    if not description:
        missing.append("description")
    if not height:
        missing.append("height")
    if not width:
        missing.append("width")
    if not depth:
        missing.append("depth")

    image_url = ""
    if image_candidates:
        first = image_candidates[0]
        image_url = first.get("url") if isinstance(first, dict) else str(first)
    if not image_url and images:
        image_url = images[0]

    return {
        "status": "found" if usable else "review",
        "model": model,
        "confidence": "high" if usable and len(specs) >= 8 else "medium",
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
        "diagnostic": "; ".join(diagnostics)[:1200],
    }


def resolve(model, hint):
    manufacturer_urls, manufacturer_domains = _base.manufacturer_urls(model, hint)
    candidates, diagnostics = _evaluate_many(
        manufacturer_urls,
        manufacturer_domains,
        model,
        hint,
        limit=3,
    )

    if _needs_more(candidates):
        detail_urls, search_diag = _search_detail_urls(
            model,
            hint,
            manufacturer_domains,
        )
        diagnostics.extend(search_diag)
        detail_items, detail_diag = _evaluate_many(
            detail_urls,
            manufacturer_domains,
            model,
            hint,
            limit=4,
        )
        diagnostics.extend(detail_diag)
        candidates.extend(detail_items)

    return _aggregate(model, hint, candidates, diagnostics)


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
            self._json(200, resolve(model, hint))
        except Exception as exc:
            self._json(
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
