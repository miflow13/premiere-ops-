import importlib.util
import os
import unittest

ROOT = os.path.dirname(os.path.dirname(__file__))
API = os.path.join(ROOT, "api")


def load_module(name, filename):
    spec = importlib.util.spec_from_file_location(name, os.path.join(API, filename))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


products = load_module("premier_products_auth_contract", "products.py")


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


if __name__ == "__main__":
    unittest.main()
