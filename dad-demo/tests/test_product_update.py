import importlib.util
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(__file__))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)


def load_module():
    path = os.path.join(ROOT, "api", "product.py")
    spec = importlib.util.spec_from_file_location("premier_product_update_test", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


product_api = load_module()


class ProductUpdateValidationTests(unittest.TestCase):
    def test_prices_accept_blank_zero_and_non_negative_numbers(self):
        cases = [
            (None, ""),
            ("", ""),
            ("0", "0"),
            (0, "0"),
            ("749.95", "749.95"),
        ]
        for value, expected in cases:
            with self.subTest(value=value):
                self.assertEqual(product_api.validated_price(value, "Price"), expected)

    def test_prices_reject_negative_non_numeric_and_non_finite_values(self):
        for value in (-1, "-0.01", "not-a-price", "NaN", "Infinity", True):
            with self.subTest(value=value):
                with self.assertRaises(product_api.ProductUpdateError) as raised:
                    product_api.validated_price(value, "Price")
                self.assertEqual(raised.exception.status, 400)

    def test_quantity_accepts_zero_and_positive_integers(self):
        for value, expected in [(0, 0), ("0", 0), (3, 3), ("12", 12)]:
            with self.subTest(value=value):
                self.assertEqual(product_api.validated_stock_quantity(value), expected)

    def test_quantity_rejects_blank_fractional_negative_and_non_numeric_values(self):
        for value in (None, "", 1.5, "1.5", -1, "-1", "many", True):
            with self.subTest(value=value):
                with self.assertRaises(product_api.ProductUpdateError) as raised:
                    product_api.validated_stock_quantity(value)
                self.assertEqual(raised.exception.status, 400)

    def test_combined_dirty_fields_build_one_woo_payload(self):
        update = product_api.build_update(
            {
                "name": "  Premier Range  ",
                "description": "Safe overview",
                "regular_price": "999",
                "sale_price": "",
                "stock_quantity": 0,
                "images": [{"id": 41}, {"src": "https://store.test/media/photo.jpg"}],
            },
            {
                "description": "<h3>Specifications</h3><p>Width: 30 in.</p>",
                "manage_stock": True,
            },
        )
        self.assertEqual(update["name"], "Premier Range")
        self.assertIn("<h3>Product Overview</h3><p>Safe overview</p>", update["description"])
        self.assertEqual(update["regular_price"], "999")
        self.assertEqual(update["sale_price"], "")
        self.assertEqual(update["stock_quantity"], 0)
        self.assertEqual(update["images"], [{"id": 41}, {"src": "https://store.test/media/photo.jpg"}])
        self.assertNotIn("manage_stock", update)

    def test_quantity_update_is_rejected_when_woo_stock_management_is_off(self):
        with self.assertRaises(product_api.ProductUpdateError) as raised:
            product_api.build_update({"stock_quantity": 2}, {"manage_stock": False})
        self.assertEqual(raised.exception.status, 409)
        self.assertIn("stock management is off", str(raised.exception))

    def test_overview_replacement_escapes_untrusted_markup_and_keeps_specs(self):
        result = product_api.replace_overview(
            "<h3>Product Overview</h3><p>Old.</p><h3>Specifications</h3><p>Width: 30 in.</p>",
            "Safe text <script>alert(1)</script> & details",
        )
        self.assertNotIn("<script>", result)
        self.assertIn("&lt;script&gt;alert(1)&lt;/script&gt; &amp; details", result)
        self.assertIn("<h3>Specifications</h3><p>Width: 30 in.</p>", result)

    def test_unchanged_fields_are_not_invented(self):
        self.assertEqual(
            product_api.build_update({"sale_price": ""}, {"manage_stock": True}),
            {"sale_price": ""},
        )


if __name__ == "__main__":
    unittest.main()
