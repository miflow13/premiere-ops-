from http.server import BaseHTTPRequestHandler
import base64
import ipaddress
import json
import os
import re
import socket
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from auth_guard import session_valid, listing_write_enabled
from db import configured, connect, ensure_schema
from premier_log import REQUEST_ID_HEADER, log, log_exception, new_request_id

MAX_BODY = 4 * 1024 * 1024
# WooCommerce copies an image into its own media library when it imports the
# product, so Premier's copy only needs to outlive the sync and its retries.
DEFAULT_RETENTION_DAYS = 30
MAX_IMAGE = 3 * 1024 * 1024
ALLOWED_TYPES = {"image/jpeg", "image/png", "image/webp"}


def _public_image_url(value):
    try:
        parsed = urllib.parse.urlparse(str(value or "").strip())
        if parsed.scheme not in {"http", "https"}:
            return False
        host = (parsed.hostname or "").lower().rstrip(".")
        if not host or host == "localhost" or host.endswith(".local"):
            return False
        addresses = []
        try:
            addresses.append(ipaddress.ip_address(host))
        except ValueError:
            try:
                for info in socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM):
                    addresses.append(ipaddress.ip_address(info[4][0]))
            except OSError:
                return False
        for address in addresses:
            if (
                address.is_private
                or address.is_loopback
                or address.is_link_local
                or address.is_reserved
                or address.is_multicast
                or address.is_unspecified
            ):
                return False
        return bool(addresses)
    except Exception:
        return False


