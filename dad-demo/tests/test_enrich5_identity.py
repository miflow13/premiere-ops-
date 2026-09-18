import importlib.util
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(__file__))
API = os.path.join(ROOT, "api")
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

SPEC = importlib.util.spec_from_file_location(
    "premier_enrich5_test", os.path.join(API, "enrich5.py")
)
enrich5 = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(enrich5)


def item(
    *,
    title,
    brand,
    description,
    source,
    manufacturer=False,
    retailer=False,
    title_source="product-jsonld",
    description_source="product-jsonld",
    conflict=False,
):
    return {
        "title": title,
        "title_source": title_source,
        "brand": brand,
        "brand_source": "product-jsonld",
        "description": description,
        "description_source": description_source,
        "features": [
            "Adjustable glass shelves",
            "LED interior lighting",
            "Humidity-controlled crispers",
        ],
        "specs": {
            "Height": "67.4 in",
            "Width": "28 in",
            "Depth": "31.6 in",
            "Capacity": "17.66 cu. ft.",
        },
        "image_candidates": [],
        "images": [],
        "source_url": source,
        "source_host": source.split("/")[2],
        "_manufacturer": manufacturer,
        "_retailer": retailer,
        "_trusted_source": True,
        "_match_strength": "exact",
        "_identity_conflict": conflict,
    }


class ProductIdentityAggregationTests(unittest.TestCase):
    def test_manufacturer_identity_beats_richer_retailer_title(self):
        manufacturer = item(
            title="Whirlpool WRT518SZFM Top Freezer Refrigerator",
            brand="Whirlpool",
            description=(
                "This Whirlpool refrigerator provides flexible storage with adjustable "
                "glass shelves, LED lighting, and humidity-controlled crispers."
            ),
            source="https://www.whirlpool.com/product/WRT518SZFM",
            manufacturer=True,
        )
        retailer = item(
            title=(
                "Whirlpool WRT518SZFM 28 Inch Top Freezer Refrigerator "
                "Plesser's Appliances"
            ),
            brand="Whirlpool",
            description=(
                "A very long retailer description with many merchandising details. "
                "This exact-model refrigerator includes adjustable shelving and LED lighting. "
                "Additional retailer copy should not outrank manufacturer product copy."
            ),
            source="https://www.plessers.com/product/WRT518SZFM",
            retailer=True,
        )
        result = enrich5._aggregate(
            "WRT518SZFM",
            "Whirlpool refrigerator",
            [retailer],
            manufacturer,
            [],
        )
        self.assertEqual(
            result["title"],
            "Whirlpool WRT518SZFM Top Freezer Refrigerator",
        )
        self.assertEqual(result["brand"], "Whirlpool")
        self.assertEqual(result["source_host"], "www.whirlpool.com")
        self.assertEqual(result["status"], "found")

    def test_conflicting_retailer_brand_does_not_replace_manufacturer(self):
        manufacturer = item(
            title="Whirlpool WRT518SZFM Top Freezer Refrigerator",
            brand="Whirlpool",
            description=(
                "This exact Whirlpool refrigerator provides flexible storage, "
                "bright LED lighting, and practical everyday capacity."
            ),
            source="https://www.whirlpool.com/product/WRT518SZFM",
            manufacturer=True,
        )
        bad_retailer = item(
            title="Maytag WRT518SZFM Refrigerator",
            brand="Maytag",
            description=(
                "This unrelated Maytag listing happens to contain the same model token "
                "inside noisy retailer page content and must not control identity."
            ),
            source="https://www.example-retailer.com/WRT518SZFM",
            retailer=True,
            conflict=True,
        )
        result = enrich5._aggregate(
            "WRT518SZFM",
            "Whirlpool refrigerator",
            [bad_retailer],
            manufacturer,
            [],
        )
        self.assertEqual(result["brand"], "Whirlpool")
        self.assertTrue(result["title"].startswith("Whirlpool"))
        self.assertEqual(result["status"], "found")

    def test_conflicting_brand_without_manufacturer_requires_review(self):
        bad_retailer = item(
            title="Maytag WRT518SZFM Refrigerator",
            brand="Maytag",
            description=(
                "This retailer description contains enough words to look complete "
                "but conflicts with the manifest brand and should require review."
            ),
            source="https://www.example-retailer.com/WRT518SZFM",
            retailer=True,
            conflict=True,
        )
        result = enrich5._aggregate(
            "WRT518SZFM",
            "Whirlpool refrigerator",
            [bad_retailer],
            None,
            [],
        )
        self.assertEqual(result["status"], "review")
        self.assertTrue(result["identity_conflict"])

    def test_manufacturer_description_beats_longer_retailer_copy(self):
        manufacturer = item(
            title="Whirlpool WRT518SZFM Top Freezer Refrigerator",
            brand="Whirlpool",
            description=(
                "Adjustable glass shelves create flexible storage while LED lighting "
                "brightens the interior and crispers help organize fresh food."
            ),
            source="https://www.whirlpool.com/product/WRT518SZFM",
            manufacturer=True,
        )
        retailer = item(
            title="Whirlpool WRT518SZFM Refrigerator",
            brand="Whirlpool",
            description=(
                "This much longer retailer paragraph talks about this refrigerator in detail. "
                "It keeps going with extra merchandising language and sales-oriented wording "
                "that should not win merely because its character count is larger."
            ),
            source="https://www.plessers.com/product/WRT518SZFM",
            retailer=True,
        )
        result = enrich5._aggregate(
            "WRT518SZFM",
            "Whirlpool refrigerator",
            [retailer],
            manufacturer,
            [],
        )
        self.assertIn("Adjustable glass shelves", result["description"])
        self.assertEqual(
            result["description_source_url"],
            "https://www.whirlpool.com/product/WRT518SZFM",
        )


if __name__ == "__main__":
    unittest.main()
