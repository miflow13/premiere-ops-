"""Image storage retention against a real Postgres (PREMIER_TEST_DATABASE_URL)."""
import os
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import handler_harness as harness

TEST_DB = os.getenv("PREMIER_TEST_DATABASE_URL", "").strip()
PIXEL_PNG = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
)


@unittest.skipUnless(TEST_DB, "PREMIER_TEST_DATABASE_URL is not set")
class ImageRetentionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.env = patch.dict(
            os.environ,
            {"DATABASE_URL": TEST_DB, "POSTGRES_URL": "", "PREMIER_APP_PASSWORD": "db-test-password", "WC_WRITE_ENABLED": "true"},
            clear=False,
        )
        cls.env.start()
        cls.images = harness.load_api_module("premier_images_db_test", "images.py")
        cls.auth_guard = harness.load_root_module("premier_auth_guard_images_test", "auth_guard.py")
        cls.db = sys.modules[cls.images.connect.__module__]

    @classmethod
    def tearDownClass(cls):
        cls.env.stop()

    def setUp(self):
        with self.db.connect() as conn:
            self.db.ensure_schema(conn)
            with conn.cursor() as cur:
                cur.execute("DELETE FROM premier_product_images")
                cur.execute(
                    """
                    INSERT INTO premier_product_images (id, filename, content_type, image_data, created_at)
                    VALUES ('0' * 32, 'old.jpg', 'image/jpeg', '\\x00'::bytea, NOW() - INTERVAL '45 days'),
                           ('1' * 32, 'recent.jpg', 'image/jpeg', '\\x00'::bytea, NOW() - INTERVAL '2 days')
                    """.replace("'0' * 32", "'" + "0" * 32 + "'").replace("'1' * 32", "'" + "1" * 32 + "'")
                )
            conn.commit()

    def _ids(self):
        with self.db.connect() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT id FROM premier_product_images ORDER BY created_at")
                return [row["id"] for row in cur.fetchall()]

    def test_upload_purges_images_past_the_retention_window(self):
        response = harness.call(
            self.images.handler,
            "POST",
            "/api/images",
            {"filename": "new.png", "data_url": "data:image/png;base64," + PIXEL_PNG},
            harness.session_headers(self.auth_guard, {"Host": "premier.test"}),
        )
        self.assertEqual(response.status, 200, response.body)
        ids = self._ids()
        self.assertNotIn("0" * 32, ids)
        self.assertIn("1" * 32, ids)
        self.assertIn(response.json["id"], ids)

    def test_retention_window_is_configurable(self):
        with patch.dict(os.environ, {"PREMIER_IMAGE_RETENTION_DAYS": "1"}, clear=False):
            with self.db.connect() as conn:
                with conn.cursor() as cur:
                    purged = self.images.purge_expired_images(cur)
                conn.commit()
        self.assertEqual(purged, 2)
        self.assertEqual(self._ids(), [])
