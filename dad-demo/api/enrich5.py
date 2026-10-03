from http.server import BaseHTTPRequestHandler
from concurrent.futures import ThreadPoolExecutor, as_completed
import base64
import html
import importlib.util
import json
import os
import re
import urllib.parse
import urllib.error
import ipaddress
import time
import sys

_here = os.path.dirname(__file__)
_spec = importlib.util.spec_from_file_location(
    "premier_enrich4", os.path.join(_here, "enrich4.py")
)
_base = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_base)

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from auth_guard import session_valid
from product_text import clean_product_title, clean_product_description
from premier_log import REQUEST_ID_HEADER, log, log_exception, new_request_id

RETAILERS = (
    "homedepot.com",
    "lowes.com",
    "bestbuy.com",
    "ajmadison.com",
    "appliancesconnection.com",
    "abt.com",
    "pcrichard.com",
    "build.com",
    "plessers.com",
    "warnersstellian.com",
    "designerappliances.com",
    "airportappliance.com",
    "us-appliance.com",
    "grandappliance.com",
    "appliancefactory.com",
    "brandsmartusa.com",
    "abcwarehouse.com",
    "applianceconnection.net",
    "ferguson.com",
    "wayfair.com",
)

EXTRA_BRANDS = {
    "speed queen": ("speedqueen.com",),
    "speedqueen": ("speedqueen.com",),
    "fisher & paykel": ("fisherpaykel.com",),
    "fisher paykel": ("fisherpaykel.com",),
    "thermador": ("thermador.com",),
    "viking": ("vikingrange.com",),
    "dacor": ("dacor.com",),
    "monogram": ("monogram.com",),
    "midea": ("midea.com",),
    "hisense": ("hisense-usa.com",),
    "insignia": ("insigniaproducts.com",),
    "kenmore": ("kenmore.com",),
    "summit": ("summitappliance.com",),
    "summit appliance": ("summitappliance.com",),
    "danby": ("danby.com",),
    "avanti": ("avantiproducts.com",),
    "beko": ("beko.com",),
    "blomberg": ("blombergappliances.com",),
    "smeg": ("smeg.com",),
    "bertazzoni": ("bertazzoni.com",),
    "thor": ("thorkitchen.com",),
    "zline": ("zlinekitchen.com",),
    "forno": ("forno.ca",),
    "cosmo": ("cosmoappliances.com",),
    "zephyr": ("zephyronline.com",),
    "sharp": ("sharpusa.com",),
    "hotpoint": ("geappliances.com",),
}

EXTRA_DOMAIN_BRAND = {
    "speedqueen.com": "Speed Queen",
    "fisherpaykel.com": "Fisher & Paykel",
    "thermador.com": "Thermador",
    "vikingrange.com": "Viking",
    "dacor.com": "Dacor",
    "monogram.com": "Monogram",
    "midea.com": "Midea",
    "hisense-usa.com": "Hisense",
    "insigniaproducts.com": "Insignia",
    "kenmore.com": "Kenmore",
    "summitappliance.com": "Summit",
    "danby.com": "Danby",
    "avantiproducts.com": "Avanti",
    "beko.com": "Beko",
    "blombergappliances.com": "Blomberg",
    "smeg.com": "SMEG",
    "bertazzoni.com": "Bertazzoni",
    "thorkitchen.com": "THOR Kitchen",
    "zlinekitchen.com": "ZLINE",
    "forno.ca": "Forno",
    "cosmoappliances.com": "Cosmo",
    "zephyronline.com": "Zephyr",
    "sharpusa.com": "Sharp",
}

# Extend the base resolver's brand vocabulary so manifest brand hints feed into
# direct manufacturer probing as well as general web discovery.
_base.BRANDS.update(EXTRA_BRANDS)
_base.DOMAIN_BRAND.update(EXTRA_DOMAIN_BRAND)

MANUFACTURER_DOMAINS = tuple(getattr(_base, "DOMAIN_BRAND", {}).keys())
TRUSTED_PRODUCT_DOMAINS = tuple(dict.fromkeys(RETAILERS + MANUFACTURER_DOMAINS))

BRAND_DISPLAY = {
    "ge profile": "GE Profile",
    "ge": "GE Appliances",
    "ge appliances": "GE Appliances",
    "cafe": "Café",
    "café": "Café",
    "jenn-air": "JennAir",
    "jennair": "JennAir",
    "speedqueen": "Speed Queen",
    "speed queen": "Speed Queen",
    "fisher paykel": "Fisher & Paykel",
    "fisher & paykel": "Fisher & Paykel",
    "thor": "THOR Kitchen",
}
BRAND_ROOT_ALIASES = {
    "ge profile": "ge",
    "ge appliances": "ge",
    "ge": "ge",
    "jenn air": "jennair",
    "jennair": "jennair",
    "fisher and paykel": "fisher paykel",
    "fisher paykel": "fisher paykel",
    "speed queen": "speed queen",
    "speedqueen": "speed queen",
    "thor kitchen": "thor",
    "thor": "thor",
}

