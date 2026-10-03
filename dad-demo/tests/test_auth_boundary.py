import importlib.util
import os
import sys
import unittest
import urllib.parse
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import handler_harness as harness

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

    def _woo_env(self, production_override):
        return {
            "VERCEL_ENV": "production",
            "WC_WRITE_ENABLED": "true",
            "PREMIER_PRODUCTION_WRITES_ENABLED": production_override,
            "PREMIER_APP_PASSWORD": "test-password",
            "WC_BASE_URL": "https://store.test",
            "WC_CONSUMER_KEY": "ck_test",
            "WC_CONSUMER_SECRET": "cs_test",
        }

    def test_woo_shipment_publish_is_locked_in_production_without_override(self):
        payload = {"model": "MODEL123", "title": "Test appliance", "quantity": 1}
        with patch.dict(os.environ, self._woo_env(""), clear=False):
            with patch.object(woo, "request_json") as request:
                response = harness.call(
                    woo.handler,
                    "POST",
                    "/api/woo",
                    payload,
                    harness.session_headers(auth_guard),
                )
        self.assertEqual(response.status, 403)
        self.assertFalse(response.json["shipment_write_enabled"])
        request.assert_not_called()

    def test_woo_shipment_publish_runs_when_production_override_is_set(self):
        payload = {"model": "MODEL123", "title": "Test appliance", "quantity": 1}
        created = {"id": 5, "sku": "MODEL123", "status": "publish", "stock_quantity": 1}

        def fake_request(url, headers, method="GET", payload=None, timeout=15):
            if method == "GET":
                return []
            return created

        with patch.dict(os.environ, self._woo_env("true"), clear=False):
            with patch.object(woo, "request_json", side_effect=fake_request):
                response = harness.call(
                    woo.handler,
                    "POST",
                    "/api/woo",
                    payload,
                    harness.session_headers(auth_guard),
                )
        self.assertEqual(response.status, 200)
        self.assertEqual(response.json["action"], "created")

    def test_products_reports_listing_and_shipment_gates_separately(self):
        class FakeResponse:
            headers = {"X-WP-Total": "0", "X-WP-TotalPages": "0"}

            def read(self):
                return b"[]"

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

        with patch.dict(os.environ, self._woo_env(""), clear=False):
            with patch.object(products.urllib.request, "urlopen", return_value=FakeResponse()):
                response = harness.call(
                    products.handler,
                    "GET",
                    "/api/products?per_page=1",
                    None,
                    harness.session_headers(auth_guard),
                )
        self.assertEqual(response.status, 200)
        self.assertTrue(response.json["writable"])
        self.assertFalse(response.json["shipment_writable"])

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

    def test_taxonomy_payload_uses_new_brand_and_appliance_category(self):
        categories = {
            "new-appliance": [{"id": 11, "name": "New Appliances", "slug": "new-appliances"}],
            "whirlpool": [{"id": 22, "name": "Whirlpool", "slug": "whirlpool"}],
            "refrigerator": [{"id": 33, "name": "Refrigerator", "slug": "refrigerator"}],
        }

        def fake_request(url, headers, method="GET", payload=None, timeout=15):
            if method == "POST":
                self.fail(f"Unexpected category create: {payload}")
            parsed = urllib.parse.urlparse(url)
            slug = (urllib.parse.parse_qs(parsed.query).get("slug") or [""])[0]
            return categories.get(slug, [])

        payload = woo.taxonomy_payload(
            "https://example.com/wp-json/wc/v3/products/categories",
            {"Authorization": "Basic test"},
            fake_request,
            condition="used",
            brand="Whirlpool",
            appliance_category="Refrigerator",
        )
        self.assertEqual(payload, [{"id": 11}, {"id": 22}, {"id": 33}])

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
