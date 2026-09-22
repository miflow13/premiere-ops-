import importlib.util
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(__file__))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)


def load_module(name, relative_path):
    path = os.path.join(ROOT, relative_path)
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


products_api = load_module("premier_products_api_test", os.path.join("api", "products.py"))
product_api = load_module("premier_product_api_test", os.path.join("api", "product.py"))


class ProductViewParsingTests(unittest.TestCase):
    def test_products_api_decodes_html_entities(self):
        self.assertEqual(
            products_api._strip_html("CR&#x27;s suggested refrigerator setting"),
            "CR's suggested refrigerator setting",
        )

    def test_product_api_decodes_double_encoded_entities(self):
        self.assertEqual(
            product_api.strip_html("Manufacturer&amp;#x27;s adjustable shelf"),
            "Manufacturer's adjustable shelf",
        )

    def test_products_api_rejects_review_spec_dump_as_overview(self):
        item = {
            "description": (
                "<h3>Product Overview</h3><p>"
                "Total usable capacity: 12.4 cu. ft. "
                "Fridge usable capacity: 9.3 cu. ft. "
                "Freezer usable capacity: 4.8 cu. ft. "
                "Energy Star: No. "
                "CR&#x27;s suggested refrigerator setting: 3."
                "</p>"
            ),
            "short_description": "",
        }
        self.assertEqual(products_api._overview(item), "")

    def test_product_update_returns_complete_canonical_view(self):
        view = product_api.product_view({
            "id": 42,
            "name": "Range",
            "sku": "R42",
            "status": "draft",
            "regular_price": "999",
            "sale_price": "799",
            "price": "799",
            "on_sale": True,
            "stock_quantity": 0,
            "manage_stock": True,
            "categories": [{"id": 5, "name": "Scratch & Dent"}],
            "description": "<h3>Product Overview</h3><p>Updated overview.</p>",
            "images": [{"id": 8, "src": "https://store.test/media/range.jpg"}],
            "date_created": "2026-09-01T10:00:00",
            "date_modified": "2026-09-19T10:00:00",
        })
        self.assertEqual(view["stock_quantity"], 0)
        self.assertTrue(view["on_sale"])
        self.assertEqual(
            view["categories"],
            [{"id": 5, "name": "Scratch & Dent", "slug": ""}],
        )
        self.assertEqual(view["condition"], "scratch")
        self.assertEqual(view["image"], "https://store.test/media/range.jpg")
        self.assertEqual(view["date_modified"], "2026-09-19T10:00:00")


if __name__ == "__main__":
    unittest.main()
