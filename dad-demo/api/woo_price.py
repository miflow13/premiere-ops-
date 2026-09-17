from http.server import BaseHTTPRequestHandler
import base64
import json
import os
import urllib.parse
import urllib.request
import urllib.error


def wc_config():
    return (
        os.getenv("WC_BASE_URL", "").rstrip("/"),
        os.getenv("WC_CONSUMER_KEY", ""),
        os.getenv("WC_CONSUMER_SECRET", ""),
    )


def auth_header(key, secret):
    token = base64.b64encode(f"{key}:{secret}".encode()).decode()
    return "Basic " + token


def request_json(url, method="GET", payload=None):
    base, key, secret = wc_config()
    headers = {
        "Accept": "application/json",
        "Authorization": auth_header(key, secret),
        "User-Agent": "PremierIntake/1.0",
    }
    data = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload).encode()
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode())


def find_product(model):
    base, _, _ = wc_config()
    url = base + "/wp-json/wc/v3/products?" + urllib.parse.urlencode({"sku": model, "per_page": 10})
    products = request_json(url)
    if not isinstance(products, list):
        return None
    exact = next((p for p in products if str(p.get("sku", "")).upper() == model.upper()), None)
    return exact or (products[0] if products else None)


class handler(BaseHTTPRequestHandler):
    def send_json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        try:
            length = int(self.headers.get("content-length", "0"))
            data = json.loads(self.rfile.read(length) or b"{}")
            model = str(data.get("model") or "").strip().upper()
            regular = data.get("regular_price")
            sale = data.get("sale_price")
            if not model:
                return self.send_json(400, {"error": "model is required"})

            base, key, secret = wc_config()
            payload = {
                "regular_price": "" if regular in (None, "") else str(regular),
                "sale_price": "" if sale in (None, "") else str(sale),
            }

            if not (base and key and secret):
                return self.send_json(200, {
                    "live": False,
                    "demo": True,
                    "status": "simulated",
                    "model": model,
                    "regular_price": payload["regular_price"],
                    "sale_price": payload["sale_price"],
                    "message": "WooCommerce credentials are not configured; price change was simulated only.",
                })

            product = find_product(model)
            if not product:
                return self.send_json(404, {"live": True, "error": f"No WooCommerce product found with SKU {model}"})

            updated = request_json(
                base + f"/wp-json/wc/v3/products/{product['id']}",
                method="PUT",
                payload=payload,
            )
            return self.send_json(200, {
                "live": True,
                "demo": False,
                "status": "updated",
                "id": updated.get("id"),
                "model": model,
                "name": updated.get("name"),
                "regular_price": updated.get("regular_price"),
                "sale_price": updated.get("sale_price"),
                "permalink": updated.get("permalink"),
            })
        except urllib.error.HTTPError as e:
            detail = ""
            try:
                detail = e.read().decode("utf-8", "ignore")[:800]
            except Exception:
                pass
            self.send_json(e.code, {"live": True, "error": f"WooCommerce returned HTTP {e.code}", "detail": detail})
        except Exception as e:
            self.send_json(500, {"live": False, "error": f"{type(e).__name__}: {e}"})
