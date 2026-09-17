from http.server import BaseHTTPRequestHandler
import os, json, base64, urllib.request


def html_description(description, features, specs):
    parts=[]
    if description:
        parts.append(f"<h3>About this product</h3><p>{description}</p>")
    if features:
        items="".join(f"<li>{item}</li>" for item in list(features)[:10])
        parts.append(f"<h3>Key features</h3><ul>{items}</ul>")
    if specs:
        rows="".join(f"<tr><th>{k}</th><td>{v}</td></tr>" for k,v in list(specs.items())[:24])
        parts.append(f"<h3>Specifications</h3><table><tbody>{rows}</tbody></table>")
    return "".join(parts)


class handler(BaseHTTPRequestHandler):
    def _json(self,status,payload):
        body=json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        try:
            length=int(self.headers.get("content-length","0"))
            data=json.loads(self.rfile.read(length) or b"{}")
            base=os.getenv("WC_BASE_URL","").rstrip("/")
            ck=os.getenv("WC_CONSUMER_KEY","")
            cs=os.getenv("WC_CONSUMER_SECRET","")
            product={
                "name":data.get("title") or data.get("model") or "Appliance",
                "type":"simple",
                "status":"draft",
                "sku":data.get("model") or "",
                "description":html_description(data.get("description") or "",data.get("features") or [],data.get("specs") or {}),
                "regular_price":str(data.get("regular_price") or ""),
                "manage_stock":True,
                "stock_quantity":int(data.get("quantity") or 1)
            }
            if data.get("sale_price") not in (None,""):
                product["sale_price"]=str(data.get("sale_price"))

            researched_images=[]
            for src in [data.get("image_url"), *(data.get("images") or [])]:
                if src and src not in researched_images and str(src).startswith(("http://","https://")):
                    researched_images.append(src)
            if researched_images:
                product["images"]=[{"src":src} for src in researched_images[:8]]

            if not(base and ck and cs):
                return self._json(200,{"live":False,"demo":True,"status":"draft","payload":product,"message":"WooCommerce credentials are not configured; this is a safe draft simulation."})

            url=base+"/wp-json/wc/v3/products"
            body=json.dumps(product).encode()
            token=base64.b64encode(f"{ck}:{cs}".encode()).decode()
            req=urllib.request.Request(url,data=body,method="POST",headers={"Content-Type":"application/json","Authorization":"Basic "+token,"User-Agent":"PremierIntake/1.0"})
            with urllib.request.urlopen(req,timeout=12) as resp:
                result=json.loads(resp.read().decode())
            return self._json(200,{"live":True,"demo":False,"status":"draft","id":result.get("id"),"permalink":result.get("permalink"),"name":result.get("name")})
        except Exception as e:
            return self._json(500,{"live":False,"error":str(e)})
