import os
import sys
import unittest
import urllib.parse
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import handler_harness as harness

woo = harness.load_api_module("premier_woo_repair_test", "woo.py")

PRODUCTS = "https://store.test/wp-json/wc/v3/products"
NEW_CAT = {"id": 11, "name": "New Appliances", "slug": "new-appliances"}
BRAND_CAT = {"id": 22, "name": "Whirlpool", "slug": "whirlpool"}
TYPE_CAT = {"id": 33, "name": "Refrigerator", "slug": "refrigerator"}


def managed_product(product_id, categories):
    return {
        "id": product_id,
        "sku": f"SKU{product_id}",
        "categories": categories,
        "attributes": [
            {"name": "Brand", "options": ["Whirlpool"]},
            {"name": "Appliance Type", "options": ["Refrigerator"]},
        ],
        "meta_data": [{"key": "_premier_intake_managed", "value": "1"}],
    }


class FakeWoo:
    def __init__(self, products):
        self.products = products
        self.get_urls = []
        self.puts = []

    def __call__(self, url, headers, method="GET", payload=None, timeout=15):
        if method == "PUT":
            self.puts.append((url, payload))
            return {"id": int(url.rsplit("/", 1)[1])}
        if method == "POST":
            raise AssertionError(f"unexpected category create: {payload}")
        self.get_urls.append(url)
        parsed = urllib.parse.urlparse(url)
        query = urllib.parse.parse_qs(parsed.query)
        if parsed.path.endswith("/categories"):
            slug = (query.get("slug") or [""])[0]
            return {
                "new-appliance": [NEW_CAT],
                "new-appliances": [NEW_CAT],
                "whirlpool": [BRAND_CAT],
                "refrigerator": [TYPE_CAT],
            }.get(slug, [])
        page = int((query.get("page") or ["1"])[0])
        return self.products if page == 1 else []


class CategoryRepairTests(unittest.TestCase):
    def test_category_lookups_are_cached_per_run_and_matching_products_are_untouched(self):
        correct = [NEW_CAT, BRAND_CAT, TYPE_CAT]
        fake = FakeWoo([
            managed_product(1, correct),
            managed_product(2, correct),
            managed_product(3, [NEW_CAT]),
            {"id": 4, "sku": "UNMANAGED", "categories": [], "meta_data": []},
        ])
        with patch.object(woo, "request_json", fake):
            result = woo.repair_premier_categories(PRODUCTS, {"Authorization": "x"})

        self.assertEqual(result["checked"], 4)
        self.assertEqual(result["managed"], 3)
        self.assertEqual(result["unchanged"], 2)
        self.assertEqual(result["moved"], 1)
        self.assertFalse(result["partial"])
        self.assertEqual(len(fake.puts), 1)
        self.assertEqual(fake.puts[0][0], f"{PRODUCTS}/3")
        self.assertEqual(fake.puts[0][1], {"categories": [{"id": 11}, {"id": 22}, {"id": 33}]})

        category_lookups = [url for url in fake.get_urls if "/categories" in url]
        # One lookup per distinct category slug for the whole run, not per product.
        self.assertEqual(len(category_lookups), len(set(category_lookups)))
        self.assertLessEqual(len(category_lookups), 3)

    def test_time_budget_returns_partial_with_resume_page(self):
        fake = FakeWoo([managed_product(1, [NEW_CAT, BRAND_CAT, TYPE_CAT])])
        with patch.object(woo, "request_json", fake):
            result = woo.repair_premier_categories(PRODUCTS, {"Authorization": "x"}, time_budget=-1)
        self.assertTrue(result["partial"])
        self.assertEqual(result["next_page"], 1)
        self.assertEqual(result["checked"], 0)
        self.assertEqual(fake.puts, [])

    def test_repair_action_requires_shipment_write_gate(self):
        env = {
            "VERCEL_ENV": "production",
            "WC_WRITE_ENABLED": "true",
            "PREMIER_PRODUCTION_WRITES_ENABLED": "",
            "PREMIER_APP_PASSWORD": "test-password",
            "WC_BASE_URL": "https://store.test",
            "WC_CONSUMER_KEY": "ck",
            "WC_CONSUMER_SECRET": "cs",
        }
        auth_guard = harness.load_root_module("premier_auth_guard_repair_test", "auth_guard.py")
        with patch.dict(os.environ, env, clear=False):
            with patch.object(woo, "request_json") as request:
                response = harness.call(
                    woo.handler,
                    "POST",
                    "/api/woo",
                    {"action": "repair_categories"},
                    harness.session_headers(auth_guard),
                )
        self.assertEqual(response.status, 403)
        request.assert_not_called()


if __name__ == "__main__":
    unittest.main()
