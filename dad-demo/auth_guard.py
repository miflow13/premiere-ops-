import base64
import hashlib
import hmac
import os
import time

COOKIE_NAME = "premier_session"
SESSION_SECONDS = 12 * 60 * 60


def app_secret():
    return os.getenv("PREMIER_APP_PASSWORD", "").strip()


def configured():
    return bool(app_secret())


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


# Production stays read-only by default so workflow QA cannot mutate the live store.
def production_read_only():
    """Keep production safe for workflow testing unless an explicit override is enabled."""
    if os.getenv("VERCEL_ENV", "").strip().lower() != "production":
        return False
    override = os.getenv("PREMIER_PRODUCTION_WRITES_ENABLED", "").strip().lower()
    return override not in {"1", "true", "yes", "on"}


def wc_write_flag_enabled():
    raw = os.getenv("WC_WRITE_ENABLED", "").strip().lower()
    return raw in {"1", "true", "yes", "on"}


def listing_write_enabled():
    """Allow signed-in Website Inventory maintenance when the Woo write flag is enabled.

    This intentionally does not use the production shipment-write override. It keeps
    routine listing maintenance available while the manifest publishing path can
    remain in safe testing mode.
    """
    return wc_write_flag_enabled()


def write_enabled():
    if production_read_only():
        return False
    return wc_write_flag_enabled()
