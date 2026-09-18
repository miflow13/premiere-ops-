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


def _links_from_search_page(page, base_url):
    links = []
    # HTML hrefs plus markdown links returned by the reader fallback.
    raw = re.findall(r'href=["\']([^"\']+)', str(page or ""), re.I)
    raw += re.findall(r"\[[^\]]+\]\((https?://[^\)]+)\)", str(page or ""))
    raw += re.findall(r"https?://[^\s\)\]\>\"']+", str(page or ""))
    for href in raw:
        url = urllib.parse.urljoin(base_url, str(href).strip())
        host = urllib.parse.urlparse(url).netloc.lower()
        if url.startswith("http") and any(domain in host for domain in RETAIL_DETAIL_DOMAINS):
            if url not in links:
                links.append(url)
    return links


def _direct_retailer_links(model):
    encoded = urllib.parse.quote(model)
    searches = [
        ("home-depot", f"https://www.homedepot.com/s/{encoded}"),
        ("lowes", "https://www.lowes.com/search?" + urllib.parse.urlencode({"searchTerm": model})),
        ("best-buy", "https://www.bestbuy.com/site/searchpage.jsp?" + urllib.parse.urlencode({"st": model})),
        ("aj-madison", "https://www.ajmadison.com/b.php?" + urllib.parse.urlencode({"keyword": model})),
    ]
    urls = []
    diagnostics = []
    for name, search_url in searches:
        try:
            page, _, via = _base.fetch_resilient(search_url)
            found = _links_from_search_page(page, search_url)
            found.sort(key=lambda u: (0 if model.lower() in u.lower() else 1, 0 if re.search(r"/p/|/pd/|product", u, re.I) else 1))
            diagnostics.append(f"direct-{name}:{via}:{len(found)}")
            for url in found[:6]:
                if url not in urls:
                    urls.append(url)
        except Exception as exc:
            diagnostics.append(f"direct-{name}:{type(exc).__name__}")
    return urls, diagnostics


