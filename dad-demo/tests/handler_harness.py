"""Call a Vercel-style BaseHTTPRequestHandler subclass without a socket.

The API handlers only use ``self.headers``, ``self.path``, ``self.rfile`` and
``self.wfile`` plus the ``send_response`` / ``send_header`` / ``end_headers``
trio, so a fake request object is enough to exercise them end to end.
"""
import importlib.util
import io
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
API = os.path.join(ROOT, "api")


def load_api_module(name, filename):
    spec = importlib.util.spec_from_file_location(name, os.path.join(API, filename))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_root_module(name, filename):
    spec = importlib.util.spec_from_file_location(name, os.path.join(ROOT, filename))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class Response:
    def __init__(self):
        self.status = None
        self.headers = {}
        self.body = b""

    @property
    def json(self):
        return json.loads(self.body.decode() or "null")


def call(handler_class, method, path="/", body=None, headers=None):
    """Invoke ``do_<METHOD>`` on ``handler_class`` and return a Response."""
    request = handler_class.__new__(handler_class)
    raw = b""
    if body is not None:
        raw = body if isinstance(body, bytes) else json.dumps(body).encode()
    merged = {"Host": "premier.test"}
    merged.update(headers or {})
    if raw and "content-length" not in {k.lower() for k in merged}:
        merged["content-length"] = str(len(raw))
    request.headers = merged
    request.path = path
    request.rfile = io.BytesIO(raw)
    request.wfile = io.BytesIO()
    request.command = method
    request.request_version = "HTTP/1.1"
    request.client_address = ("127.0.0.1", 0)
    response = Response()
    request.send_response = lambda status, *_: setattr(response, "status", status)
    request.send_header = lambda key, value: response.headers.__setitem__(key, value)
    request.end_headers = lambda: None
    request.log_message = lambda *args, **kwargs: None
    getattr(request, f"do_{method}")()
    response.body = request.wfile.getvalue()
    return response


def session_headers(auth_guard, extra=None):
    """Headers carrying a valid Premier session cookie for ``auth_guard``."""
    cookie, _ = auth_guard.session_cookie({"Host": "premier.test"})
    value = cookie.split(";", 1)[0]
    out = {"Cookie": value}
    out.update(extra or {})
    return out
