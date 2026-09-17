from http.server import BaseHTTPRequestHandler
import importlib.util
import json
import os
import re

# Reuse the proven exact-model lookup from enrich4, then do a second pass when
# the product copy or core dimensions are incomplete.
_here = os.path.dirname(__file__)
_spec = importlib.util.spec_from_file_location("premier_enrich4", os.path.join(_here, "enrich4.py"))
_base = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_base)


def _dimension_value(specs, kind):
    patterns = {
        "Height": [r"^product height", r"height to top of", r"^height$", r"overall height"],
        "Width": [r"^product width", r"^width$", r"overall width"],
        "Depth": [r"^product depth", r"depth \(including handles\)", r"^depth$", r"overall depth"],
    }
    entries = list((specs or {}).items())
    for pattern in patterns[kind]:
        hit = next(((k, v) for k, v in entries if re.search(pattern, str(k), re.I)), None)
        if hit and str(hit[1]).strip():
            return str(hit[1]).strip()
    return ""


def _normalize_dimensions(specs):
    specs = dict(specs or {})
    for kind in ("Height", "Width", "Depth"):
        value = _dimension_value(specs, kind)
        if value:
            specs[kind] = value
    return specs


def _good_about(text):
    text = str(text or "").strip()
    if len(text) < 90:
        return False
    bad = re.compile(r"owners? center|customer care|support|manual|register your product|service and support", re.I)
    return not bad.search(text)


def _needs_more(result):
    specs = result.get("specs") or {}
    return (not _good_about(result.get("description"))) or any(not _dimension_value(specs, k) for k in ("Height", "Width", "Depth"))


def resolve(model, hint):
    result = _base.resolve(model, hint)
    if result.get("status") != "found":
        return result

    result["specs"] = _normalize_dimensions(result.get("specs") or {})
    best_about = str(result.get("description") or "").strip()
    best_specs = dict(result.get("specs") or {})
    detail_sources = []

    if _needs_more(result):
        domains = _base.infer_domains(hint)
        urls, _ = _base.fallback_urls(model, hint, domains)
        for url in urls[:10]:
            try:
                page, _, via = _base.fetch_resilient(url)
                item = _base.evaluate(url, page, domains, via, model, hint)
                if not item.get("exact"):
                    continue
                detail_sources.append(item.get("source_url", url))
                candidate_specs = _normalize_dimensions(item.get("specs") or {})
                # Keep all additional exact-model specs rather than choosing only one page.
                for key, value in candidate_specs.items():
                    if key and value and key not in best_specs:
                        best_specs[key] = value
                candidate_about = str(item.get("description") or "").strip()
                if _good_about(candidate_about) and len(candidate_about) > len(best_about):
                    best_about = candidate_about
                if _good_about(best_about) and all(_dimension_value(best_specs, k) for k in ("Height", "Width", "Depth")):
                    break
            except Exception:
                continue

    result["specs"] = _normalize_dimensions(best_specs)
    if _good_about(best_about):
        result["description"] = best_about
    result["about_product"] = result.get("description") or ""
    result["dimensions"] = {
        "height": _dimension_value(result["specs"], "Height"),
        "width": _dimension_value(result["specs"], "Width"),
        "depth": _dimension_value(result["specs"], "Depth"),
    }
    if detail_sources:
        result["detail_sources"] = detail_sources[:5]
    return result


class handler(BaseHTTPRequestHandler):
    def _json(self, status, payload):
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
            model = re.sub(r"\s+", "", str(data.get("model") or "").upper())[:80]
            hint = " ".join(str(data.get(k) or "") for k in ("item", "description", "hint"))[:700]
            if not model:
                return self._json(400, {"error": "model is required"})
            self._json(200, resolve(model, hint))
        except Exception as exc:
            self._json(500, {"status": "error", "error": f"{type(exc).__name__}: {exc}", "features": [], "specs": {}, "images": [], "image_candidates": []})
