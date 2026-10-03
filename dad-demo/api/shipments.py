from http.server import BaseHTTPRequestHandler
import json
import os
import sys
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from auth_guard import session_valid
from db import configured, connect, ensure_schema, jsonb
from premier_log import REQUEST_ID_HEADER, log, log_exception, new_request_id


MAX_BODY = 5 * 1024 * 1024
# History rows carry no snapshot, so a larger window is cheap. The client
# fetches a snapshot on demand when a record is opened.
DEFAULT_LIST_LIMIT = 200
MAX_LIST_LIMIT = 500
TOMBSTONE_LIMIT = 1000


def shipment_complete(snapshot):
    workflow = dict((snapshot or {}).get("workflow") or {})
    return bool(workflow.get("completedAt") or workflow.get("syncedAt"))


def progress_for(snapshot):
    units = list(snapshot.get("units") or [])
    enrichment = dict(snapshot.get("enrichment") or {})
    workflow = dict(snapshot.get("workflow") or {})
    models = []
    seen = set()
    for unit in units:
        model = str(unit.get("model") or "").strip()
        if model and model not in seen:
            seen.add(model)
            models.append(model)

    details = bool(workflow.get("detailsReviewed")) or all(
        str((enrichment.get(model) or {}).get("status") or "") in {"found", "review"}
        for model in models
    )
    review = bool(workflow.get("reviewed"))
    prices = all(
        next(
            (
                unit.get("premier")
                for unit in units
                if str(unit.get("model") or "").strip() == model
            ),
            None,
        )
        not in (None, "")
        for model in models
    )
    photos = bool(workflow.get("photosSkipped")) or all(
        bool((unit.get("photos") or {}).get("front"))
        or bool(
            (enrichment.get(str(unit.get("model") or "")) or {}).get("selected_image")
            or (enrichment.get(str(unit.get("model") or "")) or {}).get("image_url")
            or (enrichment.get(str(unit.get("model") or "")) or {}).get("image")
        )
        for unit in units
    )
    done = sum(bool(x) for x in (details, review, prices, photos))
    label = (
        "Complete"
        if workflow.get("completedAt") or workflow.get("syncedAt")
        else f"{done}/4 steps"
    )
    return {"done": done, "total": 4, "label": label}


def summary_for(snapshot):
    units = list(snapshot.get("units") or [])
    models = {
        str(unit.get("model") or "").strip()
        for unit in units
        if str(unit.get("model") or "").strip()
    }
    total_msrp = sum(float(unit.get("msrp") or 0) for unit in units)
    workflow = dict(snapshot.get("workflow") or {})
    status = (
        "Complete"
        if workflow.get("completedAt") or workflow.get("syncedAt")
        else snapshot.get("status")
        or "In progress"
    )
    return {
        "id": str(snapshot.get("manifestId") or "").strip(),
        "shipment_name": str(
            snapshot.get("shipmentName")
            or snapshot.get("sourceFilename")
            or "Shipment"
        )[:240],
        "source_filename": str(snapshot.get("sourceFilename") or "")[:300],
        "status": str(status)[:80],
        "imported_at": str(snapshot.get("importedAt") or "")[:80],
        "units": len(units),
        "models": len(models),
        "total_msrp": total_msrp,
        "progress": progress_for(snapshot),
    }


def row_view(row, include_snapshot=False):
    payload = {
        "id": row["id"],
        "shipmentName": row["shipment_name"],
        "sourceFilename": row["source_filename"],
        "status": row["status"],
        "importedAt": row["imported_at"],
        "savedAt": row["saved_at"].isoformat() if row["saved_at"] else "",
        "units": row["units"],
        "models": row["models"],
        "totalMsrp": float(row["total_msrp"] or 0),
        "progress": row["progress"] or {},
        "shared": True,
    }
    if include_snapshot:
        payload["snapshot"] = row["snapshot"]
    return payload


