from http.server import BaseHTTPRequestHandler
import importlib.util
import json
import os
import re
import urllib.parse

# Manufacturer-first exact-model lookup. Missing customer-facing details are
# filled from verified exact-model retailer pages such as Home Depot and Lowe's.
_here = os.path.dirname(__file__)
_spec = importlib.util.spec_from_file_location("premier_enrich4", os.path.join(_here, "enrich4.py"))
_base = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_base)

RETAIL_DETAIL_DOMAINS = (
    "homedepot.com",
    "lowes.com",
    "bestbuy.com",
    "ajmadison.com",
    "appliancesconnection.com",
)
DIMENSION_PATTERNS = {
    "Height": [
        r"^height$", r"^product height", r"overall height", r"height to top",
        r"height excluding", r"height including", r"assembled height",
    ],
    "Width": [
        r"^width$", r"^product width", r"overall width", r"assembled width",
    ],
    "Depth": [
        r"^depth$", r"^product depth", r"overall depth", r"assembled depth",
        r"depth with", r"depth without", r"depth including",
    ],
}
BAD_MARKETING = re.compile(
    r"owners? center|customer care|support|manual|register your product|"
    r"service and support|installation instructions|replacement parts",
    re.I,
)


def _dimension_value(specs, kind):
    entries = list((specs or {}).items())
    for pattern in DIMENSION_PATTERNS[kind]:
        hit = next(
            ((k, v) for k, v in entries if re.search(pattern, str(k), re.I)),
            None,
        )
        if hit and str(hit[1]).strip():
            return str(hit[1]).strip()
    return ""


def _normalize_dimensions(specs):
    specs = dict(specs or {})
    for kind in ("Height", "Width", "Depth"):
        value = _dimension_value(specs, kind)
        if value:
            specs[kind] = value
    return specs


def _good_about(text):
    text = str(text or "").strip()
    if len(text) < 80:
        return False
    return not BAD_MARKETING.search(text)


def _clean_markdown(value):
    value = str(value or "")
    value = re.sub(r"!\[[^\]]*\]\([^\)]+\)", " ", value)
    value = re.sub(r"\[([^\]]+)\]\([^\)]+\)", r"\1", value)
    value = re.sub(r"[*_>#]", " ", value)
    return re.sub(r"\s+", " ", value).strip(" |-:\t")


def _markdown_specs(page):
    """Extract retailer markdown tables and common adjacent label/value fields."""
    out = {}
    lines = str(page or "").splitlines()

    for line in lines:
        raw = line.strip()
        if not raw:
            continue

        if "|" in raw:
            cells = [_clean_markdown(x) for x in raw.strip("|").split("|")]
            cells = [x for x in cells if x and not re.fullmatch(r"-+", x)]
            if len(cells) >= 2:
                key, value = cells[0], cells[1]
                if (
                    2 <= len(key) <= 90
                    and 1 <= len(value) <= 240
                    and not re.search(r"price|quantity|sku|model number", key, re.I)
                    and key.lower() != value.lower()
                ):
                    out.setdefault(key, value)

        match = re.match(
            r"^\s*(?:[-*•]\s*)?(?:\*\*)?([^:]{2,80}?)(?:\*\*)?\s*:\s*(.{1,220})$",
            raw,
        )
        if match:
            key = _clean_markdown(match.group(1))
            value = _clean_markdown(match.group(2))
            if key and value and not re.search(r"price|quantity|sku", key, re.I):
                out.setdefault(key, value)

        if len(out) >= 80:
            break

    labels = re.compile(
        r"^(product\s+)?(height|width|depth)(?:\s*\([^\)]*\))?$|"
        r"^(total\s+)?capacity(?:\s*\([^\)]*\))?$|"
        r"^appliance type$|^freezer type$|^defrost type$|^color/finish family$|"
        r"^color finish name$|^ice maker$|^energy star certified$|"
        r"^number of shelves$|^door style$|^installation type$",
        re.I,
    )
    cleaned = [_clean_markdown(x) for x in lines]
    for i, line in enumerate(cleaned[:-1]):
        if labels.search(line) and cleaned[i + 1] and len(cleaned[i + 1]) <= 220:
            out.setdefault(line, cleaned[i + 1])

    return _normalize_dimensions(out)


