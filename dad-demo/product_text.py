import html
import re

# Retailers frequently append their own brand/site name to scraped product
# titles. These names should never become part of Premier's customer-facing
# WooCommerce title.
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

_SUFFIX_RE = re.compile(
    r"(?:\s*(?:\||[-–—]|•|:)\s*|\s+)(?:at\s+)?(?:"
    + "|".join(re.escape(name) for name in sorted(_RETAILER_SUFFIXES, key=len, reverse=True))
    + r")\s*$",
    re.I,
)
_DOMAIN_RE = re.compile(
    r"(?:\s*(?:\||[-–—]|•|:)\s*|\s+)(?:www\.)?(?:"
    + "|".join(re.escape(domain) for domain in _RETAILER_DOMAINS)
    + r")\s*$",
    re.I,
)


def clean_product_title(value, max_length=240):
    """Return a customer-facing product title with retailer SEO tails removed."""
    title = html.unescape(str(value or ""))
    title = re.sub(r"<[^>]+>", " ", title)
    title = re.sub(r"\s+", " ", title).strip()

    if not title:
        return ""

    previous = None
    while title and title != previous:
        previous = title
        title = _SUFFIX_RE.sub("", title).strip()
        title = _DOMAIN_RE.sub("", title).strip()
        title = re.sub(r"\s*(?:\||[-–—]|•|:)\s*$", "", title).strip()

    # Do not let page-title cruft create an absurd WooCommerce name.
    if max_length and len(title) > max_length:
        title = title[:max_length].rstrip(" -–—|•:")

    return title
