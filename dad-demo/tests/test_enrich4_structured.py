import importlib.util
import json
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(__file__))
API = os.path.join(ROOT, "api")
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

SPEC = importlib.util.spec_from_file_location(
    "premier_enrich4_test", os.path.join(API, "enrich4.py")
)
enrich4 = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(enrich4)


class StructuredProductParsingTests(unittest.TestCase):
    def test_jsonld_product_title_beats_retailer_html_title(self):
        product = {
            "@context": "https://schema.org",
            "@type": "Product",
            "name": "Whirlpool WRT518SZFM Top Freezer Refrigerator",
            "model": "WRT518SZFM",
            "brand": {"@type": "Brand", "name": "Whirlpool"},
            "description": (
                "Flexible glass shelves and LED lighting make this refrigerator "
                "easy to organize for everyday use."
            ),
        }
        page = f"""
        <html>
          <head>
            <title>Whirlpool WRT518SZFM Refrigerator | Plesser's Appliances</title>
            <meta property="og:title" content="WRT518SZFM Refrigerator - Plesser's Appliances">
            <script type="application/ld+json">{json.dumps(product)}</script>
          </head>
          <body><h1>Whirlpool WRT518SZFM Refrigerator</h1></body>
        </html>
        """
        result = enrich4.evaluate(
            "https://www.plessers.com/product/WRT518SZFM",
            page,
            ("whirlpool.com",),
            "direct",
            "WRT518SZFM",
            "Whirlpool refrigerator",
        )
        self.assertEqual(
            result["title"],
            "Whirlpool WRT518SZFM Top Freezer Refrigerator",
        )
        self.assertEqual(result["title_source"], "product-jsonld")
        self.assertEqual(result["brand"], "Whirlpool")

    def test_h1_beats_generic_html_title_when_jsonld_missing(self):
        page = """
        <html>
          <head>
            <title>Appliance Deals and Refrigerators | Example Store</title>
          </head>
          <body>
            <h1>Whirlpool WRT518SZFM Top Freezer Refrigerator</h1>
            <p>Model WRT518SZFM</p>
          </body>
        </html>
        """
        result = enrich4.evaluate(
            "https://dealer.example/product/WRT518SZFM",
            page,
            (),
            "direct",
            "WRT518SZFM",
            "Whirlpool refrigerator",
        )
        self.assertEqual(
            result["title"],
            "Whirlpool WRT518SZFM Top Freezer Refrigerator",
        )
        self.assertEqual(result["title_source"], "h1")

    def test_jsonld_description_is_cleaned_before_return(self):
        product = {
            "@context": "https://schema.org",
            "@type": "Product",
            "name": "Whirlpool WRT518SZFM Refrigerator",
            "model": "WRT518SZFM",
            "brand": "Whirlpool",
            "description": (
                "Adjustable shelves make food storage flexible. "
                "Free shipping available. Add to cart today. "
                "LED lighting brightens the refrigerator interior."
            ),
        }
        page = (
            '<script type="application/ld+json">'
            + json.dumps(product)
            + "</script><h1>Whirlpool WRT518SZFM Refrigerator</h1>"
        )
        result = enrich4.evaluate(
            "https://www.whirlpool.com/product/WRT518SZFM",
            page,
            ("whirlpool.com",),
            "direct",
            "WRT518SZFM",
            "Whirlpool refrigerator",
        )
        self.assertEqual(result["description_source"], "product-jsonld")
        self.assertNotIn("Free shipping", result["description"])
        self.assertNotIn("Add to cart", result["description"])
        self.assertIn("Adjustable shelves", result["description"])
        self.assertIn("LED lighting", result["description"])


if __name__ == "__main__":
    unittest.main()