class _SafeImageRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not _public_image_url(newurl):
            raise ValueError("Image source redirected to a blocked location.")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _download_source_image(source_url):
    source_url = str(source_url or "").strip()
    if not _public_image_url(source_url):
        raise ValueError("Image source must be a public HTTP(S) URL.")
    req = urllib.request.Request(
        source_url,
        headers={
            "User-Agent": "PremierIntake/1.0",
            "Accept": "image/jpeg,image/png,image/webp,image/*;q=0.8",
        },
    )
    opener = urllib.request.build_opener(_SafeImageRedirect())
    with opener.open(req, timeout=10) as resp:
        final_url = resp.geturl()
        if not _public_image_url(final_url):
            raise ValueError("Image source resolved to a blocked location.")
        content_type = str(resp.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        if content_type not in ALLOWED_TYPES:
            raise ValueError("The searched photo is not a supported JPEG, PNG, or WebP image.")
        raw = resp.read(MAX_IMAGE + 1)
    if not raw:
        raise ValueError("The searched photo returned no image data.")
    if len(raw) > MAX_IMAGE:
        raise ValueError("The searched photo is larger than 3 MB.")
    return raw, content_type



def retention_days():
    raw = os.getenv("PREMIER_IMAGE_RETENTION_DAYS", "").strip()
    try:
        days = int(raw) if raw else DEFAULT_RETENTION_DAYS
    except ValueError:
        days = DEFAULT_RETENTION_DAYS
    return max(1, days)


def purge_expired_images(cur, days=None):
    """Delete stored images older than the retention window; returns the count."""
    days = retention_days() if days is None else max(1, int(days))
    cur.execute(
        """
        DELETE FROM premier_product_images
        WHERE created_at < NOW() - make_interval(days => %s)
        RETURNING id
        """,
        (days,),
    )
    return len(cur.fetchall())


def _image_extension(content_type):
    return {
        "image/jpeg": "jpg",
        "image/png": "png",
        "image/webp": "webp",
    }.get(str(content_type or "").lower(), "jpg")


def _image_id(value):
    raw = urllib.parse.unquote(str(value or "").strip()).split("/")[-1]
    raw = re.sub(r"\.(?:jpe?g|png|webp)$", "", raw, flags=re.I)
    return raw if re.fullmatch(r"[a-f0-9]{32}", raw, flags=re.I) else ""


def public_url(headers, image_id, content_type="image/jpeg"):
    proto = str(headers.get("X-Forwarded-Proto") or "https").split(",")[0].strip()
    host = str(headers.get("X-Forwarded-Host") or headers.get("Host") or "").split(",")[0].strip()
    image_id = _image_id(image_id)
    if not host or not image_id:
        return ""
    ext = _image_extension(content_type)
    return f"{proto}://{host}/media/{urllib.parse.quote(image_id)}.{ext}"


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
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_image(self, image_id, body=True):
        if not configured():
            self.send_response(404)
            self.end_headers()
            return
        headers_sent = False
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
            headers_sent = True
            self.send_response(200)
            self.send_header("Content-Type", row["content_type"])
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "public, max-age=31536000, immutable")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            if body:
                self.wfile.write(data)
        except Exception as exc:
            log_exception("images.read", exc, self._request_id(), image_id=image_id)
            if not headers_sent:
                self._json(500, {"error": "Could not read image."})

    def do_GET(self):
        query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        image_id = _image_id((query.get("id") or [""])[0])
        if not image_id:
            return self._json(400, {"error": "Missing image id."})
        return self._read_image(image_id, True)

    def do_HEAD(self):
        query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        image_id = _image_id((query.get("id") or [""])[0])
        if not image_id:
            self.send_response(400)
            self.end_headers()
            return
        return self._read_image(image_id, False)

    def do_POST(self):
        if not session_valid(self.headers):
            return self._json(401, {"authenticated": False, "error": "Sign in to Premier Intake first."})
        if not listing_write_enabled():
            return self._json(403, {"error": "Live WooCommerce editing is locked."})
        if not configured():
            return self._json(503, {"error": "Shared image storage is not configured."})
        try:
            length = int(self.headers.get("content-length", "0"))
            if length <= 0 or length > MAX_BODY:
                return self._json(413, {"error": "Image upload is too large."})
            payload = json.loads(self.rfile.read(length) or b"{}")
            source_url = str(payload.get("source_url") or "").strip()
            data_url = str(payload.get("data_url") or "")
            if source_url:
                raw, content_type = _download_source_image(source_url)
            else:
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
                    cur.execute(
                        """
                        INSERT INTO premier_product_images (id, filename, content_type, image_data)
                        VALUES (%s, %s, %s, %s)
                        """,
                        (image_id, filename, content_type, raw),
                    )
                    try:
                        purged = purge_expired_images(cur)
                    except Exception as exc:  # cleanup must never fail an upload
                        purged = 0
                        log_exception("images.purge", exc, self._request_id())
                conn.commit()
            log("images.upload", request_id=self._request_id(), image_id=image_id, bytes=len(raw), source="url" if source_url else "upload", purged=purged)
            return self._json(200, {
                "id": image_id,
                "url": public_url(self.headers, image_id, content_type),
                "content_type": content_type,
                "bytes": len(raw),
            })
        except (TimeoutError, socket.timeout) as exc:
            return self._json(504, {"error": "The searched photo source took too long to respond. Try another photo."})
        except urllib.error.URLError as exc:
            if isinstance(getattr(exc, "reason", None), (TimeoutError, socket.timeout)):
                return self._json(504, {"error": "The searched photo source took too long to respond. Try another photo."})
            return self._json(502, {"error": f"Could not download searched photo: {exc.reason or exc}"})
        except Exception as exc:
            log_exception("images.upload", exc, self._request_id())
            return self._json(500, {"error": f"Could not save image: {exc}"})

    def do_DELETE(self):
        if not session_valid(self.headers):
            return self._json(401, {"authenticated": False, "error": "Sign in to Premier Intake first."})
        if not listing_write_enabled():
            return self._json(403, {"error": "Live WooCommerce editing is locked."})
        query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        image_id = _image_id((query.get("id") or [""])[0])
        if not image_id:
            return self._json(400, {"error": "Missing image id."})
        try:
            with connect() as conn:
                ensure_schema(conn)
                with conn.cursor() as cur:
                    cur.execute("DELETE FROM premier_product_images WHERE id = %s RETURNING id", (image_id,))
                    row = cur.fetchone()
                conn.commit()
            log("images.delete", request_id=self._request_id(), image_id=image_id, existed=bool(row))
            return self._json(200, {"deleted": bool(row), "id": image_id})
        except Exception as exc:
            log_exception("images.delete", exc, self._request_id(), image_id=image_id)
            return self._json(500, {"error": f"Could not delete image: {exc}"})
