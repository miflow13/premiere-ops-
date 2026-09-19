from http.server import BaseHTTPRequestHandler
import base64
import json
import os
import re
import socket
import sys
import urllib.error
import urllib.request
import uuid

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from auth_guard import session_valid

MAX_BODY = 5 * 1024 * 1024
MAX_IMAGE = 3 * 1024 * 1024
ALLOWED_TYPES = {"image/jpeg", "image/png", "image/webp"}
OPENAI_URL = "https://api.openai.com/v1/images/edits"

SHOWCASE_PROMPT = """Create a premium ecommerce showcase photograph using the uploaded appliance photo as the source of truth.

The appliance itself must remain recognizably the SAME physical unit. Preserve the visible door count, door and drawer layout, handles, dispenser openings, control panels, finish/color, proportions, trim, brand marks, visible scratches, dents, blemishes, and other identifying details. Do not add product features, remove visible damage, invent accessories, or turn it into a different model.

Regenerate the surrounding scene so the appliance is naturally photographed in a sleek modern display setting: warm light-gray architectural concrete / microcement wall, a refined white marble architectural panel or slab detail behind or beside the appliance, and a clean polished concrete or stone floor. Make the appliance sit naturally on the floor with physically believable contact shadows, reflections, camera perspective, vertical lines, and lighting. Correct awkward phone-camera perspective where helpful while preserving the appliance's visible orientation.

Commercial appliance photography, realistic materials, soft natural studio lighting, uncluttered, upscale but believable, no people, no other appliances competing with the subject, no decorative text, no fake sale signs, no added logos. Center the appliance with comfortable breathing room for a square ecommerce listing image."""

def _json_bytes(payload):
    return json.dumps(payload).encode("utf-8")

def _parse_data_url(value):
    match = re.match(r"^data:(image/(?:jpeg|png|webp));base64,(.+)$", str(value or ""), re.I | re.S)
    if not match:
        raise ValueError("Upload a JPEG, PNG, or WebP appliance photo.")
    content_type = match.group(1).lower()
    if content_type not in ALLOWED_TYPES:
        raise ValueError("Unsupported image type.")
    try:
        raw = base64.b64decode(match.group(2), validate=True)
    except Exception as exc:
        raise ValueError("The appliance photo could not be decoded.") from exc
    if not raw:
        raise ValueError("The appliance photo is empty.")
    if len(raw) > MAX_IMAGE:
        raise ValueError("The appliance photo must be under 3 MB after processing.")
    return raw, content_type

def _extension(content_type):
    return {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}.get(content_type, "jpg")

def _part(boundary, name, value, filename=None, content_type=None):
    lines = [f"--{boundary}\r\n"]
    disposition = f'Content-Disposition: form-data; name="{name}"'
    if filename:
        disposition += f'; filename="{filename}"'
    lines.append(disposition + "\r\n")
    if content_type:
        lines.append(f"Content-Type: {content_type}\r\n")
    lines.append("\r\n")
    head = "".join(lines).encode("utf-8")
    body = value if isinstance(value, (bytes, bytearray)) else str(value).encode("utf-8")
    return head + body + b"\r\n"

def _multipart(raw, content_type, model, quality):
    boundary = "PremierShowcase" + uuid.uuid4().hex
    chunks = [
        _part(boundary, "model", model),
        _part(boundary, "prompt", SHOWCASE_PROMPT),
        _part(boundary, "size", "1024x1024"),
        _part(boundary, "quality", quality),
        _part(boundary, "output_format", "jpeg"),
        _part(boundary, "output_compression", "88"),
        _part(boundary, "n", "1"),
        _part(boundary, "image", raw, f"appliance.{_extension(content_type)}", content_type),
        f"--{boundary}--\r\n".encode("utf-8"),
    ]
    return b"".join(chunks), boundary

def _openai_error(exc):
    try:
        payload = json.loads(exc.read().decode("utf-8", errors="replace"))
        message = str((payload.get("error") or {}).get("message") or "").strip()
        if message:
            return message
    except Exception:
        pass
    return str(getattr(exc, "reason", "") or exc)

class handler(BaseHTTPRequestHandler):
    def _json(self, status, payload):
        body = _json_bytes(payload)
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store, max-age=0")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if not session_valid(self.headers):
            return self._json(401, {"authenticated": False, "error": "Sign in to Premier Intake first."})

        api_key = os.getenv("OPENAI_API_KEY", "").strip()
        if not api_key:
            return self._json(503, {
                "configured": False,
                "error": "AI Showcase is not configured yet. Add OPENAI_API_KEY to the Vercel project."
            })

        try:
            length = int(self.headers.get("content-length", "0"))
            if length <= 0 or length > MAX_BODY:
                return self._json(413, {"error": "The appliance photo upload is too large."})
            payload = json.loads(self.rfile.read(length) or b"{}")
            raw, content_type = _parse_data_url(payload.get("data_url"))
            model = os.getenv("PREMIER_AI_IMAGE_MODEL", "gpt-image-2").strip() or "gpt-image-2"
            quality = str(payload.get("quality") or os.getenv("PREMIER_AI_IMAGE_QUALITY", "medium")).strip().lower()
            if quality not in {"low", "medium", "high"}:
                quality = "medium"

            body, boundary = _multipart(raw, content_type, model, quality)
            req = urllib.request.Request(
                OPENAI_URL,
                data=body,
                method="POST",
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": f"multipart/form-data; boundary={boundary}",
                    "Accept": "application/json",
                    "User-Agent": "PremierOps/1.0",
                },
            )
            with urllib.request.urlopen(req, timeout=55) as resp:
                result = json.loads(resp.read().decode("utf-8"))

            images = result.get("data") or []
            generated = str((images[0] if images else {}).get("b64_json") or "").strip()
            if not generated:
                raise RuntimeError("The image service returned no showcase image.")

            return self._json(200, {
                "configured": True,
                "data_url": f"data:image/jpeg;base64,{generated}",
                "content_type": "image/jpeg",
                "model": model,
                "quality": quality,
                "style": "modern-marble-concrete",
            })
        except ValueError as exc:
            return self._json(400, {"error": str(exc)})
        except urllib.error.HTTPError as exc:
            return self._json(502, {"error": f"AI showcase generation failed: {_openai_error(exc)}"})
        except (urllib.error.URLError, socket.timeout, TimeoutError) as exc:
            return self._json(504, {"error": "AI showcase generation took too long. Try the photo again."})
        except Exception as exc:
            return self._json(500, {"error": f"Could not create AI showcase: {exc}"})