def _search_exact_detail_urls(model, hint):
    urls, diagnostics = _direct_retailer_links(model)
    manufacturer_domains = _base.infer_domains(hint)
    allowed_domains = tuple(manufacturer_domains) + RETAIL_DETAIL_DOMAINS
    key = os.getenv("JINA_API_KEY", "").strip()
    queries = [
        *[f'"{model}" site:{domain}' for domain in manufacturer_domains],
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
            if any(domain in host for domain in allowed_domains) and url not in urls:
                urls.append(url)
        if len(urls) >= 12:
            break

    try:
        fallback, diag = _base.fallback_urls(model, hint, manufacturer_domains)
        diagnostics.extend(diag)
        for url in fallback:
            host = urllib.parse.urlparse(url).netloc.lower()
            if any(domain in host for domain in allowed_domains) and url not in urls:
                urls.append(url)
    except Exception:
        pass

    def detail_rank(url):
        parsed = urllib.parse.urlparse(url)
        host = parsed.netloc.lower()
        path = (parsed.path or "").lower()
        support_page = bool(re.search(r"owners?-center|support|manual|literature|service", path))
        manufacturer = any(domain in host for domain in manufacturer_domains)
        product_like = bool(re.search(r"/p(?:[./-])|product|appliance", path))
        model_in_url = model.lower() in url.lower()
        return (
            1 if support_page else 0,
            0 if manufacturer else 1,
            0 if product_like else 1,
            0 if model_in_url else 1,
        )

    urls = list(dict.fromkeys(urls))
    urls.sort(key=detail_rank)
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


def _spec_value(specs, patterns):
    for key, value in (specs or {}).items():
        if any(re.search(pattern, str(key), re.I) for pattern in patterns):
            text = str(value or "").strip()
            if text:
                return text
    return ""


def _feature_fallbacks(specs):
    out = []
    preferred = re.compile(
        r"capacity|defrost|ice maker|lighting|fast freeze|temperature|"
        r"door|shelves|finish|color|energy star|control|alarm",
        re.I,
    )
    for key, value in (specs or {}).items():
        key = str(key).strip()
        value = str(value or "").strip()
        if not key or not value or not preferred.search(key):
            continue
        if value.lower() in {"no", "none", "not applicable", "n/a"}:
            continue
        text = f"{key}: {value}"
        if text not in out:
            out.append(text)
        if len(out) >= 10:
            break
    return out


def _original_product_description(result, model):
    specs = result.get("specs") or {}
    title = str(result.get("title") or f"Appliance {model}").strip()
    appliance_type = _spec_value(specs, [r"appliance type", r"freezer type", r"configuration"])
    capacity = _spec_value(specs, [r"capacity"])
    finish = _spec_value(specs, [r"color/finish", r"finish name", r"appliance color"])
    feature_texts = []
    for feature in result.get("features") or []:
        text = _clean_markdown(feature)
        if 8 <= len(text) <= 120 and text not in feature_texts:
            feature_texts.append(text)
        if len(feature_texts) >= 3:
            break

    parts = [title]
    details = []
    if capacity:
        details.append(capacity + " capacity" if "capacity" not in capacity.lower() else capacity)
    if appliance_type:
        details.append(appliance_type)
    if finish:
        details.append(finish + " finish" if "finish" not in finish.lower() else finish)
    if details:
        parts.append("This model offers " + ", ".join(details) + ".")
    if feature_texts:
        parts.append("Key highlights include " + ", ".join(feature_texts[:-1]) + ((" and " + feature_texts[-1]) if len(feature_texts) > 1 else feature_texts[0]) + ".")
    dims = [
        _dimension_value(specs, "Height"),
        _dimension_value(specs, "Width"),
        _dimension_value(specs, "Depth"),
    ]
    if all(dims):
        parts.append(f"Overall dimensions are approximately {dims[0]} high, {dims[1]} wide, and {dims[2]} deep.")
    return " ".join(parts)[:1500]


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
    base_result = _base.resolve(model, hint)
    base_found = base_result.get("status") == "found"
    if base_found:
        result = dict(base_result)
    else:
        result = {
            "status": "review",
            "model": model,
            "confidence": "low",
            "title": "",
            "description": "",
            "brand": "",
            "features": [],
            "specs": {},
            "images": [],
            "image_candidates": [],
            "image_url": "",
            "image": "",
            "source_url": "",
            "source_host": "",
            "diagnostic": str(base_result.get("diagnostic") or ""),
        }
    exact_found = base_found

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

    if (not base_found) or _needs_more(result):
        detail_urls, detail_diag = _search_exact_detail_urls(model, hint)
        diagnostics.extend(detail_diag)
        allowed_domains = tuple(_base.infer_domains(hint)) + RETAIL_DETAIL_DOMAINS

        for url in detail_urls:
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
                if allowed_domains and not any(domain in host for domain in allowed_domains):
                    continue
                exact_found = True

                source = item.get("source_url", url)
                if not result.get("source_url"):
                    result["source_url"] = source
                    result["source_host"] = host
                if not result.get("brand") and item.get("brand"):
                    result["brand"] = item.get("brand")
                if (not result.get("title")) and item.get("title"):
                    result["title"] = item.get("title")
                if item.get("image_candidates"):
                    current_candidates = list(result.get("image_candidates") or [])
                    seen = {str(x.get("url") if isinstance(x, dict) else x) for x in current_candidates}
                    for candidate in item.get("image_candidates") or []:
                        url_value = candidate.get("url") if isinstance(candidate, dict) else candidate
                        if url_value and url_value not in seen:
                            current_candidates.append(candidate)
                            seen.add(url_value)
                    result["image_candidates"] = current_candidates[:10]
                if item.get("images"):
                    current_images = list(result.get("images") or [])
                    for image in item.get("images") or []:
                        if image and image not in current_images:
                            current_images.append(image)
                    result["images"] = current_images[:10]
                    if not result.get("image_url") and current_images:
                        result["image_url"] = current_images[0]
                        result["image"] = current_images[0]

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
    if len(best_features) < 4:
        for feature in _feature_fallbacks(result["specs"]):
            if feature not in best_features:
                best_features.append(feature)
    result["features"] = best_features[:14]

    if _good_about(best_about):
        result["description"] = best_about
    else:
        # Create original Premier customer-facing copy from verified facts instead
        # of copying a retailer's long marketing paragraph verbatim.
        result["description"] = _original_product_description(result, model)
        field_sources["description"] = "Premier summary from verified product facts"
    result["about_product"] = result.get("description") or ""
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
    usable = bool(result.get("description")) and (
        len(result.get("specs") or {}) >= 3 or len(result.get("features") or []) >= 2
    )
    if exact_found and usable:
        result["status"] = "found"
        result["confidence"] = "high" if len(result.get("specs") or {}) >= 8 else "medium"
    elif exact_found:
        result["status"] = "review"
    else:
        result["status"] = "not_found"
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
