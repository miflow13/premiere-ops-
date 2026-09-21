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
