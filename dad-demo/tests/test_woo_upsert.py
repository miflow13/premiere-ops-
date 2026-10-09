import os
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import handler_harness as harness

woo = harness.load_api_module("premier_woo_upsert_test", "woo.py")
auth_guard = harness.load_root_module("premier_auth_guard_upsert_test", "auth_guard.py")

PRODUCTS = "https://store.test/wp-json/wc/v3/products"
ENV = {
    "VERCEL_ENV": "preview",
    "WC_WRITE_ENABLED": "true",
    "PREMIER_PRODUCTION_WRITES_ENABLED": "true",
    "PREMIER_APP_PASSWORD": "test-password",
    "WC_BASE_URL": "https://store.test",
    "WC_CONSUMER_KEY": "ck",
    "WC_CONSUMER_SECRET": "cs",
}
CATEGORY = {"id": 11, "name": "New Appliances", "slug": "new-appliances"}


class FakeWoo:
    """Minimal WooCommerce double: SKU and ID lookup, category lookup, PUT and POST."""

    def __init__(self, existing=None, put_error=None):
        self.existing = existing
        self.put_error = put_error
        self.calls = []

    def __call__(self, url, headers, method="GET", payload=None, timeout=15):
        self.calls.append((method, url, payload))
        if "/categories" in url:
            if method == "POST":
                return {"id": 500 + len(self.calls), "name": payload["name"], "slug": payload.get("slug", "")}
            slug = url.rsplit("slug=", 1)[1].split("&")[0] if "slug=" in url else ""
            return [CATEGORY] if slug in {"new-appliance", "new-appliances"} else []
        if method == "GET" and "sku=" in url:
            return [self.existing] if self.existing else []
        if method == "GET" and self.existing and url == f"{PRODUCTS}/{self.existing['id']}":
            return self.existing
        if method == "PUT":
            if self.put_error:
                raise self.put_error
            merged = dict(self.existing or {})
            merged.update(payload or {})
            if "meta_data" in (payload or {}):
                merged["meta_data"] = list(payload["meta_data"])
            return merged
        if method == "POST":
            return {
                "id": 900,
                "sku": payload["sku"],
                "status": payload["status"],
                "stock_quantity": payload["stock_quantity"],
                "images": list(payload.get("images") or []),
            }
        raise AssertionError(f"unexpected call {method} {url}")


def shipment_payload(**overrides):
    payload = {
        "model": "WRT518SZFM",
        "title": "Whirlpool WRT518SZFM Top Freezer Refrigerator",
        "description": "A refrigerator.",
        "brand": "Whirlpool",
        "item": "Refrigerator",
        "quantity": 1,
        "regular_price": 999,
        "sale_price": 849,
        "status": "publish",
        "images": ["https://img.test/a.jpg"],
        "sync_token": "manifest-abc:WRT518SZFM",
    }
    payload.update(overrides)
    return payload


def post(fake, payload):
    with patch.dict(os.environ, ENV, clear=False):
        with patch.object(woo, "request_json", fake):
            return harness.call(
                woo.handler, "POST", "/api/woo", payload, harness.session_headers(auth_guard)
            )


class RestockUpdateTests(unittest.TestCase):
    def test_restock_adds_to_managed_stock_and_touches_nothing_else(self):
        existing = {"manage_stock": True, "stock_quantity": 2, "status": "publish"}
        update, previous, added = woo.restock_update(existing, 1, "tok")
        self.assertEqual(previous, 2)
        self.assertEqual(added, 1)
        self.assertEqual(
            update,
            {
                "manage_stock": True,
                "stock_quantity": 3,
                "stock_status": "instock",
                "meta_data": [{"key": woo.STOCK_SYNC_META_KEY, "value": "tok"}],
            },
        )

    def test_restock_enables_stock_management_when_woo_was_not_tracking(self):
        update, previous, added = woo.restock_update({"manage_stock": False, "status": "publish"}, 2)
        self.assertIsNone(previous)
        self.assertEqual(update["stock_quantity"], 2)
        self.assertTrue(update["manage_stock"])
        self.assertNotIn("meta_data", update)

    def test_restock_publishes_drafts_but_leaves_other_statuses_alone(self):
        draft, _, _ = woo.restock_update({"manage_stock": True, "stock_quantity": 0, "status": "draft"}, 1)
        self.assertEqual(draft["status"], "publish")
        private, _, _ = woo.restock_update({"manage_stock": True, "stock_quantity": 0, "status": "private"}, 1)
        self.assertNotIn("status", private)


