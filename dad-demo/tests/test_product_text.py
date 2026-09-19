import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(__file__))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from product_text import clean_product_title, clean_product_description


class ProductTitleTests(unittest.TestCase):
    def test_strips_plessers_suffix_without_separator(self):
        raw = (
            "Whirlpool WRT518SZFM 28 Inch, 17.66 Cu. Ft. Freestanding "
            "Top Freezer Refrigerator: Stainless Steel Plesser's Appliances"
        )
        self.assertEqual(
            clean_product_title(raw),
            "Whirlpool WRT518SZFM 28 Inch, 17.66 Cu. Ft. Freestanding "
            "Top Freezer Refrigerator: Stainless Steel",
        )

    def test_strips_retailer_after_separator(self):
        self.assertEqual(
            clean_product_title("GE GNE27JYMFS French Door Refrigerator | AJ Madison"),
            "GE GNE27JYMFS French Door Refrigerator",
        )

    def test_strips_retailer_domain(self):
        self.assertEqual(
            clean_product_title("Bosch SHPM65Z55N Dishwasher - appliancesconnection.com"),
            "Bosch SHPM65Z55N Dishwasher",
        )

    def test_does_not_strip_manufacturer_name(self):
        self.assertEqual(
            clean_product_title("GE Appliances GNE27JYMFS French Door Refrigerator"),
            "GE Appliances GNE27JYMFS French Door Refrigerator",
        )


    def test_strips_retailer_prefix(self):
        self.assertEqual(
            clean_product_title("AJ Madison | Bosch SHPM65Z55N Dishwasher"),
            "Bosch SHPM65Z55N Dishwasher",
        )

    def test_strips_seo_tail(self):
        self.assertEqual(
            clean_product_title("Whirlpool WRT518SZFM Refrigerator | Shop Online"),
            "Whirlpool WRT518SZFM Refrigerator",
        )

    def test_description_removes_retailer_boilerplate(self):
        raw = (
            "This Whirlpool refrigerator offers flexible glass shelving and bright LED lighting. "
            "Free shipping available. Add to cart today. "
            "Humidity-controlled crispers help keep produce organized and fresh."
        )
        self.assertEqual(
            clean_product_description(raw),
            "This Whirlpool refrigerator offers flexible glass shelving and bright LED lighting. "
            "Humidity-controlled crispers help keep produce organized and fresh.",
        )

    def test_description_deduplicates_sentences(self):
        raw = (
            "Adjustable shelves make storage flexible. "
            "Adjustable shelves make storage flexible. "
            "LED lighting keeps the interior easy to see."
        )
        self.assertEqual(
            clean_product_description(raw),
            "Adjustable shelves make storage flexible. LED lighting keeps the interior easy to see.",
        )

    def test_strips_editorial_review_suffix(self):
        self.assertEqual(
            clean_product_title(
                "Whirlpool WRS321SDHZ Refrigerator Review - Consumer Reports"
            ),
            "Whirlpool WRS321SDHZ Refrigerator",
        )

    def test_description_rejects_review_spec_dump(self):
        raw = (
            "Total usable capacity: 12.4 cu. ft. "
            "Fridge usable capacity: 9.3 cu. ft. "
            "Freezer usable capacity: 4.8 cu. ft. "
            "Energy Star: No. "
            "CR&#x27;s suggested refrigerator setting: 3."
        )
        self.assertEqual(clean_product_description(raw), "")

    def test_description_decodes_html_entities(self):
        self.assertEqual(
            clean_product_description(
                "Manufacturer&#x27;s adjustable shelves make storage more flexible."
            ),
            "Manufacturer's adjustable shelves make storage more flexible.",
        )

    def test_normalizes_markup_and_whitespace(self):
        self.assertEqual(
            clean_product_title(" <b>Whirlpool</b>   WRT518SZFM  "),
            "Whirlpool WRT518SZFM",
        )


if __name__ == "__main__":
    unittest.main()
