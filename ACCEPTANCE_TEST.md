# v0.6 Acceptance Test — PASSED

Tested against Premier's real `RC50 DD01 08242026 Manifest.xlsx`.

Results:

- ✅ 35 physical inventory units created
- ✅ 26 unique models identified
- ✅ Stable Premier unit IDs created (`PRI-000001`, etc.)
- ✅ Duplicate models remain separate physical units
- ✅ `WRS321SDHZ ×4` pricing update persisted to all four units
- ✅ Exact repeat manifest import was detected and did not duplicate inventory
- ✅ Saved shipment and pricing reloaded from SQLite
- ✅ `YOUR COST` remains internal application data

To rerun:

```bash
python acceptance_test.py "/path/to/RC50 DD01 08242026 Manifest.xlsx"
```