BLOCKED_DISCOVERY_HOSTS = (
    "facebook.com", "instagram.com", "pinterest.com", "youtube.com",
    "tiktok.com", "reddit.com", "ebay.com", "amazon.com", "walmart.com",
    "bing.com", "google.com", "duckduckgo.com", "yahoo.com",
)

def _host_matches(host, domains):
    host = str(host or "").lower().split(":", 1)[0].rstrip(".")
    return any(host == domain or host.endswith("." + domain) for domain in domains)


def _brand_key(value):
    text = html.unescape(str(value or "")).lower()
    text = text.replace("&", " and ")
    text = re.sub(r"\bappliances?\b", " appliances ", text)
    text = re.sub(r"[^a-z0-9]+", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return BRAND_ROOT_ALIASES.get(text, text)


def _brands_compatible(left, right):
    if not left or not right:
        return True
    return _brand_key(left) == _brand_key(right)


def _brand_from_hint(hint):
    text = html.unescape(str(hint or "")).lower()
    # Longest brand token wins so "GE Profile" is not reduced to "GE".
    for token in sorted(getattr(_base, "BRANDS", {}), key=len, reverse=True):
        if re.search(r"\b" + re.escape(token) + r"\b", text, re.I):
            if token in BRAND_DISPLAY:
                return BRAND_DISPLAY[token]
            domains = getattr(_base, "BRANDS", {}).get(token) or ()
            for domain in domains:
                display = getattr(_base, "DOMAIN_BRAND", {}).get(domain)
                if display:
                    return display
            return token.title()
    return ""


def _known_brand_in_title(title):
    text = html.unescape(str(title or "")).lower()
    found = []
    for token in sorted(getattr(_base, "BRANDS", {}), key=len, reverse=True):
        if len(token) < 2:
            continue
        if re.search(r"\b" + re.escape(token) + r"\b", text, re.I):
            display = BRAND_DISPLAY.get(token, token.title())
            if not any(_brands_compatible(display, x) for x in found):
                found.append(display)
    return found


def _identity_score(item, expected_brand="", model=""):
    score = 0
    if item.get("_manufacturer"):
        score += 80
    elif item.get("_retailer"):
        score += 55
    elif item.get("_trusted_source"):
        score += 35
    if item.get("_match_strength") == "exact":
        score += 60
    source = str(item.get("title_source") or "")
    score += {
        "product-jsonld": 40,
        "h1": 24,
        "og:title": 20,
        "markdown-h1": 14,
        "twitter:title": 10,
        "reader-title": 4,
        "html-title": 0,
        "manifest": -5,
    }.get(source, 0)
    brand = str(item.get("brand") or "")
    if expected_brand and brand:
        score += 25 if _brands_compatible(expected_brand, brand) else -160
    if item.get("_identity_conflict"):
        score -= 200
    title = clean_product_title(item.get("title") or "")
    if model and _model_match_strength(model, title=title) == "exact":
        score += 12
    return score


def _is_public_web_url(url):
    try:
        parsed = urllib.parse.urlparse(str(url or ""))
        if parsed.scheme not in {"http", "https"}:
            return False
        host = (parsed.hostname or "").lower().rstrip(".")
        if not host or host == "localhost" or host.endswith(".local"):
            return False
        if _host_matches(host, BLOCKED_DISCOVERY_HOSTS):
            return False
        try:
            ip = ipaddress.ip_address(host)
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
                return False
        except ValueError:
            pass
        return "." in host
    except Exception:
        return False


def _transient_error(exc):
    if isinstance(exc, (TimeoutError, ConnectionError)):
        return True
    if isinstance(exc, urllib.error.HTTPError):
        return exc.code in {408, 425, 429, 500, 502, 503, 504}
    return "timeout" in str(exc).lower()


def _fetch_with_retry(url, timeout=4, max_bytes=900000, headers=None, attempts=2):
    last = None
    for attempt in range(max(1, attempts)):
        try:
            return _base.fetch(
                url,
                timeout=timeout,
                max_bytes=max_bytes,
                headers=headers,
            )
        except Exception as exc:
            last = exc
            if attempt + 1 >= attempts or not _transient_error(exc):
                raise
            time.sleep(0.15 * (attempt + 1))
    raise last


def _normalize_input_model(value):
    value = html.unescape(str(value or "")).upper().strip()
    value = re.sub(r"^(?:MODEL|MOD|SKU)\s*(?:#|NO\.?|NUMBER)?\s*[:#-]?\s*", "", value)
    value = re.sub(r"\s+", "", value)
    return value[:80]


def _compact_model(value):
    return re.sub(r"[^A-Z0-9]", "", str(value or "").upper())


def _model_variants(model):
    raw = _normalize_input_model(model)
    compact = _compact_model(raw)
    out = []
    for value in (raw, compact):
        if value and value not in out:
            out.append(value)

    # Appliance manufacturers often append a two-digit engineering/revision
    # code (00, 01, etc.). Search the base model too, but treat that as a
    # review-level match unless the full model is also present.
    if len(compact) >= 8 and re.search(r"0[0-9]$", compact):
        base = compact[:-2]
        if len(base) >= 6 and base not in out:
            out.append(base)
    return out


def _model_match_strength(model, url="", page="", title=""):
    variants = _model_variants(model)
    if not variants:
        return ""
    target = _compact_model(variants[0])
    haystack = _compact_model(" ".join((str(url or ""), str(title or ""), str(page or ""))))
    if target and target in haystack:
        return "exact"
    for variant in variants[1:]:
        compact = _compact_model(variant)
        if compact and len(compact) >= 6 and compact in haystack:
            return "revision"
    return ""


def _appliance_hint(hint):
    text = _clean(hint)
    match = re.search(
        r"refrigerator|fridge|freezer|range|oven|cooktop|dishwasher|"
        r"washer|washing machine|dryer|microwave|ice maker|hood|compactor",
        text,
        re.I,
    )
    return match.group(0) if match else "appliance"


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
            value = clean_product_description(raw, 700)
            if len(value) >= 35 and not BAD_PAGE.search(value):
                paragraphs.append(value)
            if sum(map(len, paragraphs)) >= 1200:
                break
        description = clean_product_description(" ".join(paragraphs), 1600)
        if len(description) >= 70:
            return description

    fallback = clean_product_description(fallback, 1600)
    if len(fallback) >= 70 and not BAD_PAGE.search(fallback):
        return fallback
    return ""


def _fetch_fast(url):
    try:
        page, ctype = _fetch_with_retry(
            url,
            timeout=3,
            max_bytes=1500000,
            attempts=1,
        )
        return page, ctype, "direct"
    except Exception as direct:
        headers = {"Accept": "text/plain"}
        key = os.getenv("JINA_API_KEY", "").strip()
        if key:
            headers["Authorization"] = f"Bearer {key}"
        try:
            page, ctype = _fetch_with_retry(
                "https://r.jina.ai/" + url,
                timeout=5,
                max_bytes=1500000,
                headers=headers,
                attempts=1,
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
    if not _is_public_web_url(url):
        return None

    host = urllib.parse.urlparse(url).netloc.lower().replace("www.", "")
    trusted = _host_matches(host, TRUSTED_PRODUCT_DOMAINS)

    # Unknown dealer pages are allowed into evaluation when they look like
    # product pages. They still cannot become a match unless the fetched page
    # itself contains the exact model and appliance/product signals.
    path = urllib.parse.urlparse(url).path.lower()
    product_like = bool(
        re.search(
            r"/p/|/pd/|/product|/products|/item|/shop|/catalog|/appliance|"
            r"refriger|washer|dryer|range|dishwasher|freezer|microwave|oven|cooktop",
            path,
        )
    )
    if not trusted and not (
        product_like or _model_match_strength(model, url) == "exact"
    ):
        return None

    page, _, via = _fetch_fast(url)
    item = _base.evaluate(url, page, (), via, model, hint)
    match_strength = (
        "exact"
        if item.get("exact")
        else _model_match_strength(model, url, page, item.get("title") or "")
    )
    if not match_strength:
        return None

    if not trusted:
        # An unrecognized dealer can only qualify on the full exact model.
        # Revision/base matches remain limited to known manufacturer/retailer
        # sources.
        if _model_match_strength(model, url, page, item.get("title") or "") != "exact":
            return None
        product = _base.product_jsonld(page) if "<script" in page.lower() else None
        human_text = _clean(page)[:8000]
        product_signal = bool(
            product
            or _base.APPLIANCE_WORDS.search(item.get("title") or "")
            or _base.APPLIANCE_WORDS.search(human_text)
        )
        if not product_signal:
            return None

    item["exact"] = match_strength == "exact"
    item["_match_strength"] = match_strength
    item["_trusted_source"] = trusted

    markdown_specs = _markdown_specs(page) if via == "reader" else {}
    item["specs"] = _merge_specs(
        item.get("specs") or {},
        markdown_specs,
    )
    item["features"] = _features_from_page(page, item.get("features") or [])
    structured_description = clean_product_description(item.get("description") or "", 1600)
    description = structured_description or _marketing_description(page, "")
    if description:
        item["description"] = description
    item["title"] = clean_product_title(item.get("title") or "")
    item["_page_source"] = via
    item["_retailer"] = _host_matches(host, RETAILERS)
    item["_manufacturer"] = _host_matches(host, MANUFACTURER_DOMAINS)

    expected_brand = _brand_from_hint(hint)
    candidate_brand = _clean(item.get("brand") or "")
    if expected_brand and candidate_brand and not _brands_compatible(expected_brand, candidate_brand):
        item["_identity_conflict"] = True
        # A retailer with a conflicting brand is not safe identity evidence.
        # Manufacturer conflicts are retained only for human review.
        if item["_retailer"] and not item["_manufacturer"]:
            return None

    title_brands = _known_brand_in_title(item.get("title") or "")
    if expected_brand and title_brands and not any(
        _brands_compatible(expected_brand, brand) for brand in title_brands
    ):
        item["_identity_conflict"] = True
        if item["_retailer"] and not item["_manufacturer"]:
            return None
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


def _run_search(engine, query, key=""):
    if engine == "jina":
        page, _ = _fetch_with_retry(
            "https://s.jina.ai/?" + urllib.parse.urlencode({"q": query}),
            timeout=4,
            max_bytes=900000,
            headers={"Authorization": f"Bearer {key}"},
            attempts=2,
        )
    elif engine == "bing":
        page, _ = _fetch_with_retry(
            "https://www.bing.com/search?"
            + urllib.parse.urlencode({"q": query, "count": "15"}),
            timeout=4,
            max_bytes=900000,
            attempts=2,
        )
    else:
        page, _ = _fetch_with_retry(
            "https://lite.duckduckgo.com/lite/?"
            + urllib.parse.urlencode({"q": query}),
            timeout=4,
            max_bytes=900000,
            attempts=2,
        )
    return _extract_search_urls(page)


def _search_retailer_urls(model, hint, force_deep=False):
    key = os.getenv("JINA_API_KEY", "").strip()
    diagnostics = []
    variants = _model_variants(model)
    primary = variants[0] if variants else model
    compact = _compact_model(primary)
    kind = _appliance_hint(hint)
    inferred_domains = list(_base.infer_domains(hint))
    retailer_filter = " OR ".join(f"site:{domain}" for domain in RETAILERS[:6])

    fast_queries = []
    if inferred_domains:
        fast_queries.append(
            f'"{primary}" (' + " OR ".join(f"site:{domain}" for domain in inferred_domains[:3]) + ")"
        )
    fast_queries.extend([
        f'"{primary}" {kind}',
        f'"{compact}" {kind} specifications',
    ])

    deep_queries = [
        f'{compact} {kind} model',
        f'"{primary}" appliance manufacturer',
        f'"{primary}" ({retailer_filter})',
    ]
    if len(variants) > 2:
        deep_queries.append(f'"{variants[-1]}" {kind} specifications')

    fast_queries = list(dict.fromkeys(q for q in fast_queries if q))[:3]
    deep_queries = [
        q for q in dict.fromkeys(q for q in deep_queries if q)
        if q not in fast_queries
    ][:4]

    def run_wave(queries, label):
        if not queries:
            return []
        tasks = []
        for index, query in enumerate(queries, 1):
            # When Jina search is available, use it plus Bing for the fast
            # wave. Without Jina, Bing + DDG give us independent discovery.
            engines = ("jina", "bing") if key else ("bing", "ddg")
            if label == "deep" and key:
                engines = ("jina", "bing", "ddg")
            for engine in engines:
                tasks.append((engine, index, query))

        found = []
        with ThreadPoolExecutor(max_workers=min(6, len(tasks)) or 1) as pool:
            futures = {
                pool.submit(_run_search, engine, query, key): (engine, index)
                for engine, index, query in tasks
            }
            for future in as_completed(futures):
                engine, index = futures[future]
                try:
                    urls = future.result()
                    diagnostics.append(
                        f"search:{engine}:{label}{index}:{len(urls)}"
                    )
                    found.extend(urls)
                except Exception as exc:
                    diagnostics.append(
                        f"search:{engine}:{label}{index}:{type(exc).__name__}"
                    )
        return found

    def select_candidates(found_urls):
        links = []
        open_discovery = 0
        for url in found_urls:
            url = _unwrap_search_url(url)
            if not _is_public_web_url(url):
                continue
            host = urllib.parse.urlparse(url).netloc.lower()
            path = urllib.parse.urlparse(url).path.lower()
            if re.search(r"/questions?/|/reviews?/|/search|searchpage|/cart|/account", path):
                continue

            trusted = _host_matches(host, TRUSTED_PRODUCT_DOMAINS)
            exact_in_url = _model_match_strength(model, url) == "exact"
            product_like = bool(
                re.search(
                    r"/p/|/pd/|product|appliance|refriger|washer|dryer|range|"
                    r"dishwasher|freezer|microwave|oven|cooktop",
                    path,
                )
            )
            if not trusted and not (exact_in_url or product_like):
                continue
            if not trusted:
                open_discovery += 1
            if url not in links:
                links.append(url)

        def rank(url):
            host = urllib.parse.urlparse(url).netloc.lower()
            path = urllib.parse.urlparse(url).path.lower()
            compact_url = _compact_model(url)
            model_in_url = any(
                _compact_model(v) in compact_url
                for v in variants
                if _compact_model(v)
            )
            product_like = bool(
                re.search(
                    r"/p/|/pd/|product|appliance|refriger|washer|dryer|range|"
                    r"dishwasher|freezer|microwave|oven|cooktop",
                    path,
                )
            )
            manufacturer = _host_matches(host, MANUFACTURER_DOMAINS)
            trusted = _host_matches(host, TRUSTED_PRODUCT_DOMAINS)
            return (
                0 if model_in_url else 1,
                0 if manufacturer else 1,
                0 if trusted else 1,
                0 if product_like else 1,
                host,
            )

        links.sort(key=rank)
        selected = []
        host_counts = {}
        for url in links:
            host = urllib.parse.urlparse(url).netloc.lower().replace("www.", "")
            if host_counts.get(host, 0) >= 2:
                continue
            selected.append(url)
            host_counts[host] = host_counts.get(host, 0) + 1
            if len(selected) >= 8:
                break
        return selected, links, open_discovery

    fast_found = run_wave(fast_queries, "fast")
    selected, links, open_discovery = select_candidates(fast_found)

    hosts = {
        urllib.parse.urlparse(url).netloc.lower().replace("www.", "")
        for url in selected
    }
    has_manufacturer = any(
        _host_matches(host, MANUFACTURER_DOMAINS) for host in hosts
    )

    # Easy models stop here. Only weak/empty discovery falls through to the
    # broader search wave.
    if force_deep or not (has_manufacturer or len(hosts) >= 2 or len(selected) >= 3):
        deep_found = run_wave(deep_queries, "deep")
        selected, links, open_discovery = select_candidates(
            fast_found + deep_found
        )
        diagnostics.append("mode:deep-forced" if force_deep else "mode:deep")
    else:
        diagnostics.append("mode:fast")

    diagnostics.append(f"candidates:{len(links)}")
    diagnostics.append(f"open:{open_discovery}")
    diagnostics.append(f"selected:{len(selected)}")
    return selected, diagnostics

def _fetch_retailers(urls, model, hint):
    selected = list(dict.fromkeys(urls))[:10]
    if not selected:
        return [], []

    items, diagnostics = [], []
    with ThreadPoolExecutor(max_workers=min(7, len(selected))) as pool:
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
                    diagnostics.append(
                        f"source:{host}:match:{item.get('_match_strength', 'exact')}:via:{item.get('_page_source', 'direct')}"
                    )
                else:
                    diagnostics.append(f"source:{host}:miss")
            except Exception as exc:
                diagnostics.append(f"source:{host}:{type(exc).__name__}")
    return items, diagnostics

def _manufacturer_fallback(model, hint):
    diagnostics = []
    candidates = []
    domains = _base.infer_domains(hint)

    for variant in _model_variants(model)[:3]:
        urls, variant_domains = _base.manufacturer_urls(variant, hint)
        for domain in variant_domains:
            if domain not in domains:
                domains.append(domain)
        for url in urls:
            if url not in candidates:
                candidates.append(url)

    selected = candidates[:4]
    if not selected:
        return None, diagnostics

    def probe(url):
        page, _, via = _fetch_fast(url)
        item = _base.evaluate(url, page, domains, via, model, hint)
        match_strength = (
            "exact"
            if item.get("exact")
            else _model_match_strength(
                model, url, page, item.get("title") or ""
            )
        )
        if not match_strength:
            return None, "miss"

        safe_specs = {}
        for key, value in (item.get("specs") or {}).items():
            if _keep_spec(key, value):
                safe_specs[_clean(key)] = _clean(value)
        item["specs"] = safe_specs
        item["features"] = [
            x
            for x in (_clean_feature(v) for v in item.get("features") or [])
            if x
        ][:10]
        item["title"] = clean_product_title(item.get("title") or "")
        item["description"] = clean_product_description(item.get("description") or "", 1600)
        item["_retailer"] = False
        item["_manufacturer"] = True
        item["_trusted_source"] = True
        item["_match_strength"] = match_strength
        item["_page_source"] = via
        item["exact"] = match_strength == "exact"
        expected_brand = _brand_from_hint(hint)
        candidate_brand = _clean(item.get("brand") or "")
        if expected_brand and candidate_brand and not _brands_compatible(expected_brand, candidate_brand):
            item["_identity_conflict"] = True
        return item, f"{match_strength}:via:{via}"

    matches = []
    with ThreadPoolExecutor(max_workers=min(4, len(selected))) as pool:
        futures = {pool.submit(probe, url): url for url in selected}
        for future in as_completed(futures):
            url = futures[future]
            host = urllib.parse.urlparse(url).netloc
            try:
                item, status = future.result()
                diagnostics.append(f"manufacturer:{host}:{status}")
                if item:
                    matches.append(item)
            except Exception as exc:
                diagnostics.append(
                    f"manufacturer:{host}:{type(exc).__name__}"
                )

    if not matches:
        return None, diagnostics

    matches.sort(
        key=lambda item: (
            0 if item.get("_match_strength") == "exact" else 1,
            -len(item.get("specs") or {}),
            -len(item.get("features") or []),
        )
    )
    return matches[0], diagnostics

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


def _research_provider_usage(items, diagnostics):
    diagnostics = [str(value) for value in (diagnostics or [])]
    jina_search = any(value.startswith("search:jina:") for value in diagnostics)
    jina_search_success = any(
        re.match(r"^search:jina:[^:]+:\d+$", value)
        for value in diagnostics
    )
    jina_reader = any(
        str((item or {}).get("_page_source") or (item or {}).get("via") or "") == "reader"
        for item in (items or [])
        if isinstance(item, dict)
    )
    return {
        "jina_key_configured": bool(os.getenv("JINA_API_KEY", "").strip()),
        "jina_search": jina_search,
        "jina_search_success": jina_search_success,
        "jina_reader": jina_reader,
    }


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
            "research_providers": _research_provider_usage([], diagnostics),
            "diagnostic": "; ".join(diagnostics)[:1000],
        }

    expected_brand = _brand_from_hint(hint)
    identity_items = sorted(
        items,
        key=lambda item: _identity_score(item, expected_brand, model),
        reverse=True,
    )
    best = identity_items[0]

    specs = {}
    features = []
    description_candidates = []
    sources = []
    image_map = {}

    for item in items:
        specs = _merge_specs(specs, item.get("specs") or {})
        for feature in item.get("features") or []:
            feature = _clean_feature(feature)
            if feature and feature not in features:
                features.append(feature)

        description = clean_product_description(item.get("description") or "", 1600)
        if len(description) >= 70 and not BAD_PAGE.search(description):
            desc_score = 0
            if item.get("_manufacturer"):
                desc_score += 100
            elif item.get("_retailer"):
                desc_score += 35
            elif item.get("_trusted_source"):
                desc_score += 20
            if item.get("_match_strength") == "exact":
                desc_score += 30
            desc_score += {
                "product-jsonld": 35,
                "og:description": 18,
                "meta:description": 12,
            }.get(str(item.get("description_source") or ""), 4)
            # Length helps only as a tiebreaker. It must not let noisy retailer
            # prose beat a concise manufacturer description.
            desc_score += min(len(description), 900) / 900
            description_candidates.append((desc_score, description, item))

        source = item.get("source_url") or ""
        if source and source not in sources:
            sources.append(source)

        for raw_candidate in item.get("image_candidates") or []:
            candidate = dict(raw_candidate) if isinstance(raw_candidate, dict) else {"url": raw_candidate}
            url = str(candidate.get("url") or "").strip()
            if not url:
                continue
            try:
                base_score = float(candidate.get("score") or 0)
            except (TypeError, ValueError):
                base_score = 0
            reason = str(candidate.get("reason") or "")
            source_bonus = 50 if item.get("_manufacturer") else 15 if item.get("_retailer") else 8 if item.get("_trusted_source") else 0
            if item.get("_match_strength") == "exact":
                source_bonus += 30
            if item.get("_identity_conflict"):
                source_bonus -= 220
            source_bonus += {"product-jsonld": 25, "model-img-tag": 20, "model-url": 15, "og-image": -25, "twitter-image": -30}.get(reason, 0)
            combined = base_score + source_bonus
            auto_select = bool(
                candidate.get("auto_select") is True
                and item.get("_match_strength") == "exact"
                and item.get("_trusted_source", True)
                and not item.get("_identity_conflict")
            )
            row = {
                **candidate,
                "url": url,
                "score": combined,
                "reason": reason,
                "source_url": item.get("source_url") or "",
                "source_host": item.get("source_host") or "",
                "source_kind": "manufacturer" if item.get("_manufacturer") else "retailer" if item.get("_retailer") else "trusted" if item.get("_trusted_source") else "other",
                "auto_select": auto_select,
            }
            existing = image_map.get(url)
            if existing is None or combined > float(existing.get("score") or 0):
                image_map[url] = row

    image_candidates = sorted(
        image_map.values(),
        key=lambda candidate: float(candidate.get("score") or 0),
        reverse=True,
    )[:10]
    images = [candidate["url"] for candidate in image_candidates]

    if len(features) < 4:
        for feature in _fallback_features(specs):
            if feature not in features:
                features.append(feature)

    title = clean_product_title(best.get("title") or "")
    manufacturer_exact = next(
        (
            item for item in identity_items
            if item.get("_manufacturer")
            and item.get("_match_strength") == "exact"
            and not item.get("_identity_conflict")
        ),
        None,
    )
    if manufacturer_exact and manufacturer_exact is not best:
        manufacturer_title = clean_product_title(manufacturer_exact.get("title") or "")
        if manufacturer_title:
            title = manufacturer_title
            best = manufacturer_exact

    brand = ""
    if manufacturer_exact and manufacturer_exact.get("brand"):
        brand = _clean(manufacturer_exact.get("brand"))
    elif expected_brand:
        brand = expected_brand
    else:
        # Without a manifest brand, use the strongest exact trusted identity
        # source rather than whichever retailer happened to have more specs.
        for item in identity_items:
            candidate = _clean(item.get("brand") or "")
            if candidate and item.get("_match_strength") == "exact" and not item.get("_identity_conflict"):
                brand = candidate
                break

    title_brands = _known_brand_in_title(title)
    title_brand_conflict = bool(
        brand and title_brands
        and not any(_brands_compatible(brand, candidate) for candidate in title_brands)
    )
    identity_conflict = title_brand_conflict or bool(
        manufacturer_exact.get("_identity_conflict")
        if manufacturer_exact
        else any(
            item.get("_identity_conflict")
            for item in items
            if item.get("_match_strength") == "exact"
        )
    )

    if description_candidates:
        description_candidates.sort(key=lambda row: row[0], reverse=True)
        description = description_candidates[0][1]
        description_source_url = description_candidates[0][2].get("source_url") or ""
    else:
        description = _premier_description(title, specs, features)
        description_source_url = ""

    description = clean_product_description(description, 1600)
    if not description:
        description = clean_product_description(
            _premier_description(title, specs, features),
            1600,
        )

    height = _dimension_value(specs, "Height")
    width = _dimension_value(specs, "Width")
    depth = _dimension_value(specs, "Depth")

    image_url = next(
        (
            candidate.get("url") or ""
            for candidate in image_candidates
            if candidate.get("auto_select") is True
        ),
        "",
    )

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

    match_strengths = [item.get("_match_strength", "exact") for item in items]
    exact_match = any(strength == "exact" for strength in match_strengths)
    trusted_exact = any(
        item.get("_match_strength", "exact") == "exact"
        and item.get("_trusted_source", True)
        and not item.get("_identity_conflict")
        for item in items
    )
    safe_identity = bool(trusted_exact and not identity_conflict and title)
    status = "found" if safe_identity else "review"

    if identity_conflict:
        diagnostics.append("identity:brand-conflict")
    if expected_brand:
        diagnostics.append(f"identity:expected-brand:{_brand_key(expected_brand)}")

    return {
        "status": status,
        "model": model,
        "confidence": (
            "high" if safe_identity and enough_details and manufacturer_exact
            else "high" if safe_identity and enough_details and len(retailers) >= 2
            else "medium" if safe_identity
            else "low"
        ),
        "match_strength": "exact" if exact_match else "revision",
        "title": title,
        "title_source": best.get("title_source") or "",
        "description": description,
        "description_source": (
            "generated"
            if not description_source_url
            else description_candidates[0][2].get("description_source") or "page"
        ),
        "description_source_url": description_source_url,
        "about_product": description,
        "brand": brand,
        "brand_source": (
            "manufacturer"
            if manufacturer_exact and brand
            else "manifest"
            if expected_brand and brand
            else best.get("brand_source") or "source"
        ),
        "identity_conflict": identity_conflict,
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
        "research_providers": _research_provider_usage(items, diagnostics),
        "missing_fields": missing,
        "details_complete": not missing,
        "diagnostic": "; ".join(diagnostics)[:1000],
    }

def _url_evidence_result(model, hint, urls, diagnostics):
    for url in urls:
        match_strength = _model_match_strength(model, url)
        if not match_strength:
            continue
        host = urllib.parse.urlparse(url).netloc.lower().replace("www.", "")
        brand = ""
        for domain, name in getattr(_base, "DOMAIN_BRAND", {}).items():
            if host == domain or host.endswith("." + domain):
                brand = name
                break
        title = clean_product_title(_clean(hint))
        if len(title) > 180:
            title = title[:180]
        return {
            "status": "review",
            "model": model,
            "confidence": "low",
            "match_strength": match_strength,
            "title": title or f"Appliance {model}",
            "description": "",
            "about_product": "",
            "brand": brand,
            "features": [],
            "specs": {},
            "dimensions": {"height": "", "width": "", "depth": ""},
            "images": [],
            "image_candidates": [],
            "image_url": "",
            "image": "",
            "source_url": url,
            "source_host": host,
            "detail_sources": [url],
            "research_providers": _research_provider_usage([], diagnostics),
            "missing_fields": ["details"],
            "details_complete": False,
            "lookup_reason": "Exact model URL found, but the source page could not be read reliably.",
            "diagnostic": "; ".join(diagnostics + [f"url-evidence:{host}:{match_strength}"])[:1000],
        }
    return None


def resolve(model, hint):
    # Manufacturer probing and the fast discovery wave can run together.
    with ThreadPoolExecutor(max_workers=2) as pool:
        search_future = pool.submit(_search_retailer_urls, model, hint)
        manufacturer_future = pool.submit(_manufacturer_fallback, model, hint)
        retailer_urls, diagnostics = search_future.result()
        manufacturer, manufacturer_diag = manufacturer_future.result()

    retailers, retailer_diag = _fetch_retailers(retailer_urls, model, hint)
    diagnostics.extend(retailer_diag)
    diagnostics.extend(manufacturer_diag)

    # A fast search can find plausible URLs that later turn out to be blocked,
    # redirected, or the wrong sibling model. In that case, do not convert
    # "search results existed" into "product not found" — run the broader wave
    # and evaluate fresh sources.
    fast_only = "mode:fast" in diagnostics
    if not retailers and not manufacturer and fast_only:
        diagnostics.append("fallback:deep-after-fast-miss")
        deep_urls, deep_diag = _search_retailer_urls(
            model,
            hint,
            force_deep=True,
        )
        diagnostics.extend(deep_diag)
        fresh_urls = [
            url for url in deep_urls
            if url not in set(retailer_urls)
        ]
        if not fresh_urls:
            fresh_urls = deep_urls
        deep_retailers, deep_retailer_diag = _fetch_retailers(
            fresh_urls,
            model,
            hint,
        )
        diagnostics.extend(deep_retailer_diag)
        retailers.extend(deep_retailers)
        retailer_urls = list(dict.fromkeys(retailer_urls + deep_urls))

    result = _aggregate(
        model,
        hint,
        retailers,
        manufacturer,
        diagnostics,
    )
    if result.get("status") == "not_found":
        evidence = _url_evidence_result(model, hint, retailer_urls, diagnostics)
        if evidence:
            return evidence
    return result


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
            return self._json(
                401,
                {
                    "status": "error",
                    "authenticated": False,
                    "error": "Sign in to Premier Intake before researching products.",
                    "features": [],
                    "specs": {},
                    "images": [],
                    "image_candidates": [],
                },
            )
        data = {}
        try:
            length = int(self.headers.get("content-length", "0"))
            data = json.loads(self.rfile.read(length) or b"{}")
            if not isinstance(data, dict):
                data = {}
            model = _normalize_input_model(data.get("model"))
            hint = " ".join(
                str(data.get(k) or "")
                for k in ("brand", "item", "description", "hint")
            )[:700]
            if not model:
                return self._json(400, {"error": "model is required"})
            started = time.monotonic()
            result = resolve(model, hint)
            log(
                "enrich.resolve",
                request_id=self._request_id(),
                model=model,
                status=result.get("status"),
                confidence=result.get("confidence"),
                ms=int((time.monotonic() - started) * 1000),
            )
            return self._json(200, result)
        except Exception as exc:
            log_exception("enrich.resolve", exc, self._request_id(), model=str(data.get("model") or "")[:80])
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
