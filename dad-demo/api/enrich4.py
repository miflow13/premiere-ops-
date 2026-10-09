from http.server import BaseHTTPRequestHandler
import html, json, os, re, sys, urllib.error, urllib.parse, urllib.request
from html.parser import HTMLParser

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from auth_guard import session_valid
from product_text import clean_product_title, clean_product_description

UA="Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/153 Safari/537.36"
BRANDS={
 "whirlpool":("whirlpool.com",),"maytag":("maytag.com",),"kitchenaid":("kitchenaid.com",),"amana":("amana.com",),"jennair":("jennair.com",),"jenn-air":("jennair.com",),
 "ge profile":("geappliances.com",),"ge":("geappliances.com",),"cafe":("cafeappliances.com",),"café":("cafeappliances.com",),"frigidaire":("frigidaire.com",),"electrolux":("electrolux.com",),
 "lg":("lg.com",),"samsung":("samsung.com",),"bosch":("bosch-home.com",),"miele":("mieleusa.com",),"haier":("haierappliances.com",),
}
DOMAIN_BRAND={"whirlpool.com":"Whirlpool","maytag.com":"Maytag","kitchenaid.com":"KitchenAid","amana.com":"Amana","jennair.com":"JennAir","geappliances.com":"GE Appliances","cafeappliances.com":"Café","frigidaire.com":"Frigidaire","electrolux.com":"Electrolux","lg.com":"LG","samsung.com":"Samsung","bosch-home.com":"Bosch","mieleusa.com":"Miele","haierappliances.com":"Haier"}
WHIRLPOOL_FAMILY={"whirlpool.com","maytag.com","kitchenaid.com","amana.com","jennair.com"}
RETAILERS=("homedepot.com","lowes.com","bestbuy.com","ajmadison.com","appliancesconnection.com")
BAD_HOSTS=("facebook.","instagram.","pinterest.","youtube.","tiktok.")
BAD_TITLE=re.compile(r"customer care|owners? center|service\s*&\s*support|welcome to|support center|product help|owner support|search results?|manuals?",re.I)
APPLIANCE_WORDS=re.compile(r"refrigerator|fridge|freezer|range|oven|cooktop|dishwasher|washer|dryer|microwave|ice maker|hood|compactor|cu\.?\s*ft",re.I)
BAD_IMAGE=re.compile(
 r"logo|favicon|icon|sprite|badge|placeholder|energy.?star|tracking|pixel|loader|spinner|"
 r"banner|header|footer|social|avatar|lifestyle|room.?scene|kitchen.?scene|"
 r"promo(?:tion)?|advert(?:isement|ising)?|campaign|blog|article|recipe|"
 r"inspiration|(?:^|[/_.-])person(?:[/_.-]|$)|(?:^|[/_.-])people(?:[/_.-]|$)",
 re.I,
)


def fetch(url,timeout=7,max_bytes=1800000,headers=None):
 h={"User-Agent":UA,"Accept-Language":"en-US,en;q=0.8","Accept":"text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8"}
 if headers:h.update(headers)
 req=urllib.request.Request(url,headers=h)
 with urllib.request.urlopen(req,timeout=timeout) as r:return r.read(max_bytes).decode("utf-8","ignore"),r.headers.get("content-type","")


def fetch_resilient(url):
 try:return (*fetch(url),"direct")
 except Exception as direct:
  headers={"Accept":"text/plain"};key=os.getenv("JINA_API_KEY","").strip()
  if key:headers["Authorization"]=f"Bearer {key}"
  try:return (*fetch("https://r.jina.ai/"+url,10,1800000,headers),"reader")
  except Exception as reader:raise RuntimeError(f"direct={type(direct).__name__};reader={type(reader).__name__}")


def clean(v):
 v=re.sub(r"<script[\s\S]*?</script>|<style[\s\S]*?</style>"," ",v or "",flags=re.I);v=re.sub(r"<[^>]+>"," ",v);v=re.sub(r"[`*_>#|]+"," ",v)
 return re.sub(r"\s+"," ",html.unescape(v)).strip()


