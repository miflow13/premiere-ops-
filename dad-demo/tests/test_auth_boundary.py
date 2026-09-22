import importlib.util
import os
import unittest
from unittest.mock import patch

ROOT = os.path.dirname(os.path.dirname(__file__))
API = os.path.join(ROOT, "api")


def load_module(name, filename):
    spec = importlib.util.spec_from_file_location(name, os.path.join(API, filename))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


products = load_module("premier_products_auth_contract", "products.py")
woo = load_module("premier_woo_auth_contract", "woo.py")

guard_spec = importlib.util.spec_from_file_location(
    "premier_auth_guard_contract",
    os.path.join(ROOT, "auth_guard.py"),
)
auth_guard = importlib.util.module_from_spec(guard_spec)
guard_spec.loader.exec_module(auth_guard)


class AuthBoundaryTests(unittest.TestCase):
    def test_woo_auth_failures_are_not_returned_as_premier_401(self):
        self.assertEqual(products.client_status_for_woo_error(401), 502)
        self.assertEqual(products.client_status_for_woo_error(403), 502)

    def test_non_auth_upstream_statuses_keep_their_semantics(self):
        self.assertEqual(products.client_status_for_woo_error(404), 404)
        self.assertEqual(products.client_status_for_woo_error(429), 429)
        self.assertEqual(products.client_status_for_woo_error(500), 500)

    def test_protected_endpoint_401s_explicitly_mark_session_failure(self):
        for filename in ("images.py", "product.py", "market_price.py"):
            with self.subTest(filename=filename):
                with open(os.path.join(API, filename), encoding="utf-8") as handle:
                    source = handle.read()
                self.assertIn('"authenticated": False', source)

    def test_production_is_read_only_even_when_wc_write_flag_is_on(self):
        env = {
            "VERCEL_ENV": "production",
            "WC_WRITE_ENABLED": "true",
            "PREMIER_PRODUCTION_WRITES_ENABLED": "",
        }
        with patch.dict(os.environ, env, clear=False):
            self.assertTrue(auth_guard.production_read_only())
            self.assertFalse(auth_guard.write_enabled())

    def test_listing_edits_can_remain_enabled_while_production_shipment_writes_are_locked(self):
        env = {
            "VERCEL_ENV": "production",
            "WC_WRITE_ENABLED": "true",
            "PREMIER_PRODUCTION_WRITES_ENABLED": "",
        }
        with patch.dict(os.environ, env, clear=False):
            self.assertTrue(auth_guard.production_read_only())
            self.assertTrue(auth_guard.listing_write_enabled())
            self.assertFalse(auth_guard.write_enabled())

    def test_woo_manifest_endpoint_uses_same_live_write_gate_as_inventory(self):
        with open(os.path.join(API, "woo.py"), encoding="utf-8") as handle:
            source = handle.read()
        self.assertIn(
            "from auth_guard import session_valid, listing_write_enabled as live_write_enabled",
            source,
        )
        self.assertNotIn(
            "from auth_guard import session_valid, write_enabled as live_write_enabled",
            source,
        )

    def test_woo_product_write_retries_without_remote_images(self):
        product = {
            "name": "Test appliance",
            "sku": "MODEL123",
            "images": [{"src": "https://example.com/bad-image.jpg"}],
        }
        created = {"id": 123, "sku": "MODEL123", "status": "publish"}
        with patch.object(
            woo,
            "request_json",
            side_effect=[RuntimeError("WooCommerce 400: Error getting remote image"), created],
        ) as request:
            result, warning = woo.write_product_with_image_fallback(
                "https://example.com/wp-json/wc/v3/products",
                {"Authorization": "Basic test"},
                product,
            )
        self.assertEqual(result, created)
        self.assertIn("remote image", warning)
        self.assertIn("images", request.call_args_list[0].kwargs["payload"])
        self.assertNotIn("images", request.call_args_list[1].kwargs["payload"])

    def test_woo_timeout_checks_sku_before_retrying_create(self):
        product = {
            "name": "Test appliance",
            "sku": "MODEL123",
            "images": [{"src": "https://example.com/slow-image.jpg"}],
        }
        created = {"id": 123, "sku": "MODEL123", "status": "publish"}
        with patch.object(
            woo,
            "request_json",
            side_effect=[woo.WooRequestTimeout("timed out"), [created]],
        ) as request:
            result, warning = woo.write_product_with_image_fallback(
                "https://example.com/wp-json/wc/v3/products",
                {"Authorization": "Basic test"},
                product,
            )
        self.assertEqual(result, created)
        self.assertIn("response timed out", warning)
        self.assertEqual(request.call_count, 2)
        self.assertEqual(request.call_args_list[0].kwargs["method"], "POST")
        self.assertEqual(request.call_args_list[1].kwargs["method"], "GET")

    def test_woo_timeout_retries_missing_sku_without_images(self):
        product = {
            "name": "Test appliance",
            "sku": "MODEL123",
            "images": [{"src": "https://example.com/slow-image.jpg"}],
        }
        created = {"id": 123, "sku": "MODEL123", "status": "publish"}
        with patch.object(
            woo,
            "request_json",
            side_effect=[woo.WooRequestTimeout("timed out"), [], created],
        ) as request:
            result, warning = woo.write_product_with_image_fallback(
                "https://example.com/wp-json/wc/v3/products",
                {"Authorization": "Basic test"},
                product,
            )
        self.assertEqual(result, created)
        self.assertIn("timed out", warning)
        self.assertEqual(request.call_count, 3)
        self.assertIn("images", request.call_args_list[0].kwargs["payload"])
        self.assertEqual(request.call_args_list[1].kwargs["method"], "GET")
        self.assertNotIn("images", request.call_args_list[2].kwargs["payload"])
        self.assertEqual(request.call_args_list[2].kwargs["timeout"], 12)

    def test_premier_upload_replaces_used_category_with_new(self):
        product = {}
        existing = {
            "categories": [
                {"id": 2, "name": "Used Appliances", "slug": "used-appliances"},
                {"id": 9, "name": "Refrigerators", "slug": "refrigerators"},
            ]
        }
        woo.apply_new_appliance_category(product, existing, 1)
        self.assertEqual(product["categories"], [{"id": 9}, {"id": 1}])

    def test_category_repair_only_moves_premier_managed_products(self):
        rows = [
            {
                "id": 101,
                "sku": "PREMIER-USED",
                "categories": [
                    {"id": 2, "name": "Used Appliances", "slug": "used-appliances"}
                ],
                "meta_data": [{"key": "_premier_intake_managed", "value": "1"}],
            },
            {
                "id": 102,
                "sku": "MANUAL-USED",
                "categories": [
                    {"id": 2, "name": "Used Appliances", "slug": "used-appliances"}
                ],
                "meta_data": [],
            },
            {
                "id": 103,
                "sku": "PREMIER-NEW",
                "categories": [
                    {"id": 1, "name": "New Appliances", "slug": "new-appliances"}
                ],
                "meta_data": [{"key": "_premier_intake_managed", "value": "1"}],
            },
        ]
        writes = []

        def fake_request(url, headers, method="GET", payload=None, timeout=15):
            if method == "GET":
                return rows
            writes.append((url, payload))
            return {"id": 101}

        with patch.object(woo, "category_by_slug", return_value={"id": 1, "slug": "new-appliances"}), patch.object(
            woo, "request_json", side_effect=fake_request
        ):
            result = woo.repair_premier_categories(
                "https://example.com/wp-json/wc/v3/products",
                "https://example.com/wp-json/wc/v3/products/categories",
                {"Authorization": "Basic test"},
            )

        self.assertEqual(result["checked"], 3)
        self.assertEqual(result["repaired"], [{"id": 101, "sku": "PREMIER-USED"}])
        self.assertEqual(len(writes), 1)
        self.assertTrue(writes[0][0].endswith("/101"))
        self.assertEqual(writes[0][1]["categories"], [{"id": 1}])


    def test_new_appliances_payload_replaces_used_condition_category(self):
        new_category = {"id": 11, "name": "New Appliances", "slug": "new-appliances"}
        existing = [
            {"id": 22, "name": "Used Appliances", "slug": "used-appliances"},
            {"id": 33, "name": "Refrigerators", "slug": "refrigerators"},
        ]
        self.assertEqual(
            woo.new_appliances_category_payload(existing, new_category),
            [{"id": 33}, {"id": 11}],
        )

    def test_premier_managed_marker_is_required_for_bulk_category_repair(self):
        self.assertTrue(
            woo.premier_intake_managed(
                {"meta_data": [{"key": "_premier_intake_managed", "value": "1"}]}
            )
        )
        self.assertFalse(
            woo.premier_intake_managed(
                {"meta_data": [{"key": "_premier_intake_managed", "value": "0"}]}
            )
        )
        self.assertFalse(woo.premier_intake_managed({"meta_data": []}))

    def test_listing_edits_respect_wc_write_flag(self):
        env = {
            "VERCEL_ENV": "production",
            "WC_WRITE_ENABLED": "false",
            "PREMIER_PRODUCTION_WRITES_ENABLED": "",
        }
        with patch.dict(os.environ, env, clear=False):
            self.assertFalse(auth_guard.listing_write_enabled())

    def test_non_production_still_respects_wc_write_flag(self):
        env = {
            "VERCEL_ENV": "preview",
            "WC_WRITE_ENABLED": "true",
            "PREMIER_PRODUCTION_WRITES_ENABLED": "",
        }
        with patch.dict(os.environ, env, clear=False):
            self.assertFalse(auth_guard.production_read_only())
            self.assertTrue(auth_guard.write_enabled())

    def test_production_writes_require_explicit_second_override(self):
        env = {
            "VERCEL_ENV": "production",
            "WC_WRITE_ENABLED": "true",
            "PREMIER_PRODUCTION_WRITES_ENABLED": "true",
        }
        with patch.dict(os.environ, env, clear=False):
            self.assertFalse(auth_guard.production_read_only())
            self.assertTrue(auth_guard.write_enabled())


if __name__ == "__main__":
    unittest.main()