def _section_text(page, headings):
    heading_re = "|".join(re.escape(x) for x in headings)
    match = re.search(
        rf"(?is)(?:^|\n)#+\s*(?:{heading_re})\s*\n(.+?)(?=\n#+\s|\Z)",
        str(page or ""),
    )
    if not match:
        return ""
    lines = []
    for raw in match.group(1).splitlines():
        line = _clean_markdown(raw)
        if not line or len(line) < 25:
            continue
        if re.match(r"^(specifications?|dimensions?|details?|features?)$", line, re.I):
            break
        lines.append(line)
        if sum(len(x) for x in lines) > 1500:
            break
    return " ".join(lines)[:1800].strip()


def _marketing_description(page, item):
    candidates = [
        str(item.get("description") or "").strip(),
        _section_text(
            page,
            ("Product Overview", "About This Product", "Product Description", "Overview"),
        ),
    ]
    candidates = [x for x in candidates if _good_about(x)]
    return max(candidates, key=len) if candidates else ""


def _retailer_features(page, existing=None):
    out = []
    for feature in existing or []:
        text = _clean_markdown(feature)
        if 8 <= len(text) <= 240 and text not in out:
            out.append(text)

    for heading in ("Highlights", "Key Features", "Features", "Product Features"):
        section = re.search(
            rf"(?is)(?:^|\n)#+\s*{re.escape(heading)}\s*\n(.+?)(?=\n#+\s|\Z)",
            str(page or ""),
        )
        if not section:
            continue
        for raw in section.group(1).splitlines():
            text = _clean_markdown(re.sub(r"^\s*[-*•]+\s*", "", raw))
            if 8 <= len(text) <= 240 and text not in out:
                out.append(text)
            if len(out) >= 14:
                return out
    return out[:14]


def _search_exact_retailer_urls(model, hint):
    urls = []
    diagnostics = []
    key = os.getenv("JINA_API_KEY", "").strip()
    queries = [
        f'"{model}" site:homedepot.com',
        f'"{model}" site:lowes.com',
        f'"{model}" site:bestbuy.com',
        f'"{model}" site:ajmadison.com',
        f'"{model}" appliance specifications',
    ]

    for query in queries:
        found = []
        if key:
            try:
                page, _ = _base.fetch(
                    "https://s.jina.ai/?" + urllib.parse.urlencode({"q": query}),
                    8,
                    900000,
                    {"Authorization": f"Bearer {key}"},
                )
                found = re.findall(r"https?://[^\s\)\]\>\"']+", page)
                diagnostics.append(f"retail-jina:{len(found)}")
            except Exception as exc:
                diagnostics.append(f"retail-jina:{type(exc).__name__}")

        if not found:
            searches = (
                (
                    "bing",
                    "https://www.bing.com/search?"
                    + urllib.parse.urlencode({"q": query, "count": "10"}),
                ),
                (
                    "ddg",
                    "https://lite.duckduckgo.com/lite/?"
                    + urllib.parse.urlencode({"q": query}),
                ),
            )
            for name, search_url in searches:
                try:
                    page, _ = _base.fetch(search_url, 6, 700000)
                    found = _base.search_links(page)
                    diagnostics.append(f"retail-{name}:{len(found)}")
                    if found:
                        break
                except Exception as exc:
                    diagnostics.append(f"retail-{name}:{type(exc).__name__}")

        for url in found:
            host = urllib.parse.urlparse(url).netloc.lower()
            if any(domain in host for domain in RETAIL_DETAIL_DOMAINS) and url not in urls:
                urls.append(url)
        if len(urls) >= 12:
            break

    try:
        fallback, diag = _base.fallback_urls(model, hint, _base.infer_domains(hint))
        diagnostics.extend(diag)
        for url in fallback:
            host = urllib.parse.urlparse(url).netloc.lower()
            if any(domain in host for domain in RETAIL_DETAIL_DOMAINS) and url not in urls:
                urls.append(url)
    except Exception:
        pass

    return urls[:14], diagnostics


def _merge_specs(primary, candidate):
    merged = dict(primary or {})
    for key, value in (candidate or {}).items():
        key = str(key).strip()
        value = str(value).strip()
        if not key or not value:
            continue
        existing_key = next((k for k in merged if k.lower() == key.lower()), None)
        if existing_key:
            continue
        merged[key] = value
    return _normalize_dimensions(merged)


def _completeness(result):
    specs = result.get("specs") or {}
    return {
        "description": _good_about(result.get("description")),
        "features": len(result.get("features") or []) >= 4,
        "height": bool(_dimension_value(specs, "Height")),
        "width": bool(_dimension_value(specs, "Width")),
        "depth": bool(_dimension_value(specs, "Depth")),
        "spec_count": len(specs),
    }


