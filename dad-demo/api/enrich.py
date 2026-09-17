from http.server import BaseHTTPRequestHandler
import json, re, urllib.parse, urllib.request, html
UA = "Mozilla/5.0 (compatible; PremierIntakeDemo/1.0; +https://premierappliancesolution.com)"
RETAIL_HINTS = ("homedepot.","lowes.","bestbuy.","walmart.","amazon.","ebay.","ajmadison.","appliancesconnection.","wayfair.")
def fetch(url, timeout=7, max_bytes=1200000):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Language":"en-US,en;q=0.8"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = resp.read(max_bytes)
        return data.decode("utf-8","ignore"), resp.headers.get("content-type","")
def strip_tags(s):
    s = re.sub(r"<script[\s\S]*?</script>|<style[\s\S]*?</style>", " ", s, flags=re.I)
    s = re.sub(r"<[^>]+>", " ", s)
    return re.sub(r"\s+", " ", html.unescape(s)).strip()
def search_web(model, hint):
    q = f'"{model}" appliance {hint}'.strip()
    url = "https://html.duckduckgo.com/html/?" + urllib.parse.urlencode({"q":q})
    page,_ = fetch(url, timeout=6, max_bytes=700000)
    links=[]
    for m in re.finditer(r'class="result__a"[^>]*href="([^"]+)"', page, flags=re.I):
        href=html.unescape(m.group(1))
        if href.startswith("//"): href="https:"+href
        parsed=urllib.parse.urlparse(href)
        if "duckduckgo.com" in parsed.netloc and parsed.path.startswith("/l/"):
            qs=urllib.parse.parse_qs(parsed.query); href=qs.get("uddg",[href])[0]
        if href.startswith("http") and href not in links: links.append(href)
    return links[:8]
def flatten_jsonld(obj):
    if isinstance(obj, dict):
        yield obj
        for v in obj.values(): yield from flatten_jsonld(v)
    elif isinstance(obj, list):
        for v in obj: yield from flatten_jsonld(v)
def product_jsonld(page):
    scripts = re.findall(r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>([\s\S]*?)</script>', page, flags=re.I)
    for raw in scripts:
        try: data=json.loads(html.unescape(raw).strip())
        except: continue
        for obj in flatten_jsonld(data):
            typ=obj.get("@type"); types=typ if isinstance(typ,list) else [typ]
            if any(str(t).lower()=="product" for t in types if t): return obj
    return None
def brand_value(v):
    if isinstance(v,str): return v
    if isinstance(v,dict): return v.get("name") or ""
    return ""
def image_value(v):
    if isinstance(v,str): return v
    if isinstance(v,list) and v: return image_value(v[0])
    if isinstance(v,dict): return v.get("url") or ""
    return ""
def extract_specs(page, product):
    specs={}; props=(product or {}).get("additionalProperty")
    if isinstance(props,dict): props=[props]
    if isinstance(props,list):
        for p in props:
            if isinstance(p,dict):
                name=str(p.get("name") or p.get("propertyID") or "").strip(); value=p.get("value")
                if name and value not in (None,"") and len(specs)<14: specs[name]=strip_tags(str(value))[:180]
    if len(specs)<8:
        for m in re.finditer(r"<tr[^>]*>\s*<(?:th|td)[^>]*>([\s\S]{1,180}?)</(?:th|td)>\s*<td[^>]*>([\s\S]{1,260}?)</td>", page, flags=re.I):
            k,v=strip_tags(m.group(1)),strip_tags(m.group(2))
            if 2<=len(k)<=70 and 1<=len(v)<=180 and k.lower() not in ("price","quantity","sku") and k not in specs:
                specs[k]=v
                if len(specs)>=14: break
    return specs
def meta(page, key):
    for p in [rf'<meta[^>]+property=["\']{re.escape(key)}["\'][^>]+content=["\']([^"\']+)["\']',rf'<meta[^>]+name=["\']{re.escape(key)}["\'][^>]+content=["\']([^"\']+)["\']']:
        m=re.search(p,page,flags=re.I)
        if m:return html.unescape(m.group(1)).strip()
    return ""
def evaluate(url, model):
    page,_=fetch(url); text=strip_tags(page); mlow=model.lower(); product=product_jsonld(page)
    title=(product or {}).get("name") or meta(page,"og:title")
    if not title:
        m=re.search(r"<title[^>]*>([\s\S]*?)</title>",page,flags=re.I); title=strip_tags(m.group(1)) if m else ""
    desc=(product or {}).get("description") or meta(page,"og:description") or meta(page,"description")
    brand=brand_value((product or {}).get("brand")); specs=extract_specs(page,product); host=urllib.parse.urlparse(url).netloc.lower().replace("www.","")
    exact=mlow in text.lower() or mlow in url.lower() or mlow in str(title).lower(); score=(8 if exact else 0)+(4 if product else 0)+(min(len(specs),8)/2)
    if any(x in host for x in RETAIL_HINTS): score-=2
    return {"score":score,"exact":exact,"title":strip_tags(str(title))[:220],"description":strip_tags(str(desc))[:1200],"brand":strip_tags(str(brand))[:80],"specs":specs,"source_url":url,"source_host":host,"image":image_value((product or {}).get("image"))}
class handler(BaseHTTPRequestHandler):
    def _json(self,status,payload):
        body=json.dumps(payload).encode(); self.send_response(status); self.send_header("Content-Type","application/json"); self.send_header("Cache-Control","s-maxage=86400, stale-while-revalidate=604800"); self.send_header("Content-Length",str(len(body))); self.end_headers(); self.wfile.write(body)
    def do_POST(self):
        try:
            length=int(self.headers.get("content-length","0")); data=json.loads(self.rfile.read(length) or b"{}"); model=re.sub(r"\s+","",str(data.get("model") or "").upper())[:80]; hint=str(data.get("hint") or "")[:300]
            if not model:return self._json(400,{"error":"model is required"})
            candidates=search_web(model,hint); best=None
            for url in candidates[:6]:
                try:
                    item=evaluate(url,model)
                    if best is None or item["score"]>best["score"]: best=item
                    if item["exact"] and item["score"]>=12: break
                except Exception: continue
            if not best:return self._json(200,{"status":"not_found","model":model,"confidence":"low","specs":{}})
            status="found" if best["exact"] and (best["title"] or best["description"]) else "review"; confidence="high" if best["exact"] and best["score"]>=12 else "medium" if best["exact"] else "low"
            return self._json(200,{"status":status,"model":model,"confidence":confidence,**{k:v for k,v in best.items() if k not in ("score","exact")}})
        except Exception as e:return self._json(500,{"status":"not_found","error":str(e),"specs":{}})