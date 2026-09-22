import re
import urllib.parse


CONDITION_TAXONOMY = {
    "new": {
        "label": "New Appliance",
        "names": ("New Appliance", "New Appliances"),
        "slugs": ("new-appliance", "new-appliances"),
    },
    "used": {
        "label": "Used Appliance",
        "names": ("Used Appliance", "Used Appliances"),
        "slugs": ("used-appliance", "used-appliances"),
    },
    "scratch": {
        "label": "Scratch & Dent",
        "names": (
            "Scratch & Dent",
            "Scratch & Dent Appliances",
            "Scratch and Dent",
            "Scratch and Dent Appliances",
        ),
        "slugs": (
            "scratch-and-dent",
            "scratch-and-dent-appliances",
            "scratch-dent",
            "scratch-dent-appliances",
        ),
    },
}

_GENERIC_APPLIANCE_NAMES = {"", "appliance", "appliances", "product", "products"}


def clean_category_name(value):
    return re.sub(r"\s+", " ", str(value or "").strip())


def slugify_category_name(value):
    text = clean_category_name(value).lower()
    text = text.replace("&", " and ")
    text = re.sub(r"[^a-z0-9]+", "-", text).strip("-")
    return text[:200]


def normalize_condition(value):
    text = clean_category_name(value).lower()
    if not text:
        return "new"
    if "scratch" in text or "dent" in text:
        return "scratch"
    if text.startswith("used"):
        return "used"
    return "new"


def condition_label(value):
    return CONDITION_TAXONOMY[normalize_condition(value)]["label"]


def condition_category(category):
    name = clean_category_name((category or {}).get("name")).lower()
    slug = clean_category_name((category or {}).get("slug")).lower()
    for config in CONDITION_TAXONOMY.values():
        if name in {item.lower() for item in config["names"]}:
            return True
        if slug in {item.lower() for item in config["slugs"]}:
            return True
    return False


def appliance_name_variants(value):
    name = clean_category_name(value)
    if not name or name.lower() in _GENERIC_APPLIANCE_NAMES:
        return []
    rows = [name]
    lower = name.lower()
    if lower.endswith("ies") and len(name) > 3:
        rows.append(name[:-3] + "y")
    elif lower.endswith("s") and not lower.endswith("ss") and len(name) > 2:
        rows.append(name[:-1])
    else:
        if lower.endswith("y") and len(name) > 1:
            rows.append(name[:-1] + "ies")
        else:
            rows.append(name + "s")
    seen = set()
    return [
        row
        for row in rows
        if row and not (row.lower() in seen or seen.add(row.lower()))
    ]


def _exact_category(rows, names=(), slugs=()):
    name_set = {clean_category_name(value).lower() for value in names if clean_category_name(value)}
    slug_set = {clean_category_name(value).lower() for value in slugs if clean_category_name(value)}
    for row in rows or []:
        if not isinstance(row, dict):
            continue
        name = clean_category_name(row.get("name")).lower()
        slug = clean_category_name(row.get("slug")).lower()
        if (name and name in name_set) or (slug and slug in slug_set):
            return row
    return None


def find_category(categories_url, headers, request_json, names=(), slugs=()):
    names = tuple(clean_category_name(value) for value in names if clean_category_name(value))
    slugs = tuple(clean_category_name(value).lower() for value in slugs if clean_category_name(value))
    for slug in slugs:
        url = categories_url + "?" + urllib.parse.urlencode({"slug": slug, "per_page": 100})
        rows = request_json(url, headers, method="GET", timeout=8) or []
        found = _exact_category(rows, names, slugs)
        if found:
            return found
    for name in names:
        url = categories_url + "?" + urllib.parse.urlencode({"search": name, "per_page": 100})
        rows = request_json(url, headers, method="GET", timeout=8) or []
        found = _exact_category(rows, names, slugs)
        if found:
            return found
    return None