class handler(BaseHTTPRequestHandler):
    def _request_id(self):
        if not getattr(self, "premier_request_id", ""):
            self.premier_request_id = new_request_id()
        return self.premier_request_id

    def _json(self, status, payload):
        request_id = self._request_id()
        if isinstance(payload, dict) and status >= 400 and "request_id" not in payload:
            payload = {**payload, "request_id": request_id}
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header(REQUEST_ID_HEADER, request_id)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store, max-age=0")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self):
        if session_valid(self.headers):
            return True
        self._json(
            401,
            {"authenticated": False, "error": "Sign in to Premier Intake first."},
        )
        return False

    def do_GET(self):
        if not self._authorized():
            return
        if not configured():
            return self._json(
                200,
                {
                    "configured": False,
                    "shipments": [],
                    "message": "Shared shipment database is not configured yet.",
                },
            )

        parsed = urllib.parse.urlparse(self.path)
        query = urllib.parse.parse_qs(parsed.query)
        shipment_id = str((query.get("id") or [""])[0]).strip()
        try:
            limit = int((query.get("limit") or [DEFAULT_LIST_LIMIT])[0])
        except (TypeError, ValueError):
            limit = DEFAULT_LIST_LIMIT
        limit = max(1, min(MAX_LIST_LIMIT, limit))

        try:
            with connect() as conn:
                ensure_schema(conn)
                with conn.cursor() as cur:
                    if shipment_id:
                        cur.execute(
                            """
                            SELECT id, shipment_name, source_filename, status,
                                   imported_at, saved_at, units, models,
                                   total_msrp, progress, snapshot
                            FROM premier_shipments
                            WHERE id = %s
                            """,
                            (shipment_id,),
                        )
                        row = cur.fetchone()
                        if not row:
                            cur.execute(
                                "SELECT id FROM premier_shipment_tombstones WHERE id = %s",
                                (shipment_id,),
                            )
                            if cur.fetchone():
                                return self._json(
                                    410,
                                    {
                                        "deleted": True,
                                        "id": shipment_id,
                                        "error": "Shipment was deleted on another device.",
                                    },
                                )
                            return self._json(404, {"error": "Shipment not found."})
                        return self._json(
                            200,
                            {"configured": True, "shipment": row_view(row, True)},
                        )

                    cur.execute(
                        """
                        SELECT id, shipment_name, source_filename, status,
                               imported_at, saved_at, units, models,
                               total_msrp, progress
                        FROM premier_shipments
                        ORDER BY saved_at DESC
                        LIMIT %s
                        """,
                        (limit,),
                    )
                    rows = cur.fetchall()
                    cur.execute("SELECT COUNT(*) AS total FROM premier_shipments")
                    total = int((cur.fetchone() or {}).get("total") or 0)
                    cur.execute(
                        """
                        SELECT id
                        FROM premier_shipment_tombstones
                        ORDER BY deleted_at DESC
                        LIMIT %s
                        """,
                        (TOMBSTONE_LIMIT,),
                    )
                    deleted_ids = [row["id"] for row in cur.fetchall()]
                    return self._json(
                        200,
                        {
                            "configured": True,
                            "shipments": [row_view(row) for row in rows],
                            "deleted_ids": deleted_ids,
                            "total": total,
                            "limit": limit,
                        },
                    )
        except Exception as exc:
            log_exception("shipments.get", exc, self._request_id(), shipment_id=shipment_id)
            return self._json(
                500,
                {"configured": True, "error": f"Shared storage error: {exc}"},
            )

    def do_POST(self):
        if not self._authorized():
            return
        if not configured():
            return self._json(
                503,
                {
                    "configured": False,
                    "error": "Shared shipment database is not configured yet.",
                },
            )

        try:
            length = int(self.headers.get("content-length", "0"))
            if length <= 0 or length > MAX_BODY:
                return self._json(413, {"error": "Shipment snapshot is too large."})
            data = json.loads(self.rfile.read(length) or b"{}")
            snapshot = data.get("snapshot")
            if not isinstance(snapshot, dict):
                return self._json(400, {"error": "Missing shipment snapshot."})
            base_revision = str(
                data.get("base_revision")
                or snapshot.get("sharedRevision")
                or ""
            ).strip()
            summary = summary_for(snapshot)
            if not summary["id"]:
                return self._json(400, {"error": "Shipment is missing an ID."})

            with connect() as conn:
                ensure_schema(conn)
                with conn.cursor() as cur:
                    cur.execute(
                        "SELECT id FROM premier_shipment_tombstones WHERE id = %s",
                        (summary["id"],),
                    )
                    if cur.fetchone():
                        log("shipments.save", request_id=self._request_id(), shipment_id=summary["id"], outcome="deleted")
                        return self._json(
                            410,
                            {
                                "configured": True,
                                "deleted": True,
                                "id": summary["id"],
                                "error": "This shipment was deleted on another device and cannot be restored by a stale browser copy.",
                            },
                        )

                    # Lock the current revision before writing. A device may
                    # only update the revision it actually loaded. This keeps
                    # stale phones/tablets from overwriting newer work.
                    cur.execute(
                        """
                        SELECT id, shipment_name, source_filename, status,
                               imported_at, saved_at, units, models,
                               total_msrp, progress, snapshot
                        FROM premier_shipments
                        WHERE id = %s
                        FOR UPDATE
                        """,
                        (summary["id"],),
                    )
                    current = cur.fetchone()
                    if current:
                        # Completed shipments are documentation records. Never
                        # allow a stale browser/device to reopen or mutate them.
                        if shipment_complete(current["snapshot"]):
                            log("shipments.save", request_id=self._request_id(), shipment_id=summary["id"], outcome="immutable")
                            return self._json(
                                200,
                                {
                                    "configured": True,
                                    "saved": True,
                                    "immutable": True,
                                    "shipment": row_view(current, True),
                                },
                            )
                        current_revision = (
                            current["saved_at"].isoformat()
                            if current["saved_at"]
                            else ""
                        )
                        if not base_revision or base_revision != current_revision:
                            log(
                                "shipments.save",
                                request_id=self._request_id(),
                                shipment_id=summary["id"],
                                outcome="conflict",
                                base_revision=base_revision,
                                current_revision=current_revision,
                            )
                            return self._json(
                                409,
                                {
                                    "configured": True,
                                    "conflict": True,
                                    "error": "A newer version of this shipment was saved on another device.",
                                    "shipment": row_view(current, True),
                                },
                            )

                    cur.execute(
                        """
                        INSERT INTO premier_shipments (
                            id, shipment_name, source_filename, status,
                            imported_at, saved_at, units, models,
                            total_msrp, progress, snapshot, updated_at
                        )
                        VALUES (
                            %s, %s, %s, %s, %s, NOW(), %s, %s,
                            %s, %s, %s, NOW()
                        )
                        ON CONFLICT (id) DO UPDATE SET
                            shipment_name = EXCLUDED.shipment_name,
                            source_filename = EXCLUDED.source_filename,
                            status = EXCLUDED.status,
                            imported_at = EXCLUDED.imported_at,
                            saved_at = NOW(),
                            units = EXCLUDED.units,
                            models = EXCLUDED.models,
                            total_msrp = EXCLUDED.total_msrp,
                            progress = EXCLUDED.progress,
                            snapshot = EXCLUDED.snapshot,
                            updated_at = NOW()
                        RETURNING id, shipment_name, source_filename, status,
                                  imported_at, saved_at, units, models,
                                  total_msrp, progress
                        """,
                        (
                            summary["id"],
                            summary["shipment_name"],
                            summary["source_filename"],
                            summary["status"],
                            summary["imported_at"],
                            summary["units"],
                            summary["models"],
                            summary["total_msrp"],
                            jsonb(summary["progress"]),
                            jsonb(snapshot),
                        ),
                    )
                    row = cur.fetchone()
                conn.commit()

            log(
                "shipments.save",
                request_id=self._request_id(),
                shipment_id=summary["id"],
                outcome="saved",
                status=summary["status"],
                units=summary["units"],
                saved_at=row["saved_at"].isoformat() if row and row.get("saved_at") else "",
            )
            return self._json(
                200,
                {"configured": True, "saved": True, "shipment": row_view(row)},
            )
        except Exception as exc:
            log_exception("shipments.save", exc, self._request_id())
            return self._json(
                500,
                {"configured": True, "error": f"Could not save shipment: {exc}"},
            )

    def do_DELETE(self):
        if not self._authorized():
            return
        if not configured():
            return self._json(
                503,
                {
                    "configured": False,
                    "error": "Shared shipment database is not configured yet.",
                },
            )

        parsed = urllib.parse.urlparse(self.path)
        query = urllib.parse.parse_qs(parsed.query)
        shipment_id = str((query.get("id") or [""])[0]).strip()
        if not shipment_id:
            return self._json(400, {"error": "Missing shipment ID."})

        try:
            with connect() as conn:
                ensure_schema(conn)
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        INSERT INTO premier_shipment_tombstones (id, deleted_at)
                        VALUES (%s, NOW())
                        ON CONFLICT (id) DO UPDATE SET deleted_at = NOW()
                        """,
                        (shipment_id,),
                    )
                    cur.execute(
                        "DELETE FROM premier_shipments WHERE id = %s RETURNING id",
                        (shipment_id,),
                    )
                    deleted = cur.fetchone()
                conn.commit()
            log("shipments.delete", request_id=self._request_id(), shipment_id=shipment_id, existed=bool(deleted))
            return self._json(
                200,
                {"configured": True, "deleted": bool(deleted), "id": shipment_id},
            )
        except Exception as exc:
            log_exception("shipments.delete", exc, self._request_id(), shipment_id=shipment_id)
            return self._json(
                500,
                {"configured": True, "error": f"Could not delete shipment: {exc}"},
            )