class UpsertHandlerTests(unittest.TestCase):
    def test_existing_sku_receives_only_a_stock_update(self):
        existing = {
            "id": 42,
            "sku": "WRT518SZFM",
            "name": "Hand-edited title",
            "status": "publish",
            "manage_stock": True,
            "stock_quantity": 2,
            "meta_data": [],
        }
        fake = FakeWoo(existing)
        response = post(fake, shipment_payload(quantity=1))
        self.assertEqual(response.status, 200)
        body = response.json
        self.assertEqual(body["action"], "restocked")
        self.assertEqual(body["previous_stock_quantity"], 2)
        self.assertEqual(body["added_quantity"], 1)
        self.assertEqual(body["stock_quantity"], 3)
        self.assertEqual(body["name"], "Hand-edited title")

        puts = [call for call in fake.calls if call[0] == "PUT"]
        posts = [call for call in fake.calls if call[0] == "POST"]
        self.assertEqual(len(puts), 1)
        # No product create and no category create: a restock touches stock only.
        self.assertEqual(posts, [])
        self.assertEqual(puts[0][1], f"{PRODUCTS}/42")
        payload = puts[0][2]
        self.assertEqual(
            set(payload),
            {"manage_stock", "stock_quantity", "stock_status", "meta_data"},
        )
        for forbidden in ("name", "description", "images", "regular_price", "sale_price", "categories", "attributes"):
            self.assertNotIn(forbidden, payload)

    def test_same_sync_token_is_idempotent(self):
        existing = {
            "id": 42,
            "sku": "WRT518SZFM",
            "status": "publish",
            "manage_stock": True,
            "stock_quantity": 3,
            "meta_data": [{"key": woo.STOCK_SYNC_META_KEY, "value": "manifest-abc:WRT518SZFM"}],
        }
        fake = FakeWoo(existing)
        response = post(fake, shipment_payload(quantity=1))
        self.assertEqual(response.status, 200)
        self.assertEqual(response.json["action"], "already-synced")
        self.assertEqual(response.json["stock_quantity"], 3)
        self.assertEqual(response.json["added_quantity"], 0)
        self.assertEqual([call for call in fake.calls if call[0] in ("PUT", "POST")], [])

    def test_different_shipment_token_restocks_again(self):
        existing = {
            "id": 42,
            "sku": "WRT518SZFM",
            "status": "publish",
            "manage_stock": True,
            "stock_quantity": 3,
            "meta_data": [{"key": woo.STOCK_SYNC_META_KEY, "value": "manifest-OLD:WRT518SZFM"}],
        }
        fake = FakeWoo(existing)
        response = post(fake, shipment_payload(quantity=2, sync_token="manifest-NEW:WRT518SZFM"))
        self.assertEqual(response.json["action"], "restocked")
        self.assertEqual(response.json["stock_quantity"], 5)

    def test_new_sku_is_created_with_the_full_listing(self):
        fake = FakeWoo(None)
        response = post(fake, shipment_payload(quantity=2))
        self.assertEqual(response.status, 200)
        self.assertEqual(response.json["action"], "created")
        self.assertEqual(response.json["added_quantity"], 2)
        posts = [call for call in fake.calls if call[0] == "POST" and call[1] == PRODUCTS]
        self.assertEqual(len(posts), 1)
        created_categories = [call for call in fake.calls if call[0] == "POST" and "/categories" in call[1]]
        self.assertEqual([call[2]["name"] for call in created_categories], ["Whirlpool", "Refrigerator"])
        payload = posts[0][2]
        self.assertEqual(payload["sku"], "WRT518SZFM")
        self.assertEqual(payload["stock_quantity"], 2)
        self.assertTrue(payload["manage_stock"])
        self.assertIn("name", payload)

    def test_new_sku_is_created_without_photos_and_returns_them_to_attach(self):
        # Importing photos inside the create used to time out and silently
        # publish the listing without them. Photos now go in a second request.
        fake = FakeWoo(None)
        response = post(
            fake,
            shipment_payload(
                image_url="https://img.test/a.jpg",
                images=["https://img.test/a.jpg", "https://img.test/b.jpg", "not-a-url"],
            ),
        )
        self.assertEqual(response.status, 200)
        payload = [call for call in fake.calls if call[0] == "POST" and call[1] == PRODUCTS][0][2]
        self.assertNotIn("images", payload)
        self.assertEqual(
            response.json["pending_images"],
            ["https://img.test/a.jpg", "https://img.test/b.jpg"],
        )

    def test_new_sku_records_the_shipment_token_so_a_retry_does_not_add_stock_twice(self):
        fake = FakeWoo(None)
        post(fake, shipment_payload())
        payload = [call for call in fake.calls if call[0] == "POST" and call[1] == PRODUCTS][0][2]
        self.assertIn(
            {"key": woo.STOCK_SYNC_META_KEY, "value": "manifest-abc:WRT518SZFM"},
            payload["meta_data"],
        )

    def test_restock_of_a_listing_without_photos_offers_the_new_photos(self):
        existing = {
            "id": 42,
            "sku": "WRT518SZFM",
            "status": "publish",
            "manage_stock": True,
            "stock_quantity": 2,
            "images": [],
            "meta_data": [],
        }
        fake = FakeWoo(existing)
        response = post(fake, shipment_payload())
        self.assertEqual(response.json["action"], "restocked")
        self.assertEqual(response.json["pending_images"], ["https://img.test/a.jpg"])
        put = [call for call in fake.calls if call[0] == "PUT"][0][2]
        self.assertNotIn("images", put)

    def test_restock_of_a_listing_with_photos_never_offers_replacements(self):
        existing = {
            "id": 42,
            "sku": "WRT518SZFM",
            "status": "publish",
            "manage_stock": True,
            "stock_quantity": 2,
            "images": [{"id": 7, "src": "https://store.test/uploads/edited.jpg"}],
            "meta_data": [],
        }
        fake = FakeWoo(existing)
        response = post(fake, shipment_payload())
        self.assertEqual(response.json["action"], "restocked")
        self.assertEqual(response.json["pending_images"], [])

    def test_already_synced_listing_without_photos_still_offers_them(self):
        # A retry after the photo step failed must be able to finish it.
        existing = {
            "id": 42,
            "sku": "WRT518SZFM",
            "status": "publish",
            "manage_stock": True,
            "stock_quantity": 3,
            "images": [],
            "meta_data": [{"key": woo.STOCK_SYNC_META_KEY, "value": "manifest-abc:WRT518SZFM"}],
        }
        fake = FakeWoo(existing)
        response = post(fake, shipment_payload())
        self.assertEqual(response.json["action"], "already-synced")
        self.assertEqual(response.json["pending_images"], ["https://img.test/a.jpg"])