def _needs_more(result):
    complete = _completeness(result)
    return (
        not complete["description"]
        or not complete["features"]
        or not complete["height"]
        or not complete["width"]
        or not complete["depth"]
        or complete["spec_count"] < 8
    )


def resolve(model, hint):
    result = _base.resolve(model, hint)
    if result.get("status") != "found":
        return result

    result["specs"] = _normalize_dimensions(result.get("specs") or {})
    best_about = str(result.get("description") or "").strip()
    best_features = list(result.get("features") or [])
    best_specs = dict(result.get("specs") or {})
    detail_sources = list(result.get("detail_sources") or [])
    field_sources = {
        "description": result.get("source_url") or "",
        "features": result.get("source_url") or "",
        "dimensions": result.get("source_url") or "",
        "specifications": result.get("source_url") or "",
    }
    diagnostics = [str(result.get("diagnostic") or "")]

    if _needs_more(result):
        retailer_urls, retailer_diag = _search_exact_retailer_urls(model, hint)
        diagnostics.extend(retailer_diag)

        for url in retailer_urls:
            try:
                page, _, via = _base.fetch_resilient(url)
                item = _base.evaluate(
                    url,
                    page,
                    _base.infer_domains(hint),
                    via,
                    model,
                    hint,
                )
                if not item.get("exact"):
                    continue

                host = item.get("source_host") or urllib.parse.urlparse(url).netloc.lower()
                if not any(domain in host for domain in RETAIL_DETAIL_DOMAINS):
                    continue

                source = item.get("source_url", url)
                detail_sources.append(source)

                retailer_specs = _merge_specs(
                    item.get("specs") or {},
                    _markdown_specs(page),
                )
                before_dims = {
                    kind: _dimension_value(best_specs, kind)
                    for kind in ("Height", "Width", "Depth")
                }
                old_count = len(best_specs)
                best_specs = _merge_specs(best_specs, retailer_specs)
                if len(best_specs) > old_count:
                    field_sources["specifications"] = source
                if any(
                    not before_dims[kind] and _dimension_value(best_specs, kind)
                    for kind in ("Height", "Width", "Depth")
                ):
                    field_sources["dimensions"] = source

                candidate_about = _marketing_description(page, item)
                if _good_about(candidate_about) and (
                    not _good_about(best_about) or len(candidate_about) > len(best_about)
                ):
                    best_about = candidate_about
                    field_sources["description"] = source

                candidate_features = _retailer_features(
                    page,
                    item.get("features") or [],
                )
                if len(candidate_features) > len(best_features):
                    best_features = candidate_features
                    field_sources["features"] = source

                snapshot = {
                    "description": best_about,
                    "features": best_features,
                    "specs": best_specs,
                }
                complete = _completeness(snapshot)
                if (
                    complete["description"]
                    and complete["features"]
                    and complete["height"]
                    and complete["width"]
                    and complete["depth"]
                    and complete["spec_count"] >= 10
                ):
                    break
            except Exception as exc:
                diagnostics.append(f"retailer:{type(exc).__name__}")

    result["specs"] = _normalize_dimensions(best_specs)
    if _good_about(best_about):
        result["description"] = best_about
    result["about_product"] = result.get("description") or ""
    result["features"] = best_features[:14]
    result["dimensions"] = {
        "height": _dimension_value(result["specs"], "Height"),
        "width": _dimension_value(result["specs"], "Width"),
        "depth": _dimension_value(result["specs"], "Depth"),
    }
    result["field_sources"] = field_sources
    if detail_sources:
        result["detail_sources"] = list(dict.fromkeys(detail_sources))[:6]
    result["diagnostic"] = "; ".join(x for x in diagnostics if x)[:1400]
    result["detail_completeness"] = _completeness(result)
    result["details_complete"] = bool(
        result["detail_completeness"]["description"]
        and result["detail_completeness"]["height"]
        and result["detail_completeness"]["width"]
        and result["detail_completeness"]["depth"]
    )
    missing = []
    if not result["detail_completeness"]["description"]:
        missing.append("marketing description")
    if not result["detail_completeness"]["features"]:
        missing.append("features")
    if not result["detail_completeness"]["height"]:
        missing.append("height")
    if not result["detail_completeness"]["width"]:
        missing.append("width")
    if not result["detail_completeness"]["depth"]:
        missing.append("depth")
    result["missing_fields"] = missing
    # Never silently call an incomplete listing ready. The workflow can retry or
    # let a human explicitly accept the researched/manifest fallback.
    if missing:
        result["status"] = "review"
    return result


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
                str(data.get(k) or "") for k in ("item", "description", "hint")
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
