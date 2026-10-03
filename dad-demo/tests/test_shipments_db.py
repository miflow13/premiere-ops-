"""Shared-shipment revision protocol against a real Postgres.

Set PREMIER_TEST_DATABASE_URL to run these (CI provides a service container).
They exercise the actual handler: FOR UPDATE revision check, tombstones, and
server-side immutability of completed shipments.
"""
import json
import os
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import handler_harness as harness

TEST_DB = os.getenv("PREMIER_TEST_DATABASE_URL", "").strip()


def snapshot(manifest_id="manifest-db-1", **overrides):
    base = {
        "manifestId": manifest_id,
        "shipmentName": "DB shipment",
        "sourceFilename": "db.xlsx",
        "importedAt": "2026-10-01T10:00:00Z",
        "units": [{"model": "A1", "msrp": 100, "premier": 90, "photos": {"front": True}}],
        "enrichment": {"A1": {"status": "found"}},
        "workflow": {},
    }
    base.update(overrides)
    return base


@unittest.skipUnless(TEST_DB, "PREMIER_TEST_DATABASE_URL is not set")
class ShipmentRevisionProtocolTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.env = patch.dict(
            os.environ,
            {"DATABASE_URL": TEST_DB, "POSTGRES_URL": "", "PREMIER_APP_PASSWORD": "db-test-password"},
            clear=False,
        )
        cls.env.start()
        cls.shipments = harness.load_api_module("premier_shipments_db_test", "shipments.py")
        cls.auth_guard = harness.load_root_module("premier_auth_guard_db_test", "auth_guard.py")
        cls.db = sys.modules[cls.shipments.connect.__module__]

    @classmethod
    def tearDownClass(cls):
        cls.env.stop()

    def setUp(self):
        with self.db.connect() as conn:
            self.db.ensure_schema(conn)
            with conn.cursor() as cur:
                cur.execute("DELETE FROM premier_shipments")
                cur.execute("DELETE FROM premier_shipment_tombstones")
            conn.commit()

    def post(self, snap, base_revision=None):
        body = {"snapshot": snap}
        if base_revision is not None:
            body["base_revision"] = base_revision
        return harness.call(
            self.shipments.handler, "POST", "/api/shipments", body, harness.session_headers(self.auth_guard)
        )

    def get(self, manifest_id):
        return harness.call(
            self.shipments.handler,
            "GET",
            f"/api/shipments?id={manifest_id}",
            None,
            harness.session_headers(self.auth_guard),
        )

    def delete(self, manifest_id):
        return harness.call(
            self.shipments.handler,
            "DELETE",
            f"/api/shipments?id={manifest_id}",
            None,
            harness.session_headers(self.auth_guard),
        )

    def test_unauthenticated_requests_are_rejected_with_explicit_marker(self):
        response = harness.call(self.shipments.handler, "POST", "/api/shipments", {"snapshot": snapshot()})
        self.assertEqual(response.status, 401)
        self.assertFalse(response.json["authenticated"])

    def test_first_save_then_stale_revision_conflicts_and_matching_revision_wins(self):
        first = self.post(snapshot())
        self.assertEqual(first.status, 200, first.body)
        revision = first.json["shipment"]["savedAt"]
        self.assertTrue(revision)

        stale = self.post(snapshot(shipmentName="stale phone"), base_revision="2020-01-01T00:00:00+00:00")
        self.assertEqual(stale.status, 409)
        self.assertTrue(stale.json["conflict"])
        self.assertEqual(stale.json["shipment"]["snapshot"]["shipmentName"], "DB shipment")

        missing = self.post(snapshot(shipmentName="no revision at all"))
        self.assertEqual(missing.status, 409)

        fresh = self.post(snapshot(shipmentName="desktop edit"), base_revision=revision)
        self.assertEqual(fresh.status, 200, fresh.body)
        self.assertNotEqual(fresh.json["shipment"]["savedAt"], revision)
        self.assertEqual(self.get("manifest-db-1").json["shipment"]["shipmentName"], "desktop edit")

    def test_completed_shipment_is_immutable_on_the_server(self):
        first = self.post(snapshot())
        revision = first.json["shipment"]["savedAt"]
        done = self.post(
            snapshot(workflow={"syncedAt": "2026-10-02T00:00:00Z", "completedAt": "2026-10-02T00:00:00Z"}),
            base_revision=revision,
        )
        self.assertEqual(done.status, 200)
        done_revision = done.json["shipment"]["savedAt"]

        reopen = self.post(snapshot(shipmentName="reopened by stale device"), base_revision=done_revision)
        self.assertEqual(reopen.status, 200)
        self.assertTrue(reopen.json["immutable"])
        self.assertEqual(reopen.json["shipment"]["snapshot"]["shipmentName"], "DB shipment")
        self.assertEqual(reopen.json["shipment"]["savedAt"], done_revision)
        self.assertEqual(self.get("manifest-db-1").json["shipment"]["status"], "Complete")

    def test_deleted_shipment_cannot_be_recreated_by_a_stale_client(self):
        self.post(snapshot())
        gone = self.delete("manifest-db-1")
        self.assertEqual(gone.status, 200)
        self.assertTrue(gone.json["deleted"])

        self.assertEqual(self.get("manifest-db-1").status, 410)
        resurrect = self.post(snapshot())
        self.assertEqual(resurrect.status, 410)
        self.assertTrue(resurrect.json["deleted"])

        listing = harness.call(
            self.shipments.handler, "GET", "/api/shipments", None, harness.session_headers(self.auth_guard)
        )
        self.assertIn("manifest-db-1", listing.json["deleted_ids"])
        self.assertEqual(listing.json["shipments"], [])

    def test_unknown_shipment_is_404_not_410(self):
        self.assertEqual(self.get("never-existed").status, 404)


if __name__ == "__main__":
    unittest.main()
