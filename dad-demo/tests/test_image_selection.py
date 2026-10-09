import importlib.util
import os
import sys
import unittest
from unittest.mock import patch

ROOT = os.path.dirname(os.path.dirname(__file__))
API = os.path.join(ROOT, "api")
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)


def load_module(name, filename):
    spec = importlib.util.spec_from_file_location(name, os.path.join(API, filename))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


enrich4 = load_module("premier_enrich4_image_test", "enrich4.py")
enrich5 = load_module("premier_enrich5_image_test", "enrich5.py")


def aggregate_item(*, source, manufacturer=False, retailer=False, candidates=None):
    host = source.split("/")[2]
    return {
        "title": "Whirlpool WRT518SZFM Top Freezer Refrigerator",
        "title_source": "product-jsonld",
        "brand": "Whirlpool",
        "brand_source": "product-jsonld",
        "description": (
            "Adjustable shelves and LED lighting provide flexible everyday "
            "refrigerator storage for fresh and frozen food."
        ),
        "description_source": "product-jsonld",
        "features": ["Adjustable shelves", "LED lighting", "Humidity-controlled crispers"],
        "specs": {
            "Height": "67.4 in",
            "Width": "28 in",
            "Depth": "31.6 in",
            "Capacity": "17.66 cu. ft.",
        },
        "image_candidates": candidates or [],
        "images": [c["url"] for c in (candidates or [])],
        "source_url": source,
        "source_host": host,
        "_manufacturer": manufacturer,
        "_retailer": retailer,
        "_trusted_source": True,
        "_match_strength": "exact",
        "_identity_conflict": False,
        "_page_source": "direct",
    }


class ImageSelectionTests(unittest.TestCase):
    def test_obvious_lifestyle_and_ad_images_are_filtered(self):
        product = {
            "@type": "Product",
            "name": "Whirlpool WRT518SZFM Refrigerator",
            "model": "WRT518SZFM",
            "image": [
                "https://cdn.example.com/lifestyle/family-kitchen-WRT518SZFM.jpg",
                "https://cdn.example.com/products/WRT518SZFM-front.png",
            ],
        }
        candidates = enrich4.image_candidates(
            "",
            product,
            "WRT518SZFM",
            "https://www.whirlpool.com/product/WRT518SZFM",
            True,
            "Whirlpool WRT518SZFM Refrigerator",
        )
        urls = [candidate["url"] for candidate in candidates]
        self.assertNotIn(
            "https://cdn.example.com/lifestyle/family-kitchen-WRT518SZFM.jpg",
            urls,
        )
        self.assertIn(
            "https://cdn.example.com/products/WRT518SZFM-front.png",
            urls,
        )
        good = next(c for c in candidates if c["url"].endswith("WRT518SZFM-front.png"))
        self.assertTrue(good["auto_select"])

    def test_open_graph_image_requires_manual_review(self):
        page = '<meta property="og:image" content="https://cdn.example.com/assets/product-view.jpg">'
        candidates = enrich4.image_candidates(
            page,
            None,
            "WRT518SZFM",
            "https://retailer.example/WRT518SZFM",
            True,
            "Whirlpool WRT518SZFM Refrigerator",
        )
        self.assertEqual(len(candidates), 1)
        self.assertEqual(candidates[0]["reason"], "og-image")
        self.assertFalse(candidates[0]["auto_select"])

    def test_lazy_loaded_photo_wins_over_its_loading_spinner(self):
        # Lazy-loading pages put a spinner in src and the real photo in data-src.
        page = (
            '<img src="https://www.geappliances.com/images/loading.gif" '
            'data-src="https://cdn.example.com/products/front-view.jpg" '
            'alt="GE\'s GUD24ESSMWW Spacemaker washer and dryer">'
        )
        candidates = enrich4.image_candidates(
            page,
            None,
            "GUD24ESSMWW",
            "https://www.geappliances.com/appliance/GUD24ESSMWW",
            True,
            "GE GUD24ESSMWW Washer Dryer",
        )
        urls = [candidate["url"] for candidate in candidates]
        self.assertEqual(urls, ["https://cdn.example.com/products/front-view.jpg"])
        self.assertEqual(candidates[0]["reason"], "model-img-tag")
        self.assertTrue(candidates[0]["auto_select"])

    def test_lazy_loaded_photo_is_found_behind_an_inline_placeholder(self):
        page = (
            '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" '
            'data-lazy-src="https://cdn.example.com/products/front-view.jpg" '
            'alt="Whirlpool WRT518SZFM">'
        )
        candidates = enrich4.image_candidates(
            page,
            None,
            "WRT518SZFM",
            "https://www.whirlpool.com/product/WRT518SZFM",
            True,
            "Whirlpool WRT518SZFM Refrigerator",
        )
        self.assertEqual(
            [candidate["url"] for candidate in candidates],
            ["https://cdn.example.com/products/front-view.jpg"],
        )

    def test_gif_and_svg_images_are_never_candidates(self):
        # The website only accepts JPEG, PNG and WebP, and animated spinners
        # ship as GIF or SVG. Extensionless CDN URLs and "front-loading"
        # product names must still get through.
        product = {
            "@type": "Product",
            "name": "LG WM3400CW Front Load Washer",
            "image": [
                "https://www.lg.com/images/ajax-wait.gif",
                "https://www.lg.com/images/busy-ring.svg",
                "https://lg.scene7.com/is/image/LG/WM3400CW-front",
                "https://cdn.example.com/products/front-loading-washer-WM3400CW.jpg",
            ],
        }
        candidates = enrich4.image_candidates(
            "",
            product,
            "WM3400CW",
            "https://www.lg.com/us/washers/WM3400CW",
            True,
            "LG WM3400CW Front Load Washer",
        )
        self.assertEqual(
            sorted(candidate["url"] for candidate in candidates),
            [
                "https://cdn.example.com/products/front-loading-washer-WM3400CW.jpg",
                "https://lg.scene7.com/is/image/LG/WM3400CW-front",
            ],
        )

    def test_manufacturer_exact_model_image_outranks_retailer(self):
        manufacturer = aggregate_item(
            source="https://www.whirlpool.com/product/WRT518SZFM",
            manufacturer=True,
            candidates=[{
                "url": "https://whirlpool.com/images/WRT518SZFM-front.jpg",
                "score": 90,
                "reason": "model-img-tag",
                "auto_select": True,
            }],
        )
        retailer = aggregate_item(
            source="https://www.plessers.com/product/WRT518SZFM",
            retailer=True,
            candidates=[{
                "url": "https://plessers.com/images/WRT518SZFM-main.jpg",
                "score": 100,
                "reason": "product-jsonld",
                "auto_select": True,
            }],
        )
        result = enrich5._aggregate(
            "WRT518SZFM",
            "Whirlpool refrigerator",
            [retailer],
            manufacturer,
            [],
        )
        self.assertEqual(
            result["image_url"],
            "https://whirlpool.com/images/WRT518SZFM-front.jpg",
        )
        self.assertEqual(result["image_candidates"][0]["source_kind"], "manufacturer")

    def test_weak_only_image_is_not_automatically_selected(self):
        retailer = aggregate_item(
            source="https://www.plessers.com/product/WRT518SZFM",
            retailer=True,
            candidates=[{
                "url": "https://plessers.com/images/generic-product.jpg",
                "score": 55,
                "reason": "og-image",
                "auto_select": False,
            }],
        )
        result = enrich5._aggregate(
            "WRT518SZFM",
            "Whirlpool refrigerator",
            [retailer],
            None,
            [],
        )
        self.assertEqual(result["image_url"], "")
        self.assertEqual(len(result["image_candidates"]), 1)
        self.assertFalse(result["image_candidates"][0]["auto_select"])


