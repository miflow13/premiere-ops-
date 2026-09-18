import io
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(__file__))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from manifest_parser import manifest_from_bytes


class ManifestParserTests(unittest.TestCase):
    def test_csv_header_import_and_duplicate_units(self):
        raw = (
            "Brand,Item,Description,Model#,MSRP,YOUR COST\n"
            "Whirlpool,Refrigerator,Top Freezer,WRT518SZFM,$999.99,$550\n"
            "Whirlpool,Refrigerator,Top Freezer,WRT518SZFM,$999.99,$550\n"
        ).encode()
        result = manifest_from_bytes("shipment.csv", raw, imported_at="2026-09-18T00:00:00+00:00")
        self.assertEqual(result["shipmentName"], "shipment")
        self.assertEqual(len(result["units"]), 2)
        self.assertEqual(result["units"][0]["model"], "WRT518SZFM")
        self.assertEqual(result["units"][0]["msrp"], 999.99)
        self.assertEqual(result["units"][0]["cost"], 550.0)
        self.assertEqual(result["units"][1]["unitId"], "PRI-000002")

    def test_pattern_detects_model_column_without_named_header(self):
        raw = (
            "Thing,Whatever,Price\n"
            "Refrigerator,WRT518SZFM,999\n"
            "Washer,WTW4957PW,700\n"
            "Dryer,WED4950HW,650\n"
        ).encode()
        result = manifest_from_bytes("odd.csv", raw)
        self.assertEqual([unit["model"] for unit in result["units"]], ["WRT518SZFM", "WTW4957PW", "WED4950HW"])
        self.assertTrue(any("detected automatically" in issue for issue in result["issues"]))

    def test_xlsx_first_sheet_import(self):
        from openpyxl import Workbook

        workbook = Workbook()
        sheet = workbook.active
        sheet.append(["Manufacturer", "Product Type", "Model Number", "Retail Price", "Dealer Cost"])
        sheet.append(["GE", "Dishwasher", "GDP670SGVBB", 849, 460])
        buffer = io.BytesIO()
        workbook.save(buffer)
        workbook.close()

        result = manifest_from_bytes("load.xlsx", buffer.getvalue())
        unit = result["units"][0]
        self.assertEqual(unit["brand"], "GE")
        self.assertEqual(unit["item"], "Dishwasher")
        self.assertEqual(unit["model"], "GDP670SGVBB")
        self.assertEqual(unit["msrp"], 849.0)
        self.assertEqual(unit["cost"], 460.0)

    def test_rejects_manifest_without_model_values(self):
        raw = b"Item,Description,Price\nFridge,No model here,999\n"
        with self.assertRaisesRegex(ValueError, "model-number column"):
            manifest_from_bytes("bad.csv", raw)


if __name__ == "__main__":
    unittest.main()