def meta(page,key):
 pats=[rf'<meta[^>]+property=["\']{re.escape(key)}["\'][^>]+content=["\']([^"\']+)',rf'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']{re.escape(key)}["\']',rf'<meta[^>]+name=["\']{re.escape(key)}["\'][^>]+content=["\']([^"\']+)',rf'<meta[^>]+content=["\']([^"\']+)["\'][^>]+name=["\']{re.escape(key)}["\']']
 for p in pats:
  m=re.search(p,page,re.I)
  if m:return html.unescape(m.group(1)).strip()
 return ""


def infer_domains(hint):
 h=(hint or "").lower();out=[]
 for brand in sorted(BRANDS,key=len,reverse=True):
  if re.search(r"\b"+re.escape(brand)+r"\b",h):
   for d in BRANDS[brand]:
    if d not in out:out.append(d)
 return out


def manufacturer_urls(model,hint):
 out=[];domains=infer_domains(hint)
 for d in domains:
  base=f"https://www.{d}"
  if d in WHIRLPOOL_FAMILY:out += [f"{base}/owners-center-pdp.{model}{s}.html" for s in ("","00","01")]
  elif d=="geappliances.com":out += [f"{base}/appliance/{model}",f"{base}/ge/service-and-support/literature.htm?search={urllib.parse.quote(model)}"]
  elif d=="frigidaire.com":out += [f"{base}/en/search?search={urllib.parse.quote(model)}"]
  elif d=="electrolux.com":out += [f"{base}/en/search/?q={urllib.parse.quote(model)}"]
  elif d=="lg.com":out += [f"{base}/us/search?q={urllib.parse.quote(model)}"]
  elif d=="samsung.com":out += [f"{base}/us/search/searchMain/?searchTerm={urllib.parse.quote(model)}"]
  elif d=="bosch-home.com":out += [f"{base}/us/en/search-result?search={urllib.parse.quote(model)}"]
  else:out += [f"{base}/search?q={urllib.parse.quote(model)}"]
 return list(dict.fromkeys(out)),domains


def flatten(obj):
 if isinstance(obj,dict):
  yield obj
  for v in obj.values():yield from flatten(v)
 elif isinstance(obj,list):
  for v in obj:yield from flatten(v)


