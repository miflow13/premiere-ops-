import html
import re

# Retailers frequently append/prepend their own brand/site name to scraped
# product titles. These names should never become part of Premier's
# customer-facing WooCommerce title.
_RETAILER_SUFFIXES = (
    "Plesser's Appliances",
    "Plessers Appliances",
    "Plesser's",
    "Plessers",
    "AJ Madison",
    "A.J. Madison",
    "Appliances Connection",
    "Appliance Connection",
    "Abt Electronics",
    "Abt",
    "P.C. Richard & Son",
    "PC Richard & Son",
    "P.C. Richard",
    "PC Richard",
    "The Home Depot",
    "Home Depot",
    "Lowe's",
    "Lowes",
    "Best Buy",
    "Warners' Stellian",
    "Warners Stellian",
    "Designer Appliances",
    "Airport Home Appliance",
    "Airport Appliance",
    "U.S. Appliance",
    "US Appliance",
    "Grand Appliance & TV",
    "Grand Appliance and TV",
    "Grand Appliance",
    "Appliance Factory",
    "BrandsMart USA",
    "ABC Warehouse",
    "Build.com",
    "Ferguson",
    "Wayfair",
    "Consumer Reports",
)

_RETAILER_DOMAINS = (
    "plessers.com",
    "ajmadison.com",
    "appliancesconnection.com",
    "applianceconnection.net",
    "abt.com",
    "pcrichard.com",
    "homedepot.com",
    "lowes.com",
    "bestbuy.com",
    "warnersstellian.com",
    "designerappliances.com",
    "airportappliance.com",
    "us-appliance.com",
    "grandappliance.com",
    "appliancefactory.com",
    "brandsmartusa.com",
    "abcwarehouse.com",
    "build.com",
    "ferguson.com",
    "wayfair.com",
)

_RETAILER_ALT = "|".join(
    re.escape(name) for name in sorted(_RETAILER_SUFFIXES, key=len, reverse=True)
)
_DOMAIN_ALT = "|".join(re.escape(domain) for domain in _RETAILER_DOMAINS)

_SUFFIX_RE = re.compile(
    rf"(?:\s*(?:\||[-–—]|•|:)\s*|\s+)(?:at\s+|from\s+)?(?:{_RETAILER_ALT})\s*$",
    re.I,
)
_PREFIX_RE = re.compile(
    rf"^(?:{_RETAILER_ALT})\s*(?:\||[-–—]|•|:)\s*",
    re.I,
)
_DOMAIN_RE = re.compile(
    rf"(?:\s*(?:\||[-–—]|•|:)\s*|\s+)(?:www\.)?(?:{_DOMAIN_ALT})\s*$",
    re.I,
)
_SEO_TAIL_RE = re.compile(
    r"\s*(?:\||[-–—]|•|:)\s*(?:"
    r"shop(?:\s+online)?|buy(?:\s+online)?|best price|sale|"
    r"free shipping|free delivery|appliance deals?|product page"
    r")\s*$",
    re.I,
)
_EDITORIAL_TAIL_RE = re.compile(
    r"\s+(?:product\s+)?(?:review|reviews|ratings?|test results?)\s*$",
    re.I,
)

_DESCRIPTION_NOISE = re.compile(
    r"\b(?:"
    r"add to cart|add to wishlist|buy now|shop now|shop all|"
    r"free shipping|free delivery|same[- ]day delivery|"
    r"financing available|monthly payments?|apply for financing|"
    r"price match|lowest price|special financing|"
    r"sign in|sign up|create an account|my account|"
    r"contact us|find a store|store locator|live chat|"
    r"read reviews?|write a review|customer reviews?|"
    r"privacy policy|cookie policy|terms (?:of|and) conditions|"
    r"copyright|all rights reserved|"
    r"proceed to checkout|order status|"
    r"advertisement|sponsored"
    r")\b",
    re.I,
)
_DESCRIPTION_URL = re.compile(r"(?:https?://|www\.|\b[A-Z0-9.-]+\.(?:com|net|org)\b)", re.I)
_DESCRIPTION_EDITORIAL_NOISE = re.compile(
    r"\b(?:consumer reports?|cr(?:'|’)?s\s+suggested|review score|test score|"
    r"predicted reliability|owner satisfaction|lab(?:oratory)? test)\b",
    re.I,
)


