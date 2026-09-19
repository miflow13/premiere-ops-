import importlib.util
import os
import sys
import types
import unittest

ROOT = os.path.dirname(os.path.dirname(__file__))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

# images.py only needs these names at runtime; URL helper tests should not
# require a live Postgres driver or database connection.
db_stub = types.ModuleType("db")
db_stub.configured = lambda: False
db_stub.connect = lambda: None
db_stub.ensure_schema = lambda conn: None
sys.modules.setdefault("db", db_stub)


def load_module(name, relative_path):
    path = os.path.join(ROOT, relative_path)
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


images_api = load_module("premier_images_api_test", os.path.join("api", "images.py"))


class PublicImageUrlTests(unittest.TestCase):
    def setUp(self):
        self.image_id = "0123456789abcdef0123456789abcdef"
        self.headers = {
            "Host": "premiere-ops.vercel.app",
            "X-Forwarded-Proto": "https",
        }

    def test_jpeg_public_url_has_real_file_extension(self):
        self.assertEqual(
            images_api.public_url(self.headers, self.image_id, "image/jpeg"),
            f"https://premiere-ops.vercel.app/media/{self.image_id}.jpg",
        )

    def test_public_url_uses_matching_png_and_webp_extensions(self):
        self.assertTrue(
            images_api.public_url(self.headers, self.image_id, "image/png").endswith(".png")
        )
        self.assertTrue(
            images_api.public_url(self.headers, self.image_id, "image/webp").endswith(".webp")
        )

    def test_media_filename_maps_back_to_database_id(self):
        self.assertEqual(images_api._image_id(f"{self.image_id}.jpg"), self.image_id)
        self.assertEqual(images_api._image_id(f"{self.image_id}.png"), self.image_id)
        self.assertEqual(images_api._image_id(f"{self.image_id}.webp"), self.image_id)

    def test_rejects_invalid_image_ids(self):
        self.assertEqual(images_api._image_id("../secret.jpg"), "")
        self.assertEqual(images_api._image_id("not-an-image-id.jpg"), "")


if __name__ == "__main__":
    unittest.main()