def product_jsonld(page):
 for raw in re.findall(r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>([\s\S]*?)</script>',page,re.I):
  try:data=json.loads(html.unescape(raw).strip())
  except:continue
  for obj in flatten(data):
   typ=obj.get("@type");types=typ if isinstance(typ,list) else [typ]
   if any(str(t).lower()=="product" for t in types if t):return obj
 return None


def brand_value(v):
 if isinstance(v,str):return v
 if isinstance(v,dict):return v.get("name") or ""
 return ""


def image_values(v):
 out=[]
 if isinstance(v,str) and v.strip():out.append(v.strip())
 elif isinstance(v,list):
  for x in v:out+=image_values(x)
 elif isinstance(v,dict):
  out+=image_values(v.get("url"));out+=image_values(v.get("contentUrl"))
 return out


def abs_url(url,base):
 url=html.unescape(str(url or "")).strip()
 if not url or url.startswith(("data:","blob:")):return ""
 if url.startswith("//"):url="https:"+url
 return urllib.parse.urljoin(base,url)


def manifest_title(hint,brand,model):
 text=clean(hint)
 # Incoming hint contains Item + Description + combined hint, so collapse repeats.
 halves=[x.strip() for x in re.split(r"\s{2,}|\s+[-–—]\s+",text) if x.strip()]
 candidates=[x for x in halves if len(x)>10 and model.lower() not in x.lower()]
 if candidates:text=max(candidates,key=len)
 if brand:
  m=re.search(re.escape(brand),text,re.I)
  if m:text=text[m.start():]
 return text.strip(" -–—|")[:220] or f"{brand+' ' if brand else ''}Appliance {model}"


def candidate_title_records(page,product):
 vals=[]
 if product and product.get("name"):
  vals.append(("product-jsonld",clean(str(product.get("name"))),30))
 for k,weight in (("og:title",20),("twitter:title",16)):
  v=meta(page,k)
  if v:vals.append((k,clean(v),weight))
 vals += [("h1",clean(x),18) for x in re.findall(r"<h1[^>]*>([\s\S]*?)</h1>",page,re.I)[:3]]
 m=re.search(r"<title[^>]*>([\s\S]*?)</title>",page,re.I)
 if m:vals.append(("html-title",clean(m.group(1)),4))
 m=re.search(r"(?mi)^Title:\s*(.+)$",page)
 if m:vals.append(("reader-title",clean(m.group(1)),6))
 vals += [("markdown-h1",clean(x),14) for x in re.findall(r"(?m)^#\s+(.+)$",page)[:3]]
 out=[];seen=set()
 for source,value,weight in vals:
  value=clean_product_title(value)
  key=value.lower()
  if value and key not in seen:
   seen.add(key);out.append((source,value,weight))
 return out


def candidate_titles(page,product):
 return [value for _,value,_ in candidate_title_records(page,product)]


def choose_title_with_source(page,product,model,brand,hint):
 best="";best_source="manifest";score=-999
 compact_model=re.sub(r"[^A-Z0-9]","",str(model or "").upper())
 for source,t,source_weight in candidate_title_records(page,product):
  low=t.lower();compact_title=re.sub(r"[^A-Z0-9]","",t.upper())
  has_exact=bool(compact_model and compact_model in compact_title)
  s=source_weight+(22 if has_exact else 0)+(8 if APPLIANCE_WORDS.search(t) else 0)+(3 if brand and brand.lower() in low else 0)-(35 if BAD_TITLE.search(t) else 0)-(6 if len(t)>180 else 0)
  if s>score:best,best_source,score=t,source,s
 if best and score>=10 and not BAD_TITLE.search(best):
  return clean_product_title(best[:240]),best_source
 return clean_product_title(manifest_title(hint,brand,model)),"manifest"


def choose_title(page,product,model,brand,hint):
 return choose_title_with_source(page,product,model,brand,hint)[0]


def extract_specs(page,product):
 out={};props=(product or {}).get("additionalProperty")
 if isinstance(props,dict):props=[props]
 if isinstance(props,list):
  for p in props:
   if not isinstance(p,dict):continue
   k=clean(str(p.get("name") or p.get("propertyID") or ""));v=clean(str(p.get("value") or ""))
   if k and v and len(k)<=75 and len(v)<=200:out.setdefault(k,v)
   if len(out)>=28:break
 for m in re.finditer(r"<tr[^>]*>\s*<(?:th|td)[^>]*>([\s\S]{1,180}?)</(?:th|td)>\s*<td[^>]*>([\s\S]{1,260}?)</td>",page,re.I):
  k,v=clean(m.group(1)),clean(m.group(2))
  if 2<=len(k)<=75 and 1<=len(v)<=200 and k.lower() not in ("price","quantity","sku"):out.setdefault(k,v)
  if len(out)>=28:break
 text=clean(page);pats={"Height":r"\bHeight\s*:?-?\s*([0-9]+(?:\.[0-9]+)?(?:[-/][0-9]+)?\s*(?:in(?:ches)?|\"))","Width":r"\bWidth\s*:?-?\s*([0-9]+(?:\.[0-9]+)?(?:[-/][0-9]+)?\s*(?:in(?:ches)?|\"))","Depth":r"\bDepth\s*:?-?\s*([0-9]+(?:\.[0-9]+)?(?:[-/][0-9]+)?\s*(?:in(?:ches)?|\"))","Capacity":r"\b(?:Capacity\s*:?-?\s*)?([0-9]+(?:\.[0-9]+)?\s*(?:cu\.?\s*ft\.?|cubic feet))"}
 for k,p in pats.items():
  m=re.search(p,text,re.I)
  if m:out.setdefault(k,m.group(1).strip())
 if re.search(r"\bENERGY\s*STAR\b",text,re.I):out.setdefault("ENERGY STAR","Yes")
 return out


def extract_features(page,specs):
 out=[]
 # Reader/markdown pages often expose a clean Features/Highlights section.
 sec=re.search(r"(?is)(?:^|\n)#{1,4}\s*(?:Key Features|Features|Highlights|Product Features)\s*\n(.+?)(?=\n#{1,4}\s|\Z)",page)
 if sec:
  for line in sec.group(1).splitlines():
   line=clean(re.sub(r"^\s*[-*•]+\s*","",line))
   if 8<=len(line)<=220 and line not in out:out.append(line)
   if len(out)>=12:break
 if not out:
  for k,v in specs.items():
   if re.search(r"height|width|depth|voltage|amps?|weight",k,re.I):continue
   bullet=f"{k}: {v}"
   if bullet not in out:out.append(bullet)
   if len(out)>=10:break
 return out


def image_candidates(page,product,model,source_url,exact_page,title):
 scored=[]
 def add(raw,score,reason):
  added=False
  for x in image_values(raw):
   u=abs_url(x,source_url);low=u.lower()
   if not u or BAD_IMAGE.search(low):continue
   # The website takes only JPEG, PNG and WebP; loading spinners are GIF or SVG.
   if re.search(r"\.(?:gif|svgz?|ico|bmp)(?:[?#]|$)",low):continue
   if not re.search(r"\.(?:jpe?g|png|webp)(?:\?|$)",low) and not any(c in low for c in ("cloudinary","scene7","akamai","cdn","images")):continue
   # Never trust a generic meta banner merely because the support page contains the model.
   bonus=18 if model.lower() in low else 0
   scored.append((score+bonus,u,reason));added=True
  return added
 if product:
  add(product.get("image"),100,"product-jsonld")
 # Exact-model img elements are very strong evidence even on a support page.
 for tag in re.findall(r"<img\b[^>]*>",page,re.I):
  decoded=html.unescape(tag)
  if re.search(re.escape(model),decoded,re.I):
   attrs={k.lower():v for k,_,v in re.findall(r"\s([\w:-]+)\s*=\s*([\"'])(.*?)\2",decoded)}
   # Lazy-loading pages keep the real photo in data-* and a spinner or blank image in src.
   for name in ("data-src","data-lazy-src","data-original","src"):
    if attrs.get(name) and add(attrs[name],90,"model-img-tag"):break
 # Some sites embed model-named image URLs in scripts/data JSON.
 for u in re.findall(r'https?://[^\s\"\']+?(?:jpg|jpeg|png|webp)(?:\?[^\s\"\']*)?',page,re.I):
  if model.lower() in u.lower():add(u,85,"model-url")
 # Only use OpenGraph as a lower-confidence fallback when the page itself is a product-like exact match.
 if exact_page and APPLIANCE_WORDS.search(title or ""):
  add(meta(page,"og:image"),55,"og-image");add(meta(page,"twitter:image"),50,"twitter-image")
 best={}
 for s,u,r in scored:
  if u not in best or s>best[u][0]:best[u]=(s,r)
 ordered=sorted(((s,u,r) for u,(s,r) in best.items()),reverse=True)
 return [
  {
   "url":u,
   "score":s,
   "reason":r,
   "auto_select":bool(
    exact_page
    and r in {"product-jsonld","model-img-tag","model-url"}
    and s>=85
   ),
  }
  for s,u,r in ordered[:10]
 ]


def evaluate(url,page,domains,via,model,hint):
 product=product_jsonld(page) if "<script" in page.lower() else None;host=urllib.parse.urlparse(url).netloc.lower().replace("www.","")
 brand=brand_value((product or {}).get("brand"))
 brand_source="product-jsonld" if brand else ""
 if not brand:
  for d,b in DOMAIN_BRAND.items():
   if d in host:brand=b;brand_source="manufacturer-domain";break
 brand=clean(str(brand))[:80]
 title,title_source=choose_title_with_source(page,product,model,brand,hint)
 text=clean(page);low=text.lower();p=product or {}
 compact_model=re.sub(r"[^A-Z0-9]","",str(model or "").upper())
 exact=bool(
  compact_model and compact_model in re.sub(r"[^A-Z0-9]","",low.upper())
  or compact_model and compact_model in re.sub(r"[^A-Z0-9]","",url.upper())
  or compact_model and compact_model in re.sub(r"[^A-Z0-9]","",title.upper())
  or any(compact_model and compact_model in re.sub(r"[^A-Z0-9]","",str(p.get(k,"")).upper()) for k in ("model","sku","mpn"))
 )
 desc_source=""
 raw_desc=""
 if p.get("description"):
  raw_desc=str(p.get("description"));desc_source="product-jsonld"
 elif meta(page,"og:description"):
  raw_desc=meta(page,"og:description");desc_source="og:description"
 elif meta(page,"description"):
  raw_desc=meta(page,"description");desc_source="meta:description"
 desc=clean_product_description(raw_desc,1800)
 if BAD_TITLE.search(desc or ""):desc="";desc_source=""
 specs=extract_specs(page,product);features=extract_features(page,specs);images=image_candidates(page,product,model,url,exact,title)
 score=(18 if exact else 0)+(7 if product else 0)+(6 if desc_source=="product-jsonld" else 3 if desc else 0)+(5 if title_source=="product-jsonld" else 2 if title_source in ("h1","og:title") else 0)+min(len(specs),12)*.5+min(len(features),10)*.2+(8 if any(d in host for d in domains) else 0)+(4 if images and images[0]["score"]>=85 else 0)
 return {"title":clean_product_title(title),"title_source":title_source,"description":desc,"description_source":desc_source,"brand":brand,"brand_source":brand_source,"features":features,"specs":specs,"image_candidates":images,"images":[x["url"] for x in images],"image_url":next((x["url"] for x in images if x.get("auto_select")), ""),"source_url":url,"source_host":host,"via":via,"exact":exact,"score":score}


class LinkParser(HTMLParser):
 def __init__(self):super().__init__();self.links=[]
 def handle_starttag(self,tag,attrs):
  if tag.lower()=="a":
   h=dict(attrs).get("href")
   if h:self.links.append(html.unescape(h))


def search_links(page):
 p=LinkParser()
 try:p.feed(page)
 except:pass
 out=[]
 for u in p.links:
  if u.startswith("//"):u="https:"+u
  q=urllib.parse.urlparse(u)
  if "duckduckgo.com" in q.netloc and q.path.startswith("/l/"):u=urllib.parse.parse_qs(q.query).get("uddg",[u])[0]
  host=urllib.parse.urlparse(u).netloc.lower()
  if u.startswith("http") and not any(b in host for b in BAD_HOSTS) and u not in out:out.append(u)
 return out


def fallback_urls(model,hint,domains):
 queries=[f'"{model}" {hint}',f'"{model}" appliance product']
 urls=[];diag=[];key=os.getenv("JINA_API_KEY","").strip()
 for q in queries:
  if key:
   try:
    page,_=fetch("https://s.jina.ai/?"+urllib.parse.urlencode({"q":q}),8,1200000,{"Authorization":f"Bearer {key}"});found=re.findall(r"https?://[^\s\)\]\>\"']+",page);diag.append(f"jina:{len(found)}");urls+=found
   except Exception as e:diag.append(f"jina:{type(e).__name__}")
  if not urls:
   for name,url in [("bing","https://www.bing.com/search?"+urllib.parse.urlencode({"q":q,"count":"10"})),("ddg","https://lite.duckduckgo.com/lite/?"+urllib.parse.urlencode({"q":q}))]:
    try:
     page,_=fetch(url,6,900000);found=search_links(page);diag.append(f"{name}:{len(found)}");urls+=found
     if found:break
    except Exception as e:diag.append(f"{name}:{type(e).__name__}")
  if len(urls)>=8:break
 urls=list(dict.fromkeys(urls))
 def rank(u):
  host=urllib.parse.urlparse(u).netloc.lower();return (0 if any(d in host for d in domains) else 1,0 if any(r in host for r in RETAILERS) else 1,0 if model.lower() in u.lower() else 1)
 urls.sort(key=rank);return urls[:10],diag


def resolve(model,hint):
 urls,domains=manufacturer_urls(model,hint);candidates=[];diag=[]
 for url in urls[:4]:
  try:
   page,_,via=fetch_resilient(url);item=evaluate(url,page,domains,via,model,hint);diag.append(f"manufacturer:{urllib.parse.urlparse(url).netloc}:{via}:{'match' if item['exact'] else 'miss'}");
   if item["exact"]:candidates.append(item)
   if item["exact"] and item["image_candidates"] and item["image_candidates"][0]["score"]>=85 and (item["description"] or item["specs"]):break
  except Exception as e:diag.append(f"manufacturer:{type(e).__name__}")
 # Search exact-model retail/manufacturer pages when details or product photography are weak.
 needs_more=not candidates or not any(x["image_candidates"] and x["image_candidates"][0]["score"]>=85 for x in candidates)
 if needs_more:
  urls2,d=fallback_urls(model,hint,domains);diag+=d
  for url in urls2[:8]:
   try:
    page,_,via=fetch_resilient(url);item=evaluate(url,page,domains,via,model,hint)
    if item["exact"]:candidates.append(item)
   except:pass
 # Exact match is mandatory. Aggregate details and images across verified exact-model pages.
 if not candidates:return {"status":"not_found","model":model,"confidence":"low","features":[],"specs":{},"images":[],"image_candidates":[],"diagnostic":"; ".join(diag)[:1000]}
 candidates.sort(key=lambda x:x["score"],reverse=True);best=candidates[0]
 image_map={}
 for item in candidates:
  for img in item["image_candidates"]:
   u=img["url"]
   manufacturer_source=any(d in item["source_host"] for d in domains)
   retailer_source=any(r in item["source_host"] for r in RETAILERS)
   combined=img["score"]+(18 if manufacturer_source else 0)+(3 if retailer_source else 0)
   row={"url":u,"score":combined,"reason":img["reason"],"source_url":item["source_url"],"source_host":item["source_host"],"auto_select":bool(img.get("auto_select") and item.get("exact"))}
   if u not in image_map or combined>image_map[u]["score"]:image_map[u]=row
 imgs=sorted(image_map.values(),key=lambda x:x["score"],reverse=True)[:8]
 # Prefer the strongest exact-model page for detail copy, but borrow richer verified specs/features if another exact page has more.
 richest_specs=max(candidates,key=lambda x:len(x["specs"]));richest_features=max(candidates,key=lambda x:len(x["features"]));richest_desc=max(candidates,key=lambda x:len(x["description"]))
 return {"status":"found","model":model,"confidence":"high" if best["score"]>=24 else "medium","title":best["title"],"description":richest_desc["description"] or best["description"],"brand":best["brand"],"features":richest_features["features"],"specs":richest_specs["specs"],"images":[x["url"] for x in imgs],"image_candidates":imgs,"image_url":next((x["url"] for x in imgs if x.get("auto_select")), ""),"image":next((x["url"] for x in imgs if x.get("auto_select")), ""),"source_url":best["source_url"],"source_host":best["source_host"],"lookup_via":best["via"],"diagnostic":"; ".join(diag)[:1000]}


class handler(BaseHTTPRequestHandler):
 def sendj(self,status,payload):
  body=json.dumps(payload).encode();self.send_response(status);self.send_header("Content-Type","application/json");self.send_header("Cache-Control","no-store");self.send_header("Content-Length",str(len(body)));self.end_headers();self.wfile.write(body)
 def do_POST(self):
  if not session_valid(self.headers):
   return self.sendj(401,{"status":"error","authenticated":False,"error":"Sign in to Premier Intake first.","features":[],"specs":{},"images":[],"image_candidates":[]})
  try:
   data=json.loads(self.rfile.read(int(self.headers.get("content-length","0"))) or b"{}");model=re.sub(r"\s+","",str(data.get("model") or "").upper())[:80];hint=" ".join(str(data.get(k) or "") for k in ("item","description","hint"))[:700]
   self.sendj(200,resolve(model,hint) if model else {"error":"model is required"})
  except Exception as e:self.sendj(500,{"status":"error","error":f"{type(e).__name__}: {e}","features":[],"specs":{},"images":[],"image_candidates":[]})
