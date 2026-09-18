from http.server import BaseHTTPRequestHandler
import base64
import binascii
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from auth_guard import session_valid
from manifest_parser import manifest_from_bytes

MAX_BODY = 4 * 1024 * 1024
MAX_FILE = 2_800_000


class handler(BaseHTTPRequestHandler):
    def _json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if not session_valid(self.headers):
            return self._json(401, {"error": "Sign in to Premier Intake first."})

        try:
            length = int(self.headers.get("content-length", "0"))
        except ValueError:
            length = 0

        if length <= 0 or length > MAX_BODY:
            return self._json(
                413,
                {"error": "Manifest upload is too large. Keep the Excel/CSV file under about 2.8 MB."},
            )

        try:
            payload = json.loads(self.rfile.read(length) or b"{}")
            filename = str(payload.get("filename") or "").strip()
            encoded = str(payload.get("data_base64") or "").strip()
            if not filename or not encoded:
                return self._json(400, {"error": "Choose a manifest file first."})

            try:
                raw = base64.b64decode(encoded, validate=True)
            except (binascii.Error, ValueError):
                return self._json(400, {"error": "Manifest upload could not be decoded."})

            if not raw or len(raw) > MAX_FILE:
                return self._json(
                    413,
                    {"error": "Manifest file is too large. Keep it under about 2.8 MB."},
                )

            result = manifest_from_bytes(filename, raw)
            return self._json(200, result)
        except ValueError as exc:
            return self._json(400, {"error": str(exc)})
        except Exception as exc:
            return self._json(500, {"error": f"Could not read manifest: {exc}"})
