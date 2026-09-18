from http.server import BaseHTTPRequestHandler
import html, json, os, re, sys, urllib.error, urllib.parse, urllib.request
from html.parser import HTMLParser

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from auth_guard import session_valid

UA="Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/153 Safari/537.36"
BRANDS={
 "whirlpool":("whirlpool.com",),"maytag":("maytag.com",),"kitchenaid":("kitchenaid.com",),
 "amana":("amana.com",),"jennair":("jennair.com",),"jenn-air":("jennair.com",),
 "ge profile":("geappliances.com",),"ge":("geappliances.com",),"cafe":("cafeappliances.com",),
 "café":("cafeappliances.com",),"frigidaire":("frigidaire.com",),"electrolux":("electrolux.com",),
 "lg":("lg.com",),"samsung":("samsung.com",),"bosch":("bosch-home.com",),
 "miele":("mieleusa.com",),"haier":("haierappliances.com",),
}
WHIRLPOOL_FAMILY={"whirlpool.com","maytag.com","kitchenaid.com","amana.com","jennair.com"}
DOMAIN_BRAND={d:b.title() for b,ds in BRANDS.items() for d in ds}
DOMAIN_BRAND.update({"kitchenaid.com":"KitchenAid","jennair.com":"JennAir","geappliances.com":"GE Appliances","cafeappliances.com":"Café","lg.com":"LG"})
BAD=("facebook.","instagram.","pinterest.","youtube.","tiktok.")
RETAIL=("homedepot.","lowes.","bestbuy.","walmart.","amazon.","ebay.","ajmadison.")

def fetch(url,timeout=5,max_bytes=1500000,headers=None):
 h={"User-Agent":UA,"Accept-Language":"en-US,en;q=0.8","Accept":"text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8"}
 if headers:h.update(headers)
 req=urllib.request.Request(url,headers=h)
 with urllib.request.urlopen(req,timeout=timeout) as r:return r.read(max_bytes).decode("utf-8","ignore"),r.headers.get("content-type","")

def fetch_resilient(url):
 try:return (*fetch(url),"direct")
 except Exception as a:
  try:
   h={"Accept":"text/plain"};key=os.getenv("JINA_API_KEY","").strip()
   if key:h["Authorization"]=f"Bearer {key}"
   return (*fetch("https://r.jina.ai/"+url,8,1500000,h),"reader")
  except Exception as b:raise RuntimeError(f"direct={type(a).__name__};reader={type(b).__name__}")

def clean(s):
 s=re.sub(r"<script[\s\S]*?</script>|<style[\s\S]*?</style>"," ",s or "",flags=re.I)
 s=re.sub(r"<[^>]+>"," ",s);s=re.sub(r"[`*_>#|]+"," ",s)
 return re.sub(r"\s+"," ",html.unescape(s)).strip()

def infer_domains(hint):
 h=(hint or "").lower();out=[]
 for b in sorted(BRANDS,key=len,reverse=True):
  if re.search(r"\b"+re.escape(b)+r"\b",h):
   for d in BRANDS[b]:
    if d not in out:out.append(d)
 return out

def manufacturer_urls(model,hint):
 out=[];domains=infer_domains(hint)
 for d in domains:
  base=f"https://www.{d}"
  if d in WHIRLPOOL_FAMILY:
   out += [f"{base}/owners-center-pdp.{model}{s}.html" for s in ("","00","01")]
  elif d=="geappliances.com":out += [f"{base}/appliance/{model}",f"{base}/ge/service-and-support/literature.htm?search={urllib.parse.quote(model)}"]
  elif d=="lg.com":out += [f"{base}/us/search?q={urllib.parse.quote(model)}"]
  elif d=="samsung.com":out += [f"{base}/us/search/searchMain/?searchTerm={urllib.parse.quote(model)}"]
  elif d=="bosch-home.com":out += [f"{base}/us/en/search-result?search={urllib.parse.quote(model)}"]
  elif d=="mieleusa.com":out += [f"{base}/e/search-{urllib.parse.quote(model)}"]
  else:out += [f"{base}/search?q={urllib.parse.quote(model)}"]
 return list(dict.fromkeys(out)),domains

def meta(page,key):
 for p in [rf'<meta[^>]+property=["\']{re.escape(key)}["\'][^>]+content=["\']([^"\']+)',rf'<meta[^>]+name=["\']{re.escape(key)}["\'][^>]+content=["\']([^"\']+)']:
  m=re.search(p,page,re.I)
  if m:return html.unescape(m.group(1)).strip()
 return ""