class JinaRoutingTests(unittest.TestCase):
    def test_jina_search_is_used_when_key_is_configured(self):
        calls = []

        def fake_search(engine, query, key=""):
            calls.append((engine, key))
            return []

        with patch.dict(os.environ, {"JINA_API_KEY": "test-key"}, clear=False):
            with patch.object(enrich5, "_run_search", side_effect=fake_search):
                _, diagnostics = enrich5._search_retailer_urls(
                    "WRT518SZFM",
                    "Whirlpool refrigerator",
                    force_deep=False,
                )

        self.assertTrue(any(engine == "jina" for engine, _ in calls))
        self.assertTrue(all(key == "test-key" for engine, key in calls if engine == "jina"))
        self.assertTrue(any(value.startswith("search:jina:") for value in diagnostics))

    def test_jina_reader_is_used_after_direct_fetch_failure(self):
        calls = []

        def fake_fetch(url, timeout=4, max_bytes=900000, headers=None, attempts=2):
            calls.append((url, headers or {}))
            if url.startswith("https://r.jina.ai/"):
                return ("# Whirlpool WRT518SZFM\nProduct details", "text/plain")
            raise RuntimeError("direct blocked")

        with patch.dict(os.environ, {"JINA_API_KEY": "test-key"}, clear=False):
            with patch.object(enrich5, "_fetch_with_retry", side_effect=fake_fetch):
                page, _, via = enrich5._fetch_fast(
                    "https://www.example.com/product/WRT518SZFM"
                )

        self.assertEqual(via, "reader")
        self.assertIn("Whirlpool WRT518SZFM", page)
        reader_call = next(call for call in calls if call[0].startswith("https://r.jina.ai/"))
        self.assertEqual(reader_call[1].get("Authorization"), "Bearer test-key")

    def test_provider_usage_reports_search_and_reader(self):
        usage = enrich5._research_provider_usage(
            [{"_page_source": "reader"}],
            ["search:jina:fast1:4", "search:bing:fast1:3"],
        )
        self.assertTrue(usage["jina_search"])
        self.assertTrue(usage["jina_search_success"])
        self.assertTrue(usage["jina_reader"])


if __name__ == "__main__":
    unittest.main()
