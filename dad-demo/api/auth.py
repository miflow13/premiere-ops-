from http.server import BaseHTTPRequestHandler
import hmac
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from auth_guard import (
    app_secret,
    clear_cookie,
    configured,
    listing_write_enabled,
    session_cookie,
    session_valid,
    write_enabled,
)
from premier_log import REQUEST_ID_HEADER, log, new_request_id


class handler(BaseHTTPRequestHandler):
    def _request_id(self):
        if not getattr(self, "premier_request_id", ""):
            self.premier_request_id = new_request_id()
        return self.premier_request_id

    def _json(self, status, payload, cookie=None):
        request_id = self._request_id()
        if isinstance(payload, dict) and status >= 400 and "request_id" not in payload:
            payload = {**payload, "request_id": request_id}
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header(REQUEST_ID_HEADER, request_id)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store, max-age=0")
        self.send_header("X-Content-Type-Options", "nosniff")
        if cookie is not None:
            self.send_header("Set-Cookie", cookie)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        is_configured = configured()
        authenticated = is_configured and session_valid(self.headers)
        return self._json(
            200,
            {
                "configured": is_configured,
                "authenticated": authenticated,
                "user": "Premier Staff" if authenticated else "",
                "listing_writes_enabled": listing_write_enabled(),
                "shipment_writes_enabled": write_enabled(),
            },
        )

    def do_POST(self):
        if not configured():
            return self._json(
                503,
                {
                    "configured": False,
                    "authenticated": False,
                    "error": "Premier Intake login is not configured.",
                },
            )

        try:
            length = int(self.headers.get("content-length", "0"))
            data = json.loads(self.rfile.read(length) or b"{}")
        except Exception:
            data = {}

        supplied = str(data.get("password") or "")
        if not hmac.compare_digest(supplied, app_secret()):
            # Slow repeated guessing a little without leaking which part failed.
            log("auth.failed", request_id=self._request_id())
            time.sleep(0.35)
            return self._json(
                401,
                {
                    "configured": True,
                    "authenticated": False,
                    "error": "Incorrect password.",
                },
            )

        cookie, expiry = session_cookie(self.headers)
        log("auth.login", request_id=self._request_id(), expires_at=expiry)
        return self._json(
            200,
            {
                "configured": True,
                "authenticated": True,
                "user": "Premier Staff",
                "expires_at": expiry,
            },
            cookie,
        )

    def do_DELETE(self):
        return self._json(
            200,
            {"authenticated": False},
            clear_cookie(self.headers),
        )