def jsonld_product(page):
 for raw in re.findall(r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>([\s\S]*?)</script>',page,re.I):
  try:data=json.loads(html.unescape(raw).strip())
  except:continue
  stack=data if isinstance(data,list) else [data]
  while stack:
   x=stack.pop()
   if isinstance(x,list):stack.extend(x);continue
   if not isinstance(x,dict):continue
   typ=x.get("@type");types=typ if isinstance(typ,list) else [typ]
   if any(str(t).lower()=="product" for t in types if t):return x
   for v in x.values():
    if isinstance(v,(dict,list)):stack.append(v)
 return None

def markdown_title(page):
 m=re.search(r"(?mi)^Title:\s*(.+)$",page)
 if m:return m.group(1).strip()
 m=re.search(r"(?m)^#\s+(.+)$",page)
 return m.group(1).strip() if m else ""

def overview(page):
 m=re.search(r"(?is)(?:^|\n)#{1,3}\s*Overview\s*\n(.+?)(?=\n#{1,3}\s|\Z)",page)
 if m:return clean(m.group(1))[:1400]
 text=clean(page);m=re.search(r"\bOverview\b\s+(.{60,1800}?)(?:\bFeatures\b|\bSpecifications\b|\bReviews\b|$)",text,re.I)
 return clean(m.group(1))[:1400] if m else ""

def specs(page):
 text=clean(page);out={}
 pats={
  "Height":r"\b(?:Height|H)\s*:?-?\s*([0-9]+(?:\.[0-9]+)?(?:[-/][0-9]+)?\s*(?:in(?:ches)?|\"))",
  "Width":r"\b(?:Width|W)\s*:?-?\s*([0-9]+(?:\.[0-9]+)?(?:[-/][0-9]+)?\s*(?:in(?:ches)?|\"))",
  "Depth":r"\b(?:Depth|D)\s*:?-?\s*([0-9]+(?:\.[0-9]+)?(?:[-/][0-9]+)?\s*(?:in(?:ches)?|\"))",
  "Capacity":r"\b(?:Capacity\s*:?-?\s*)?([0-9]+(?:\.[0-9]+)?\s*(?:cu\.?\s*ft\.?|cubic feet))",
 }
 for k,p in pats.items():
  m=re.search(p,text,re.I)
  if m:out[k]=m.group(1).strip()
 if re.search(r"\bENERGY\s*STAR\b",text,re.I):out["ENERGY STAR"]="Yes"
 return out

def evaluate(url,page,domains,via):
 product=jsonld_product(page) if "<script" in page.lower() else None
 title=(product or {}).get("name") or meta(page,"og:title")
 if not title:
  m=re.search(r"<title[^>]*>([\s\S]*?)</title>",page,re.I);title=clean(m.group(1)) if m else markdown_title(page)
 desc=(product or {}).get("description") or meta(page,"og:description") or meta(page,"description") or overview(page)
 brand=(product or {}).get("brand","")
 if isinstance(brand,dict):brand=brand.get("name","")
 host=urllib.parse.urlparse(url).netloc.lower().replace("www.","")
 if not brand:
  for d,b in DOMAIN_BRAND.items():
   if d in host:brand=b;break
 text=clean(page).lower();mlow=model_placeholder=""
 return {"title":clean(str(title))[:220],"description":clean(str(desc))[:1400],"brand":clean(str(brand))[:80],"specs":specs(page),"source_url":url,"source_host":host,"text":text,"product":product or {},"via":via}

def scored(item,model,domains):
 m=model.lower();p=item["product"]
 exact=m in item["text"] or m in item["source_url"].lower() or m in item["title"].lower() or any(m in str(p.get(k,"")).lower() for k in ("model","sku","mpn"))
 score=(15 if exact else 0)+(5 if p else 0)+(3 if item["description"] else 0)+min(len(item["specs"]),8)*.6+(7 if any(d in item["source_host"] for d in domains) else 0)-(1.5 if any(x in item["source_host"] for x in RETAIL) else 0)
 return exact,score

def direct_lookup(model,hint):
 urls,domains=manufacturer_urls(model,hint);best=None;diag=[]
 for url in urls[:4]:
  try:
   page,_,via=fetch_resilient(url);item=evaluate(url,page,domains,via);exact,score=scored(item,model,domains);item.update(exact=exact,score=score)
   diag.append(f"manufacturer:{urllib.parse.urlparse(url).netloc}:{via}:{'match' if exact else 'miss'}")
   if best is None or score>best["score"]:best=item
   if exact:break
  except urllib.error.HTTPError as e:diag.append(f"manufacturer:HTTP{e.code}")
  except Exception as e:diag.append(f"manufacturer:{type(e).__name__}")
 return best,domains,diag

class LP(HTMLParser):
 def __init__(self):super().__init__();self.links=[]
 def handle_starttag(self,tag,attrs):
  if tag.lower()=="a":
   h=dict(attrs).get("href")
   if h:self.links.append(html.unescape(h))

def links_from(page):
 if "<a" in page.lower():
  p=LP();
  try:p.feed(page)
  except:pass
  raw=p.links
 else:raw=re.findall(r"https?://[^\s)\]>\"']+",page)
 out=[]
 for u in raw:
  if u.startswith("//"):u="https:"+u
  q=urllib.parse.urlparse(u)
  if q.scheme in ("http","https") and q.netloc and not any(x in q.netloc.lower() for x in BAD) and u not in out:out.append(u)
 return out

def fallback(model,hint,domains):
 q=f'"{model}" appliance {hint}'.strip();diag=[];urls=[]
 key=os.getenv("JINA_API_KEY","").strip()
 if key:
  try:
   page,_=fetch("https://s.jina.ai/?"+urllib.parse.urlencode({"q":q}),8,1200000,{"Authorization":f"Bearer {key}"});urls=links_from(page);diag.append(f"jina:{len(urls)}")
  except Exception as e:diag.append(f"jina:{type(e).__name__}")
 else:diag.append("jina:no-key")
 for name,url in [("bing","https://www.bing.com/search?"+urllib.parse.urlencode({"q":q,"count":"8"})),("ddg","https://lite.duckduckgo.com/lite/?"+urllib.parse.urlencode({"q":q}))]:
  if urls:break
  try:
   page,_=fetch(url,5,900000);urls=links_from(page);diag.append(f"{name}:{len(urls)}")
  except Exception as e:diag.append(f"{name}:{type(e).__name__}")
 urls=[u for u in urls if "bing.com" not in u and "duckduckgo.com" not in u]
 urls=list(dict.fromkeys(urls));urls.sort(key=lambda u:(0 if any(d in urllib.parse.urlparse(u).netloc.lower() for d in domains) else 1,0 if model.lower() in u.lower() else 1))
 return urls[:5],diag

def resolve(model,hint):
 best,domains,diag=direct_lookup(model,hint)
 if not best or not best.get("exact"):
  urls,d=fallback(model,hint,domains);diag+=d
  for u in urls:
   try:
    page,_,via=fetch_resilient(u);item=evaluate(u,page,domains,via);exact,score=scored(item,model,domains);item.update(exact=exact,score=score)
    if best is None or score>best.get("score",-999):best=item
    if exact and score>=18:break
   except:pass
 if not best or not best.get("exact"):return {"status":"not_found","model":model,"confidence":"low","specs":{},"diagnostic":"; ".join(diag)[:900]}
 return {"status":"found" if best["title"] or best["description"] else "review","model":model,"confidence":"high" if best["score"]>=20 else "medium","title":best["title"],"description":best["description"],"brand":best["brand"],"specs":best["specs"],"source_url":best["source_url"],"source_host":best["source_host"],"lookup_via":best["via"],"diagnostic":"; ".join(diag)[:900]}

class handler(BaseHTTPRequestHandler):
 def sendj(self,status,payload):
  body=json.dumps(payload).encode();self.send_response(status);self.send_header("Content-Type","application/json");self.send_header("Cache-Control","no-store");self.send_header("Content-Length",str(len(body)));self.end_headers();self.wfile.write(body)
 def do_GET(self):
  if not session_valid(self.headers):
   return self.sendj(401,{"status":"error","authenticated":False,"error":"Sign in to Premier Intake first.","specs":{}})
  try:
   q=urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query);model=re.sub(r"\s+","",q.get("model",[""])[0].upper())[:80];hint=q.get("hint",[""])[0][:400]
   self.sendj(200,resolve(model,hint) if model else {"error":"model is required"})
  except Exception as e:self.sendj(500,{"status":"error","error":f"{type(e).__name__}: {e}","specs":{}})
 def do_POST(self):
  if not session_valid(self.headers):
   return self.sendj(401,{"status":"error","authenticated":False,"error":"Sign in to Premier Intake first.","specs":{}})
  try:
   data=json.loads(self.rfile.read(int(self.headers.get("content-length","0"))) or b"{}");model=re.sub(r"\s+","",str(data.get("model") or "").upper())[:80];hint=str(data.get("hint") or "")[:400]
   self.sendj(200,resolve(model,hint) if model else {"error":"model is required"})
  except Exception as e:self.sendj(500,{"status":"error","error":f"{type(e).__name__}: {e}","specs":{}})
