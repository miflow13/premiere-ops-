import base64
import hashlib
import hmac
import os
import time

COOKIE_NAME = "premier_session"
SESSION_SECONDS = 12 * 60 * 60


def app_secret():
    return os.getenv("PREMIER_APP_PASSWORD", "").strip()


def preview_auth_bypass():
    """Allow this UI-redesign branch to run without staff login on Vercel Preview only."""
    return (
        os.getenv("VERCEL_ENV", "").strip().lower() == "preview"
        and os.getenv("VERCEL_GIT_COMMIT_REF", "").strip()
        == "feat/dad-dashboard-dark-redesign"
    )


def configured():
    return preview_auth_bypass() or bool(app_secret())


def _sign(expiry):
    return hmac.new(
        app_secret().encode(),
        str(expiry).encode(),
        hashlib.sha256,
    ).hexdigest()


def make_token(expiry):
    raw = f"{expiry}:{_sign(expiry)}".encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def cookie_token(headers):
    raw = str(headers.get("Cookie", "") or "")
    for part in raw.split(";"):
        name, sep, value = part.strip().partition("=")
        if sep and name == COOKIE_NAME:
            return value
    return ""


def session_valid(headers):
    if preview_auth_bypass():
        return True
    secret = app_secret()
    token = cookie_token(headers)
    if not secret or not token:
        return False
    try:
        padded = token + "=" * (-len(token) % 4)
        raw = base64.urlsafe_b64decode(padded.encode()).decode()
        expiry_text, signature = raw.split(":", 1)
        expiry = int(expiry_text)
        if expiry < int(time.time()):
            return False
        expected = hmac.new(
            secret.encode(),
            str(expiry).encode(),
            hashlib.sha256,
        ).hexdigest()
        return hmac.compare_digest(signature, expected)
    except Exception:
        return False


def _secure_suffix(headers):
    host = str(headers.get("Host", "") or "").lower().split(":", 1)[0]
    if host in {"localhost", "127.0.0.1", "::1"}:
        return ""
    return "; Secure"


def session_cookie(headers):
    expiry = int(time.time()) + SESSION_SECONDS
    cookie = (
        f"{COOKIE_NAME}={make_token(expiry)}; Path=/; Max-Age={SESSION_SECONDS}; "
        f"HttpOnly; SameSite=Strict; Priority=High{_secure_suffix(headers)}"
    )
    return cookie, expiry


def clear_cookie(headers):
    return (
        f"{COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; "
        f"SameSite=Strict; Priority=High{_secure_suffix(headers)}"
    )


def write_enabled():
    # The auth-free redesign preview is deliberately read-only for WooCommerce.
    if preview_auth_bypass():
        return False
    raw = os.getenv("WC_WRITE_ENABLED", "").strip().lower()
    return raw in {"1", "true", "yes", "on"}
