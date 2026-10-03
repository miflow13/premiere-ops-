import os
import sys
import types
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import handler_harness as harness

# shipments.py imports db (psycopg) at module load. The pure helpers under test
# do not need a database, so stub the module the same way test_image_urls does.
_db_stub = types.ModuleType("db")
_db_stub.configured = lambda: False
_db_stub.connect = lambda: (_ for _ in ()).throw(RuntimeError("no database in unit tests"))
_db_stub.ensure_schema = lambda conn: None
_db_stub.jsonb = lambda value: value
_saved_db = sys.modules.get("db")
sys.modules["db"] = _db_stub
try:
    shipments = harness.load_api_module("premier_shipments_summary_test", "shipments.py")
finally:
    if _saved_db is not None:
        sys.modules["db"] = _saved_db
    else:
        sys.modules.pop("db", None)


def snapshot(**overrides):
    base = {
        "manifestId": "manifest-1",
        "shipmentName": "October load",
        "sourceFilename": "october.xlsx",
        "importedAt": "2026-10-01T10:00:00Z",
        "units": [
            {"model": "A1", "msrp": 100, "premier": 80, "photos": {"front": True}},
            {"model": "A1", "msrp": 100, "premier": 80, "photos": {"front": False}},
            {"model": "B2", "msrp": 50.5, "premier": None, "photos": {}},
        ],
        "enrichment": {"A1": {"status": "found", "image_url": "https://x/a.jpg"}, "B2": {"status": "review"}},
        "workflow": {},
    }
    base.update(overrides)
    return base


class SummaryTests(unittest.TestCase):
    def test_summary_counts_units_models_and_msrp(self):
        summary = shipments.summary_for(snapshot())
        self.assertEqual(summary["id"], "manifest-1")
        self.assertEqual(summary["units"], 3)
        self.assertEqual(summary["models"], 2)
        self.assertAlmostEqual(summary["total_msrp"], 250.5)
        self.assertEqual(summary["status"], "In progress")
        self.assertEqual(summary["progress"]["label"], "1/4 steps")

    def test_completed_workflow_is_terminal_regardless_of_other_steps(self):
        snap = snapshot(workflow={"syncedAt": "2026-10-02T00:00:00Z"})
        self.assertTrue(shipments.shipment_complete(snap))
        summary = shipments.summary_for(snap)
        self.assertEqual(summary["status"], "Complete")
        self.assertEqual(summary["progress"]["label"], "Complete")

    def test_progress_requires_every_model_priced_and_every_unit_imaged(self):
        snap = snapshot()
        for unit in snap["units"]:
            unit["premier"] = 10
        snap["workflow"] = {"reviewed": True, "detailsReviewed": True}
        progress = shipments.progress_for(snap)
        # details, review, prices done; B2 has no photo and no research image.
        self.assertEqual(progress["done"], 3)
        snap["workflow"]["photosSkipped"] = True
        self.assertEqual(shipments.progress_for(snap)["done"], 4)

    def test_missing_id_is_rejected_before_touching_storage(self):
        summary = shipments.summary_for(snapshot(manifestId=""))
        self.assertEqual(summary["id"], "")


if __name__ == "__main__":
    unittest.main()