def _plain_text(value):
    text = html.unescape(str(value or ""))
    text = re.sub(r"<script[\s\S]*?</script>|<style[\s\S]*?</style>", " ", text, flags=re.I)
    text = re.sub(r"!\[[^\]]*\]\([^\)]+\)", " ", text)
    text = re.sub(r"\[([^\]]+)\]\([^\)]+\)", r"\1", text)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text)
    return text.strip(" \t\r\n|-–—•:")


def clean_product_title(value, max_length=240):
    """Return a customer-facing title with retailer/SEO page cruft removed."""
    title = _plain_text(value)
    if not title:
        return ""

    previous = None
    while title and title != previous:
        previous = title
        title = _PREFIX_RE.sub("", title).strip()
        title = _SUFFIX_RE.sub("", title).strip()
        title = _DOMAIN_RE.sub("", title).strip()
        title = _SEO_TAIL_RE.sub("", title).strip()
        title = _EDITORIAL_TAIL_RE.sub("", title).strip()
        title = re.sub(r"\s*(?:\||[-–—]|•|:)\s*$", "", title).strip()

    # Collapse accidental duplicate title halves such as
    # "Whirlpool WRT... | Whirlpool WRT..." after scraper normalization.
    parts = [
        part.strip()
        for part in re.split(r"\s+(?:\||[-–—]|•)\s+", title)
        if part.strip()
    ]
    if len(parts) == 2 and parts[0].lower() == parts[1].lower():
        title = parts[0]

    if max_length and len(title) > max_length:
        title = title[:max_length].rstrip(" -–—|•:")
    return title


def clean_product_description(value, max_length=1600):
    """Keep product-specific prose and discard common commerce/page boilerplate."""
    text = _plain_text(value)
    if not text:
        return ""

    # Preserve sentence-shaped product copy while dropping obvious navigation,
    # advertising, retailer and transactional fragments.
    pieces = [p for p in re.split(r"(?<=[.!?])\s+|\s*[|•]\s*", text) if p.strip()]

    # Review/test sites often expose a specification table as flattened prose,
    # e.g. "Total usable capacity: ... Fridge usable capacity: ...". That is
    # useful evidence for specs, but it is not a customer-facing description.
    structured = [
        p for p in pieces
        if re.match(r"^[A-Za-z][A-Za-z0-9 /&()'’.-]{2,55}:\s*\S+", p.strip())
    ]
    if len(structured) >= 3 and len(structured) * 2 >= len(pieces):
        return ""

    kept = []
    seen = set()
    for piece in pieces:
        piece = re.sub(r"\s+", " ", piece).strip(" -–—|•:")
        if len(piece) < 18:
            continue
        if (
            _DESCRIPTION_NOISE.search(piece)
            or _DESCRIPTION_URL.search(piece)
            or _DESCRIPTION_EDITORIAL_NOISE.search(piece)
        ):
            continue

        # Retailer names in a description are usually attribution/SEO copy,
        # not a product feature. Drop the fragment rather than publishing it.
        if any(re.search(r"\b" + re.escape(name) + r"\b", piece, re.I) for name in _RETAILER_SUFFIXES):
            continue

        key = re.sub(r"[^a-z0-9]+", " ", piece.lower()).strip()
        if not key or key in seen:
            continue
        seen.add(key)
        kept.append(piece)
        if sum(len(x) for x in kept) >= max_length:
            break

    result = " ".join(kept).strip()
    if len(result) > max_length:
        result = result[:max_length].rsplit(" ", 1)[0].rstrip(" ,;:-")
    return result