def resolve_or_create_category(
    categories_url,
    headers,
    request_json,
    preferred_name,
    aliases=(),
    slugs=(),
):
    preferred_name = clean_category_name(preferred_name)
    names = tuple(dict.fromkeys([preferred_name, *[clean_category_name(v) for v in aliases if clean_category_name(v)]]))
    slug_candidates = tuple(
        dict.fromkeys(
            [
                *[clean_category_name(value).lower() for value in slugs if clean_category_name(value)],
                *[slugify_category_name(value) for value in names if slugify_category_name(value)],
            ]
        )
    )
    found = find_category(categories_url, headers, request_json, names=names, slugs=slug_candidates)
    if found:
        return found
    if not preferred_name:
        return None
    payload = {"name": preferred_name}
    preferred_slug = slugify_category_name(preferred_name)
    if preferred_slug:
        payload["slug"] = preferred_slug
    created = request_json(
        categories_url,
        headers,
        method="POST",
        payload=payload,
        timeout=12,
    )
    if not isinstance(created, dict) or not created.get("id"):
        raise RuntimeError(f'WooCommerce category "{preferred_name}" could not be resolved.')
    return created


def taxonomy_categories(
    categories_url,
    headers,
    request_json,
    condition="new",
    brand="",
    appliance_category="",
):
    rows = []
    # Premier Ops currently publishes every managed appliance as new inventory.
    # Keep the parameter for backwards-compatible callers, but do not let stale
    # condition state route products into Used or Scratch & Dent.
    config = CONDITION_TAXONOMY["new"]
    condition_row = resolve_or_create_category(
        categories_url,
        headers,
        request_json,
        config["label"],
        aliases=config["names"],
        slugs=config["slugs"],
    )
    if condition_row:
        rows.append(condition_row)

    brand = clean_category_name(brand)
    if brand:
        brand_row = resolve_or_create_category(
            categories_url,
            headers,
            request_json,
            brand,
            aliases=(brand,),
        )
        if brand_row:
            rows.append(brand_row)

    appliance_category = clean_category_name(appliance_category)
    variants = appliance_name_variants(appliance_category)
    if variants:
        appliance_row = resolve_or_create_category(
            categories_url,
            headers,
            request_json,
            variants[0],
            aliases=tuple(variants),
        )
        if appliance_row:
            rows.append(appliance_row)

    deduped = []
    seen = set()
    for row in rows:
        category_id = int((row or {}).get("id") or 0)
        if category_id and category_id not in seen:
            deduped.append(row)
            seen.add(category_id)
    return deduped


def taxonomy_payload(*args, **kwargs):
    return [{"id": int(row["id"])} for row in taxonomy_categories(*args, **kwargs)]


def _attribute_value(product, wanted):
    wanted = clean_category_name(wanted).lower()
    for attribute in (product or {}).get("attributes") or []:
        if clean_category_name((attribute or {}).get("name")).lower() != wanted:
            continue
        options = (attribute or {}).get("options") or []
        if options:
            return clean_category_name(options[0])
    return ""


def _meta_value(product, key):
    for row in (product or {}).get("meta_data") or []:
        if str((row or {}).get("key") or "") == key:
            return clean_category_name((row or {}).get("value"))
    return ""


def infer_product_taxonomy(product):
    categories = (product or {}).get("categories") or []
    condition = _meta_value(product, "_premier_listing_condition")
    if not condition:
        for category in categories:
            if condition_category(category):
                condition = (category or {}).get("name") or (category or {}).get("slug") or ""
                break

    brand = _meta_value(product, "_premier_researched_brand") or _attribute_value(product, "Brand")
    appliance_category = _attribute_value(product, "Appliance Type")
    return {
        "condition": "new",
        "brand": clean_category_name(brand),
        "appliance_category": clean_category_name(appliance_category),
    }


def merge_taxonomy_attributes(existing, brand="", appliance_category=""):
    brand = clean_category_name(brand)
    appliance_category = clean_category_name(appliance_category)
    rows = []
    for attribute in (existing or {}).get("attributes") or []:
        name = clean_category_name((attribute or {}).get("name")).lower()
        if name in {"brand", "appliance type"}:
            continue
        row = dict(attribute)
        if row.get("id"):
            rows.append({"id": int(row["id"]), "options": list(row.get("options") or [])})
        elif row.get("name"):
            rows.append({
                "name": row["name"],
                "visible": bool(row.get("visible", True)),
                "variation": bool(row.get("variation", False)),
                "options": list(row.get("options") or []),
            })
    if brand:
        rows.append({"name": "Brand", "visible": True, "variation": False, "options": [brand]})
    if appliance_category:
        rows.append({"name": "Appliance Type", "visible": True, "variation": False, "options": [appliance_category]})
    return rows
