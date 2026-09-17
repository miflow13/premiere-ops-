from http.server import BaseHTTPRequestHandler
import base64
import hashlib
import hmac
import json
import os
import time

COOKIE_NAME = "premier_session"
SESSION_SECONDS = 12 * 60 * 60


def _secret():
    return os.getenv("PREMIER_APP_PASSWORD", "")


def _sign(expiry):
    secret = _secret().encode()
    return hmac.new(secret, str(expiry).encode(), hashlib.sha256).hexdigest()


def _token(expiry):
    raw = f"{expiry}:{_sign(expiry)}".encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _valid(token):
    if not token or not _secret():
        return False
    try:
        padded = token + "=" * (-len(token) % 4)
        raw = base64.urlsafe_b64decode(padded.encode()).decode()
        expiry_text, signature = raw.split(":", 1)
        expiry = int(expiry_text)
        if expiry < int(time.time()):
            return False
        return hmac.compare_digest(signature, _sign(expiry))
    except Exception:
        return False


def _cookie(headers):
    raw = headers.get("Cookie", "")
    for part in raw.split(";"):
        name, sep, value = part.strip().partition("=")
        if sep and name == COOKIE_NAME:
            return value
    return ""


class handler(BaseHTTPRequestHandler):
    def _json(self, status, payload, cookie=None):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        if cookie is not None:
            self.send_header("Set-Cookie", cookie)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        configured = bool(_secret())
        authenticated = configured and _valid(_cookie(self.headers))
        return self._json(200, {"configured": configured, "authenticated": authenticated})

    def do_POST(self):
        if not _secret():
            return self._json(503, {"configured": False, "authenticated": False, "error": "App password is not configured."})
        try:
            length = int(self.headers.get("content-length", "0"))
            data = json.loads(self.rfile.read(length) or b"{}")
        except Exception:
            data = {}
        supplied = str(data.get("password") or "")
        if not hmac.compare_digest(supplied, _secret()):
            return self._json(401, {"configured": True, "authenticated": False, "error": "Incorrect password."})
        expiry = int(time.time()) + SESSION_SECONDS
        cookie = f"{COOKIE_NAME}={_token(expiry)}; Path=/; Max-Age={SESSION_SECONDS}; HttpOnly; Secure; SameSite=Strict"
        return self._json(200, {"configured": True, "authenticated": True, "expires_at": expiry}, cookie)

    def do_DELETE(self):
        cookie = f"{COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict"
        return self._json(200, {"authenticated": False}, cookie)
