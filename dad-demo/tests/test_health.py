import os
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import handler_harness as harness

health = harness.load_api_module("premier_health_test", "health.py")
auth_guard = harness.load_root_module("premier_auth_guard_health_test", "auth_guard.py")

ENV = {
    "VERCEL_ENV": "production",
    "WC_WRITE_ENABLED": "true",
    "PREMIER_PRODUCTION_WRITES_ENABLED": "",
    "PREMIER_APP_PASSWORD": "test-password",
    "WC_BASE_URL": "https://store.test",
    "WC_CONSUMER_KEY": "ck",
    "WC_CONSUMER_SECRET": "cs",
    "DATABASE_URL": "",
    "POSTGRES_URL": "",
}


class HealthTests(unittest.TestCase):
    def test_shallow_health_reports_configuration_and_write_gates_without_auth(self):
        with patch.dict(os.environ, ENV, clear=False):
            response = harness.call(health.handler, "GET", "/api/health")
        self.assertEqual(response.status, 200)
        body = response.json
        self.assertTrue(body["ok"])
        self.assertTrue(body["login_configured"])
        self.assertFalse(body["database_configured"])
        self.assertTrue(body["woocommerce_configured"])
        self.assertTrue(body["listing_writes_enabled"])
        self.assertFalse(body["shipment_writes_enabled"])
        self.assertTrue(body["production_read_only"])
        self.assertNotIn("database_ok", body)
        self.assertTrue(response.headers.get(health.REQUEST_ID_HEADER))

    def test_deep_health_requires_a_session(self):
        with patch.dict(os.environ, ENV, clear=False):
            response = harness.call(health.handler, "GET", "/api/health?deep=1")
        self.assertEqual(response.status, 401)
        self.assertFalse(response.json["authenticated"])

    def test_deep_health_fails_when_a_configured_dependency_is_down(self):
        with patch.dict(os.environ, ENV, clear=False):
            with patch.object(health, "check_database", return_value=(None, "not configured")):
                with patch.object(health, "check_woocommerce", return_value=(False, "HTTPError 401")):
                    response = harness.call(
                        health.handler, "GET", "/api/health?deep=1", None, harness.session_headers(auth_guard)
                    )
        self.assertEqual(response.status, 503)
        body = response.json
        self.assertFalse(body["ok"])
        self.assertFalse(body["woocommerce_ok"])
        self.assertIsNone(body["database_ok"])
        self.assertEqual(body["woocommerce_detail"], "HTTPError 401")

    def test_deep_health_passes_when_dependencies_answer(self):
        with patch.dict(os.environ, ENV, clear=False):
            with patch.object(health, "check_database", return_value=(True, "12 ms")):
                with patch.object(health, "check_woocommerce", return_value=(True, "140 ms")):
                    response = harness.call(
                        health.handler, "GET", "/api/health?deep=1", None, harness.session_headers(auth_guard)
                    )
        self.assertEqual(response.status, 200)
        self.assertTrue(response.json["ok"])


if __name__ == "__main__":
    unittest.main()
