from http.server import BaseHTTPRequestHandler
import base64
import json
import os
import re
import sys
import urllib.parse
import uuid

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from auth_guard import session_valid, write_enabled
from db import configured, connect, ensure_schema

MAX_BODY = 4 * 1024 * 1024
MAX_IMAGE = 3 * 1024 * 1024
ALLOWED_TYPES = {"image/jpeg", "image/png", "image/webp"}


def retention_days():
    try:
        value = int(os.getenv("PREMIER_IMAGE_RETENTION_DAYS", "30"))
    except ValueError:
        value = 30
    return max(1, min(value, 365))


def cleanup_expired(cur):
    cur.execute(
        """
        DELETE FROM premier_product_images
        WHERE created_at < NOW() - make_interval(days => %s)
        """,
        (retention_days(),),
    )


def public_url(headers, image_id):
    proto = str(headers.get("X-Forwarded-Proto") or "https").split(",")[0].strip()
    host = str(headers.get("X-Forwarded-Host") or headers.get("Host") or "").split(",")[0].strip()
    if not host:
        return ""
    return f"{proto}://{host}/api/images?id={urllib.parse.quote(image_id)}"


class handler(BaseHTTPRequestHandler):
    def _json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_image(self, image_id, body=True):
        if not configured():
            self.send_response(404)
            self.end_headers()
            return
        try:
            with connect() as conn:
                ensure_schema(conn)
                with conn.cursor() as cur:
                    cur.execute(
                        "SELECT filename, content_type, image_data FROM premier_product_images WHERE id = %s",
                        (image_id,),
                    )
                    row = cur.fetchone()
            if not row:
                self.send_response(404)
                self.end_headers()
                return
            data = bytes(row["image_data"])
            self.send_response(200)
            self.send_header("Content-Type", row["content_type"])
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "public, max-age=31536000, immutable")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            if body:
                self.wfile.write(data)
        except Exception:
            self.send_response(500)
            self.end_headers()

    def do_GET(self):
        query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        image_id = str((query.get("id") or [""])[0]).strip()
        if not image_id:
            return self._json(400, {"error": "Missing image id."})
        return self._read_image(image_id, True)

    def do_HEAD(self):
        query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        image_id = str((query.get("id") or [""])[0]).strip()
        if not image_id:
            self.send_response(400)
            self.end_headers()
            return
        return self._read_image(image_id, False)

    def do_POST(self):
        if not session_valid(self.headers):
            return self._json(401, {"error": "Sign in to Premier Intake first."})
        if not write_enabled():
            return self._json(403, {"error": "Live WooCommerce editing is locked."})
        if not configured():
            return self._json(503, {"error": "Shared image storage is not configured."})
        try:
            length = int(self.headers.get("content-length", "0"))
            if length <= 0 or length > MAX_BODY:
                return self._json(413, {"error": "Image upload is too large."})
            payload = json.loads(self.rfile.read(length) or b"{}")
            data_url = str(payload.get("data_url") or "")
            match = re.match(r"^data:(image/(?:jpeg|png|webp));base64,(.+)$", data_url, re.I | re.S)
            if not match:
                return self._json(400, {"error": "Upload a JPEG, PNG, or WebP image."})
            content_type = match.group(1).lower()
            if content_type not in ALLOWED_TYPES:
                return self._json(400, {"error": "Unsupported image type."})
            raw = base64.b64decode(match.group(2), validate=True)
            if not raw or len(raw) > MAX_IMAGE:
                return self._json(413, {"error": "Image must be under 3 MB after processing."})
            image_id = uuid.uuid4().hex
            filename = str(payload.get("filename") or "product-photo")[:180]
            with connect() as conn:
                ensure_schema(conn)
                with conn.cursor() as cur:
                    cleanup_expired(cur)
                    cur.execute(
                        """
                        INSERT INTO premier_product_images (id, filename, content_type, image_data)
                        VALUES (%s, %s, %s, %s)
                        """,
                        (image_id, filename, content_type, raw),
                    )
                conn.commit()
            return self._json(200, {
                "id": image_id,
                "url": public_url(self.headers, image_id),
                "content_type": content_type,
                "bytes": len(raw),
                "retention_days": retention_days(),
            })
        except Exception as exc:
            return self._json(500, {"error": f"Could not save image: {exc}"})

    def do_DELETE(self):
        if not session_valid(self.headers):
            return self._json(401, {"error": "Sign in to Premier Intake first."})
        if not write_enabled():
            return self._json(403, {"error": "Live WooCommerce editing is locked."})
        query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        image_id = str((query.get("id") or [""])[0]).strip()
        if not image_id:
            return self._json(400, {"error": "Missing image id."})
        try:
            with connect() as conn:
                ensure_schema(conn)
                with conn.cursor() as cur:
                    cur.execute("DELETE FROM premier_product_images WHERE id = %s RETURNING id", (image_id,))
                    row = cur.fetchone()
                conn.commit()
            return self._json(200, {"deleted": bool(row), "id": image_id})
        except Exception as exc:
            return self._json(500, {"error": f"Could not delete image: {exc}"})