def attach_payload(**overrides):
    payload = {
        "action": "attach_images",
        "product_id": 42,
        "model": "WRT518SZFM",
        "images": ["https://img.test/a.jpg", "https://img.test/b.jpg"],
    }
    payload.update(overrides)
    return payload


def listing(images=None, sku="WRT518SZFM"):
    return {"id": 42, "sku": sku, "status": "publish", "images": list(images or [])}


class AttachImagesTests(unittest.TestCase):
    def test_photos_are_added_to_a_listing_that_has_none(self):
        fake = FakeWoo(listing())
        response = post(fake, attach_payload())
        self.assertEqual(response.status, 200)
        self.assertEqual(response.json["attached"], 2)
        self.assertEqual(response.json["image_count"], 2)
        puts = [call for call in fake.calls if call[0] == "PUT"]
        self.assertEqual(len(puts), 1)
        self.assertEqual(puts[0][1], f"{PRODUCTS}/42")
        self.assertEqual(
            puts[0][2],
            {"images": [{"src": "https://img.test/a.jpg"}, {"src": "https://img.test/b.jpg"}]},
        )

    def test_photos_already_on_the_website_are_never_replaced(self):
        fake = FakeWoo(listing([{"id": 7, "src": "https://store.test/uploads/edited.jpg"}]))
        response = post(fake, attach_payload())
        self.assertEqual(response.status, 200)
        self.assertEqual(response.json["attached"], 0)
        self.assertEqual(response.json["image_count"], 1)
        self.assertEqual([call for call in fake.calls if call[0] == "PUT"], [])

    def test_a_different_model_number_is_refused(self):
        fake = FakeWoo(listing(sku="OTHER-MODEL"))
        response = post(fake, attach_payload())
        self.assertEqual(response.status, 409)
        self.assertEqual([call for call in fake.calls if call[0] == "PUT"], [])

    def test_a_slow_photo_import_reports_pending_instead_of_failing(self):
        fake = FakeWoo(listing(), put_error=woo.WooRequestTimeout("slow"))
        response = post(fake, attach_payload())
        self.assertEqual(response.status, 202)
        self.assertTrue(response.json["pending"])

    def test_a_woocommerce_rejection_is_reported_with_its_reason(self):
        fake = FakeWoo(listing(), put_error=RuntimeError("WooCommerce 400: Error getting remote image"))
        response = post(fake, attach_payload())
        self.assertEqual(response.status, 502)
        self.assertIn("Error getting remote image", response.json["error"])

    def test_check_only_reads_the_listing_without_writing(self):
        fake = FakeWoo(listing([{"id": 8, "src": "https://store.test/uploads/a.jpg"}]))
        response = post(fake, attach_payload(check_only=True))
        self.assertEqual(response.status, 200)
        self.assertEqual(response.json["image_count"], 1)
        self.assertEqual([call for call in fake.calls if call[0] == "PUT"], [])

    def test_only_web_urls_are_sent_and_at_most_eight(self):
        urls = [f"https://img.test/{n}.jpg" for n in range(10)]
        fake = FakeWoo(listing())
        post(fake, attach_payload(images=["javascript:alert(1)", *urls, urls[0]]))
        sent = [call for call in fake.calls if call[0] == "PUT"][0][2]["images"]
        self.assertEqual(sent, [{"src": url} for url in urls[:8]])

    def test_a_missing_product_id_is_rejected(self):
        fake = FakeWoo(listing())
        response = post(fake, attach_payload(product_id=None))
        self.assertEqual(response.status, 400)
        self.assertEqual(fake.calls, [])

    def test_a_missing_model_number_is_rejected(self):
        fake = FakeWoo(listing())
        response = post(fake, attach_payload(model=""))
        self.assertEqual(response.status, 400)
        self.assertEqual(fake.calls, [])

    def test_a_locked_production_deployment_cannot_attach_photos(self):
        fake = FakeWoo(listing())
        locked = {"VERCEL_ENV": "production", "PREMIER_PRODUCTION_WRITES_ENABLED": ""}
        with patch.dict(os.environ, {**ENV, **locked}, clear=False):
            with patch.object(woo, "request_json", fake):
                response = harness.call(
                    woo.handler, "POST", "/api/woo", attach_payload(), harness.session_headers(auth_guard)
                )
        self.assertEqual(response.status, 403)
        self.assertEqual(fake.calls, [])


if __name__ == "__main__":
    unittest.main()
