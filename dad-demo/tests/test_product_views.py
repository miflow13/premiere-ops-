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


if __name__ == "__main__":
    unittest.main()
