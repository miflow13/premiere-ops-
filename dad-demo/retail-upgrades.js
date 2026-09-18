const RETAIL_ENRICHMENT_VERSION=6;
let showroomImagePromise=null;

function getEnrichment(g){return state.enrichment?.[g.model]||{};}
const PREMIER_RETAILER_TITLE_SUFFIXES=[
  "Plesser's Appliances","Plessers Appliances","Plesser's","Plessers",
  "AJ Madison","A.J. Madison","Appliances Connection","Appliance Connection",
  "Abt Electronics","Abt","P.C. Richard & Son","PC Richard & Son",
  "P.C. Richard","PC Richard","The Home Depot","Home Depot","Lowe's","Lowes",
  "Best Buy","Warners' Stellian","Warners Stellian","Designer Appliances",
  "Airport Home Appliance","Airport Appliance","U.S. Appliance","US Appliance",
  "Grand Appliance & TV","Grand Appliance and TV","Grand Appliance",
  "Appliance Factory","BrandsMart USA","ABC Warehouse","Build.com","Ferguson","Wayfair"
];
function cleanRetailTitleText(value){
  let title=String(value??'').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();
  if(!title)return '';
  for(let pass=0;pass<4;pass++){
    const before=title;
    for(const name of PREMIER_RETAILER_TITLE_SUFFIXES){
      const lower=title.toLowerCase(),needle=name.toLowerCase();
      if(lower.startsWith(needle)){
        const rest=title.slice(name.length);
        if(/^\s*(?:\||[-–—•:])\s*/.test(rest)){
          title=rest.replace(/^\s*(?:\||[-–—•:])\s*/,'').trim();
        }
      }
      if(title.toLowerCase().endsWith(needle)){
        let prefix=title.slice(0,title.length-name.length);
        if(/\s$|[|\-–—•:]\s*$|\b(?:at|from)\s*$/i.test(prefix)){
          prefix=prefix
            .replace(/\s*(?:\||[-–—•:])\s*$/,'')
            .replace(/\s+\b(?:at|from)\s*$/i,'');
          title=prefix.trim();
        }
      }
    }
    title=title
      .replace(/\s*(?:\||[-–—]|•|:)\s*(?:shop(?:\s+online)?|buy(?:\s+online)?|best price|sale|free shipping|free delivery|appliance deals?|product page)\s*$/i,'')
      .replace(/\s*(?:\||[-–—]|•|:)\s*$/,'')
      .trim();
    if(title===before)break;
  }
  return title.slice(0,240).replace(/\s*(?:\||[-–—]|•|:)\s*$/,'').trim();
}
window.cleanRetailTitleText=cleanRetailTitleText;
function retailTitle(g,e){
  const brand=e.brand||manifestBrand(g)||'';
  return cleanRetailTitleText(productTitle(cleanRetailTitleText(e.title),g,brand));
}
function cleanListingText(value){
  return String(value??'')
    .replace(/!\[[^\]]*\]\([^\)]+\)/g,' ')
    .replace(/\[([^\]]+)\]\([^\)]+\)/g,'$1')
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi,' ')
    .replace(/<[^>]+>/g,' ')
    .replace(/\s+/g,' ').trim();
}
function cleanListingDescription(value){
  const text=cleanListingText(value);if(!text)return '';
  const bad=/\b(?:add to cart|add to wishlist|buy now|shop now|shop all|free shipping|free delivery|financing available|monthly payments?|price match|sign in|sign up|my account|contact us|find a store|live chat|read reviews?|write a review|privacy policy|cookie policy|proceed to checkout|order status|sponsored|advertisement)\b/i;
  const seen=new Set(),parts=[];
  text.split(/(?<=[.!?])\s+|\s*[|•]\s*/).forEach(piece=>{
    piece=piece.replace(/\s+/g,' ').trim();
    if(piece.length<18||bad.test(piece)||/https?:\/\/|www\./i.test(piece))return;
    if(PREMIER_RETAILER_TITLE_SUFFIXES.some(name=>new RegExp('\\b'+regexEscape(name)+'\\b','i').test(piece)))return;
    const key=piece.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
    if(!key||seen.has(key))return;seen.add(key);parts.push(piece);
  });
  return parts.join(' ').slice(0,1600).trim();
}
function listingNoise(key,value){
  const k=cleanListingText(key),v=cleanListingText(value),both=(k+' '+v).toLowerCase();
  return /^(title(?::.*)?|url source|visit |order status|find a store|contact us|help$|live chat|content & manuals|hi,? my account|my account|my orders|my subscriptions|wishlist|registered appliances|image\s*\d+|privacy|terms|cookie|sign in|cart|menu|navigation)/i.test(k)
    || /https?:\/\/|www\.|javascript:?/i.test(both);
}
function listingData(g){
  const e=getEnrichment(g),first=state.units[g.indexes[0]],brand=e.brand||manifestBrand(g)||'';
  let description=cleanListingDescription(e.description||'');
  if(!description||PRODUCT_TITLE_BAD.test(description))description=String(g.description||'').trim()||`Model ${g.model}`;
  const rawSpecs=e.specs&&typeof e.specs==='object'?e.specs:{};
  const specs=Object.fromEntries(Object.entries(rawSpecs).map(([k,v])=>[cleanListingText(k),cleanListingText(v)]).filter(([k,v])=>k&&v&&!listingNoise(k,v)));
  const features=Array.isArray(e.features)?e.features.map(cleanListingText).filter(x=>x&&x.length>=4&&!listingNoise(x,'')):[];
  const images=Array.isArray(e.images)?e.images.filter(Boolean):[];
  const selected=e.selected_image||'';
  const image_url=selected||e.image_url||e.image||images[0]||'';
  return {title:retailTitle(g,e),description,brand,features,specs,images,image_url,selected_image:selected,image_candidates:Array.isArray(e.image_candidates)?e.image_candidates:[],source_url:e.source_url||'',status:e.status||'pending',confidence:e.confidence||'unknown',retail:first.retail??g.msrp,premier:first.premier,qty:g.qty};
}

async function enrichModel(g,force=false){
  const existing=getEnrichment(g);
  if(existing&&!force&&['found','review','not_found'].includes(existing.status))return existing;
  state.enrichment[g.model]={status:'searching'};save();
  try{
    const response=await fetch('/api/enrich4',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:g.model,item:g.item,description:g.description,hint:[g.item,g.description].filter(Boolean).join(' ')})});
    if(!response.ok)throw new Error(`Lookup failed (${response.status})`);
    state.enrichment[g.model]=await response.json();
  }catch(err){
    state.enrichment[g.model]={status:'error',model:g.model,error:err.message,description:g.description||'',features:[],specs:{},images:[],image_candidates:[],confidence:'low'};
  }
  save();if(currentScreen==='catalog')renderCatalog();return state.enrichment[g.model];
}

function dimensionEntries(specs){return Object.entries(specs).filter(([k])=>/height|width|depth|dimension/i.test(k));}
function otherSpecEntries(specs){return Object.entries(specs).filter(([k])=>!/height|width|depth|dimension/i.test(k));}
function retailSpecGrid(entries,limit=20){return entries.length?`<div class="pi-spec-grid">${entries.slice(0,limit).map(([k,v])=>`<div><b>${escapeHtml(k)}</b><span>${escapeHtml(String(v))}</span></div>`).join('')}</div>`:'<div class="hint">No verified specs found yet.</div>';}
function stockCandidates(data){
  if(data.image_candidates.length)return data.image_candidates.map(x=>typeof x==='string'?{url:x}:x).filter(x=>x.url);
  return data.images.map(url=>({url}));
}
function setStockImage(model,url){
  const e=state.enrichment?.[model];if(!e)return;e.selected_image=url;save();renderCatalog();if(currentScreen==='customer')renderCustomerPreview(model);toast('Stock photo selected');
}
function imagePickerMarkup(g,data){
  const candidates=stockCandidates(data).slice(0,6);if(!candidates.length)return '<div class="hint">No verified stock-photo candidates found yet.</div>';
  return `<div class="pi-stock-picker">${candidates.map((c,i)=>{const selected=data.image_url===c.url;return `<button type="button" class="pi-stock-choice${selected?' selected':''}" data-model="${escAttr(g.model)}" data-url="${escAttr(c.url)}"><img src="${escAttr(c.url)}" alt="Stock photo option ${i+1}" onerror="this.closest('button').style.display='none'"><span>${selected?'✓ Selected':'Use photo'}</span></button>`;}).join('')}</div>`;
}

function renderCatalog(){
  const gs=groups(),wrap=document.getElementById('catalogList');wrap.innerHTML='';
  document.getElementById('catalogProgress').textContent=`${gs.filter(g=>['found','review','not_found','error'].includes(getEnrichment(g).status)).length} of ${gs.length} researched`;
  gs.forEach(g=>{
    const data=listingData(g),e=getEnrichment(g),first=state.units[g.indexes[0]],uploaded=getPhoto(first.unitId,'front'),hero=uploaded?.processedUrl||data.image_url;
    const dims=dimensionEntries(data.specs),others=otherSpecEntries(data.specs),card=document.createElement('div');card.className='catalog-card pi-research-card';
    const badge=e.status==='found'?'Verified match':e.status==='searching'?'Searching…':e.status==='review'?'Verified · limited details':e.status==='error'?'Lookup error':e.status==='not_found'?'Not found':'Waiting';
    card.innerHTML=`<div class="pi-research-layout"><div><div class="pi-research-image">${hero?`<img src="${escAttr(hero)}" alt="${escAttr(data.title)}" onerror="this.remove()">`:'<span>No verified image yet</span>'}</div><div class="pi-photo-source">${uploaded?'Premier uploaded photo':data.image_url?'Verified stock photo':'No listing photo selected'}</div></div><div><div class="catalog-top"><div><div class="eyebrow">${escapeHtml(data.brand||g.item)}</div><div class="catalog-title">${escapeHtml(data.title)}</div><div class="catalog-model">Model # ${escapeHtml(g.model)} · ${g.qty} unit${g.qty>1?'s':''}</div></div><span class="status-pill ${e.status==='found'?'good':e.status==='searching'?'work':e.status==='review'?'good':'bad'}">${badge}</span></div><section class="pi-section"><h4>About this product</h4><p>${escapeHtml(data.description)}</p></section><section class="pi-section"><h4>Key features</h4>${featureMarkup(data.features,10)}</section>${dims.length?`<section class="pi-section"><h4>Dimensions</h4>${retailSpecGrid(dims,8)}</section>`:''}<section class="pi-section"><h4>Specifications</h4>${retailSpecGrid(others,20)}</section><section class="pi-section"><h4>Stock photo</h4><p class="hint">Only images from exact-model pages are offered. Pick the one that visually matches the unit.</p>${imagePickerMarkup(g,data)}</section><div class="source-line">${data.source_url?`Verified details source: ${escapeHtml(data.source_url)}`:'No source confirmed'}${e.diagnostic?`<br>Search: ${escapeHtml(e.diagnostic)}`:''}</div><div class="catalog-actions"><button class="btn secondary retry" data-model="${escAttr(g.model)}">Research Again</button><button class="btn secondary preview-one" data-model="${escAttr(g.model)}">Customer Preview</button></div></div></div>`;
    wrap.appendChild(card);
  });
  wrap.querySelectorAll('.retry').forEach(b=>b.onclick=()=>{const g=gs.find(x=>x.model===b.dataset.model);if(g)enrichModel(g,true);});
  wrap.querySelectorAll('.preview-one').forEach(b=>b.onclick=()=>{show('customer');setTimeout(()=>renderCustomerPreview(b.dataset.model),0);});
  wrap.querySelectorAll('.pi-stock-choice').forEach(b=>b.onclick=()=>setStockImage(b.dataset.model,b.dataset.url));
}

function renderCustomerPreview(onlyModel=null){
  const grid=document.getElementById('customerGrid');grid.innerHTML='';
  groups().filter(g=>!onlyModel||g.model===onlyModel).forEach(g=>{
    const data=listingData(g),first=state.units[g.indexes[0]],main=getPhoto(first.unitId,'front'),gallery=asRecords(first.unitId,'gallery'),hero=main?.processedUrl||data.image_url||'';
    const extras=[...gallery.map(x=>x.originalUrl),...(main?[]:data.images.filter(x=>x&&x!==data.image_url))].slice(0,6),dims=dimensionEntries(data.specs),others=otherSpecEntries(data.specs),card=document.createElement('article');card.className='customer-card pi-product-card';
    card.innerHTML=`<div class="pi-product-media"><div class="customer-image">${hero?`<img src="${escAttr(hero)}" alt="${escAttr(data.title)}">`:'<span>No product photo yet</span>'}</div>${extras.length?`<div class="pi-product-thumbs">${extras.map(src=>`<img src="${escAttr(src)}" alt="Additional product view">`).join('')}</div>`:''}<div class="pi-photo-source">${main?'Premier showroom photo':data.image_url?'Verified stock photo':'No photo available'}</div></div><div class="pi-product-copy"><div class="eyebrow">${escapeHtml(data.brand||g.item)}</div><h3>${escapeHtml(data.title)}</h3><div class="catalog-model">Model # ${escapeHtml(g.model)}</div><div class="pi-price">${data.premier!=null?`<span class="customer-msrp">${money(data.retail)}</span><strong>${money(data.premier)}</strong>`:`<strong>${money(data.retail)}</strong>`}</div><section class="pi-retail-block"><h4>Highlights</h4>${featureMarkup(data.features,10)}</section><section class="pi-retail-block"><h4>About this product</h4><p>${escapeHtml(data.description)}</p></section>${dims.length?`<section class="pi-retail-block"><h4>Dimensions</h4>${retailSpecGrid(dims,8)}</section>`:''}<section class="pi-retail-block"><h4>Specifications</h4>${retailSpecGrid(others,24)}</section>${data.source_url?`<div class="source-line">Product details verified against ${escapeHtml(data.source_url)}</div>`:''}</div>`;
    grid.appendChild(card);
  });
}

async function drawableFromBlob(blob){
  if(typeof blobToDrawable==='function')return await blobToDrawable(blob);
  if('createImageBitmap' in window)return await createImageBitmap(blob);
  const url=URL.createObjectURL(blob);
  try{
    return await new Promise((resolve,reject)=>{
      const img=new Image();
      img.onload=()=>resolve(img);
      img.onerror=()=>reject(new Error('Could not decode appliance image'));
      img.src=url;
    });
  }finally{
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
}
async function alphaBounds(drawable){
  const width=Math.max(1,drawable.width||drawable.naturalWidth||0);
  const height=Math.max(1,drawable.height||drawable.naturalHeight||0);
  const canvas=document.createElement('canvas');
  canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  if(!ctx)return {sx:0,sy:0,sw:width,sh:height};
  ctx.clearRect(0,0,width,height);
  ctx.drawImage(drawable,0,0,width,height);
  let pixels;
  try{pixels=ctx.getImageData(0,0,width,height).data;}
  catch{return {sx:0,sy:0,sw:width,sh:height};}
  let minX=width,minY=height,maxX=-1,maxY=-1;
  for(let y=0;y<height;y++){
    for(let x=0;x<width;x++){
      const alpha=pixels[(y*width+x)*4+3];
      if(alpha<8)continue;
      if(x<minX)minX=x;if(x>maxX)maxX=x;
      if(y<minY)minY=y;if(y>maxY)maxY=y;
    }
  }
  if(maxX<minX||maxY<minY)return {sx:0,sy:0,sw:width,sh:height};
  return {sx:minX,sy:minY,sw:Math.max(1,maxX-minX+1),sh:Math.max(1,maxY-minY+1)};
}

function loadShowroomBackground(){
  if(!showroomImagePromise)showroomImagePromise=new Promise((resolve,reject)=>{
    const img=new Image();
    img.onload=()=>resolve(img);
    img.onerror=()=>{
      const fallback=new Image();
      fallback.onload=()=>resolve(fallback);
      fallback.onerror=reject;
      fallback.src='./showroom-bg.svg';
    };
    img.src='./showroom-bg.jpg?v=1';
  });
  return showroomImagePromise;
}
async function blueCompositeBlob(transparentBlob){
  const appliance=await drawableFromBlob(transparentBlob),bounds=await alphaBounds(appliance),bg=await loadShowroomBackground(),canvas=document.createElement('canvas');canvas.width=1600;canvas.height=1600;const ctx=canvas.getContext('2d');ctx.drawImage(bg,0,0,1600,1600);
  const scale=Math.min(930/bounds.sw,1100/bounds.sh),dw=bounds.sw*scale,dh=bounds.sh*scale,dx=(1600-dw)/2,dy=1415-dh;
  ctx.save();ctx.globalAlpha=.24;ctx.filter='blur(20px)';ctx.fillStyle='#18232c';ctx.beginPath();ctx.ellipse(800,1420,Math.max(190,dw*.36),Math.max(30,dh*.035),0,0,Math.PI*2);ctx.fill();ctx.restore();ctx.drawImage(appliance,bounds.sx,bounds.sy,bounds.sw,bounds.sh,dx,dy,dw,dh);
  return await new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error('Could not create showroom image')),'image/jpeg',.94));
}

function refreshPhotoCopy(){
  const first=document.getElementById('frontPhoto')?.closest('.photo-task');if(first){const title=first.querySelector('.photo-task-title'),sub=first.querySelector('.photo-task-sub');if(title)title.textContent='1. Main listing photo';if(sub)sub.textContent='Optional when a verified exact-model stock photo is available. Uploaded photos are cut out and placed into the Premier showroom.';}
  const page=document.querySelector('#photos .head p');if(page)page.textContent='Use a verified stock image when it is correct, or upload the real appliance. Add as many supporting and damage photos as needed.';
}

const nextUnitBtn=document.getElementById('nextUnit');
if(nextUnitBtn)nextUnitBtn.onclick=()=>{
  const u=state.units[unitIndex],g=groups().find(x=>x.model===u.model),data=g?listingData(g):null,hasMain=photoCount(u,'front')>0||Boolean(data?.image_url),hasTag=photoCount(u,'tag')>0;
  if(!hasMain){toast('Upload a main photo or select a verified stock photo first');return;}
  if(!hasTag){toast('Add the model / serial tag photo first');return;}
  if(unitIndex<state.units.length-1){unitIndex++;renderUnit();toast('Saved. Next appliance.');}else toast('All appliances complete');
};

const draftButton2=document.getElementById('createWebsiteDrafts');
if(draftButton2)draftButton2.onclick=async()=>{
  let created=0,live=false;
  for(const g of groups()){
    const data=listingData(g);if(!['found','review'].includes(data.status))continue;
    const first=state.units[g.indexes[0]],uploaded=getPhoto(first.unitId,'front');
    try{
      const response=await fetch('/api/woo',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:g.model,title:data.title,description:data.description,features:data.features,specs:data.specs,quantity:g.qty,regular_price:data.retail,sale_price:data.premier,image_url:uploaded?'':data.image_url,images:uploaded?[]:data.images})});
      const result=await response.json();state.websiteDrafts[g.model]=result;live=live||Boolean(result.live);created++;
    }catch(err){state.websiteDrafts[g.model]={demo:true,status:'draft',error:err.message};created++;}
  }
  save();renderCatalog();renderCustomerPreview();toast(live?`${created} WooCommerce drafts created`:`${created} demo website drafts prepared`);show('customer');
};

const retailCss=document.createElement('style');retailCss.textContent=`
.pi-photo-source{font-size:10px;color:var(--muted);font-weight:800;text-align:center;margin-top:7px}.pi-stock-picker{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:10px}.pi-stock-choice{border:1px solid var(--line);border-radius:12px;background:#fff;padding:6px;text-align:center;color:var(--navy);font-size:10px;font-weight:900}.pi-stock-choice img{width:100%;aspect-ratio:1;object-fit:contain;background:#f7f8f9;border-radius:8px}.pi-stock-choice span{display:block;padding:5px 2px 1px}.pi-stock-choice.selected{border:2px solid var(--navy);box-shadow:0 0 0 2px rgba(23,50,77,.08)}.pi-retail-block{border-top:1px solid var(--line);padding:18px 0}.pi-retail-block h4{font-size:17px;margin:0 0 10px}.pi-retail-block p{color:#44515e;line-height:1.6;margin:0}.pi-product-copy .pi-feature-list{font-size:14px;line-height:1.65}.pi-product-copy .pi-spec-grid>div{padding:11px}.pi-product-copy .pi-spec-grid b{font-size:11px}.pi-product-copy .pi-spec-grid span{font-size:13px}@media(max-width:760px){.pi-stock-picker{grid-template-columns:repeat(2,1fr)}}`;
document.head.appendChild(retailCss);

refreshPhotoCopy();
// Product-details-v3 owns enrichment cache invalidation so research only refreshes once.
,'i'),'')
        .trim();
    }
    title=title
      .replace(/\s*(?:\||[-–—]|•|:)\s*(?:shop(?:\s+online)?|buy(?:\s+online)?|best price|sale|free shipping|free delivery|appliance deals?|product page)\s*$/i,'')
      .replace(/\s*(?:\||[-–—]|•|:)\s*$/,'')
      .trim();
    if(title===before)break;
  }
  return title.slice(0,240).replace(/\s*(?:\||[-–—]|•|:)\s*$/,'').trim();
}
window.cleanRetailTitleText=cleanRetailTitleText;
function retailTitle(g,e){
  const brand=e.brand||manifestBrand(g)||'';
  return cleanRetailTitleText(productTitle(cleanRetailTitleText(e.title),g,brand));
}
function cleanListingText(value){
  return String(value??'')
    .replace(/!\[[^\]]*\]\([^\)]+\)/g,' ')
    .replace(/\[([^\]]+)\]\([^\)]+\)/g,'$1')
    .replace(/\s+/g,' ').trim();
}
function listingNoise(key,value){
  const k=cleanListingText(key),v=cleanListingText(value),both=(k+' '+v).toLowerCase();
  return /^(title(?::.*)?|url source|visit |order status|find a store|contact us|help$|live chat|content & manuals|hi,? my account|my account|my orders|my subscriptions|wishlist|registered appliances|image\s*\d+|privacy|terms|cookie|sign in|cart|menu|navigation)/i.test(k)
    || /https?:\/\/|www\.|javascript:?/i.test(both);
}
function listingData(g){
  const e=getEnrichment(g),first=state.units[g.indexes[0]],brand=e.brand||manifestBrand(g)||'';
  let description=cleanListingText(e.description||'');
  if(!description||PRODUCT_TITLE_BAD.test(description))description=String(g.description||'').trim()||`Model ${g.model}`;
  const rawSpecs=e.specs&&typeof e.specs==='object'?e.specs:{};
  const specs=Object.fromEntries(Object.entries(rawSpecs).map(([k,v])=>[cleanListingText(k),cleanListingText(v)]).filter(([k,v])=>k&&v&&!listingNoise(k,v)));
  const features=Array.isArray(e.features)?e.features.map(cleanListingText).filter(x=>x&&x.length>=4&&!listingNoise(x,'')):[];
  const images=Array.isArray(e.images)?e.images.filter(Boolean):[];
  const selected=e.selected_image||'';
  const image_url=selected||e.image_url||e.image||images[0]||'';
  return {title:retailTitle(g,e),description,brand,features,specs,images,image_url,selected_image:selected,image_candidates:Array.isArray(e.image_candidates)?e.image_candidates:[],source_url:e.source_url||'',status:e.status||'pending',confidence:e.confidence||'unknown',retail:first.retail??g.msrp,premier:first.premier,qty:g.qty};
}

async function enrichModel(g,force=false){
  const existing=getEnrichment(g);
  if(existing&&!force&&['found','review','not_found'].includes(existing.status))return existing;
  state.enrichment[g.model]={status:'searching'};save();
  try{
    const response=await fetch('/api/enrich4',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:g.model,item:g.item,description:g.description,hint:[g.item,g.description].filter(Boolean).join(' ')})});
    if(!response.ok)throw new Error(`Lookup failed (${response.status})`);
    state.enrichment[g.model]=await response.json();
  }catch(err){
    state.enrichment[g.model]={status:'error',model:g.model,error:err.message,description:g.description||'',features:[],specs:{},images:[],image_candidates:[],confidence:'low'};
  }
  save();if(currentScreen==='catalog')renderCatalog();return state.enrichment[g.model];
}

function dimensionEntries(specs){return Object.entries(specs).filter(([k])=>/height|width|depth|dimension/i.test(k));}
function otherSpecEntries(specs){return Object.entries(specs).filter(([k])=>!/height|width|depth|dimension/i.test(k));}
function retailSpecGrid(entries,limit=20){return entries.length?`<div class="pi-spec-grid">${entries.slice(0,limit).map(([k,v])=>`<div><b>${escapeHtml(k)}</b><span>${escapeHtml(String(v))}</span></div>`).join('')}</div>`:'<div class="hint">No verified specs found yet.</div>';}
function stockCandidates(data){
  if(data.image_candidates.length)return data.image_candidates.map(x=>typeof x==='string'?{url:x}:x).filter(x=>x.url);
  return data.images.map(url=>({url}));
}
function setStockImage(model,url){
  const e=state.enrichment?.[model];if(!e)return;e.selected_image=url;save();renderCatalog();if(currentScreen==='customer')renderCustomerPreview(model);toast('Stock photo selected');
}
function imagePickerMarkup(g,data){
  const candidates=stockCandidates(data).slice(0,6);if(!candidates.length)return '<div class="hint">No verified stock-photo candidates found yet.</div>';
  return `<div class="pi-stock-picker">${candidates.map((c,i)=>{const selected=data.image_url===c.url;return `<button type="button" class="pi-stock-choice${selected?' selected':''}" data-model="${escAttr(g.model)}" data-url="${escAttr(c.url)}"><img src="${escAttr(c.url)}" alt="Stock photo option ${i+1}" onerror="this.closest('button').style.display='none'"><span>${selected?'✓ Selected':'Use photo'}</span></button>`;}).join('')}</div>`;
}

function renderCatalog(){
  const gs=groups(),wrap=document.getElementById('catalogList');wrap.innerHTML='';
  document.getElementById('catalogProgress').textContent=`${gs.filter(g=>['found','review','not_found','error'].includes(getEnrichment(g).status)).length} of ${gs.length} researched`;
  gs.forEach(g=>{
    const data=listingData(g),e=getEnrichment(g),first=state.units[g.indexes[0]],uploaded=getPhoto(first.unitId,'front'),hero=uploaded?.processedUrl||data.image_url;
    const dims=dimensionEntries(data.specs),others=otherSpecEntries(data.specs),card=document.createElement('div');card.className='catalog-card pi-research-card';
    const badge=e.status==='found'?'Verified match':e.status==='searching'?'Searching…':e.status==='review'?'Verified · limited details':e.status==='error'?'Lookup error':e.status==='not_found'?'Not found':'Waiting';
    card.innerHTML=`<div class="pi-research-layout"><div><div class="pi-research-image">${hero?`<img src="${escAttr(hero)}" alt="${escAttr(data.title)}" onerror="this.remove()">`:'<span>No verified image yet</span>'}</div><div class="pi-photo-source">${uploaded?'Premier uploaded photo':data.image_url?'Verified stock photo':'No listing photo selected'}</div></div><div><div class="catalog-top"><div><div class="eyebrow">${escapeHtml(data.brand||g.item)}</div><div class="catalog-title">${escapeHtml(data.title)}</div><div class="catalog-model">Model # ${escapeHtml(g.model)} · ${g.qty} unit${g.qty>1?'s':''}</div></div><span class="status-pill ${e.status==='found'?'good':e.status==='searching'?'work':e.status==='review'?'good':'bad'}">${badge}</span></div><section class="pi-section"><h4>About this product</h4><p>${escapeHtml(data.description)}</p></section><section class="pi-section"><h4>Key features</h4>${featureMarkup(data.features,10)}</section>${dims.length?`<section class="pi-section"><h4>Dimensions</h4>${retailSpecGrid(dims,8)}</section>`:''}<section class="pi-section"><h4>Specifications</h4>${retailSpecGrid(others,20)}</section><section class="pi-section"><h4>Stock photo</h4><p class="hint">Only images from exact-model pages are offered. Pick the one that visually matches the unit.</p>${imagePickerMarkup(g,data)}</section><div class="source-line">${data.source_url?`Verified details source: ${escapeHtml(data.source_url)}`:'No source confirmed'}${e.diagnostic?`<br>Search: ${escapeHtml(e.diagnostic)}`:''}</div><div class="catalog-actions"><button class="btn secondary retry" data-model="${escAttr(g.model)}">Research Again</button><button class="btn secondary preview-one" data-model="${escAttr(g.model)}">Customer Preview</button></div></div></div>`;
    wrap.appendChild(card);
  });
  wrap.querySelectorAll('.retry').forEach(b=>b.onclick=()=>{const g=gs.find(x=>x.model===b.dataset.model);if(g)enrichModel(g,true);});
  wrap.querySelectorAll('.preview-one').forEach(b=>b.onclick=()=>{show('customer');setTimeout(()=>renderCustomerPreview(b.dataset.model),0);});
  wrap.querySelectorAll('.pi-stock-choice').forEach(b=>b.onclick=()=>setStockImage(b.dataset.model,b.dataset.url));
}

function renderCustomerPreview(onlyModel=null){
  const grid=document.getElementById('customerGrid');grid.innerHTML='';
  groups().filter(g=>!onlyModel||g.model===onlyModel).forEach(g=>{
    const data=listingData(g),first=state.units[g.indexes[0]],main=getPhoto(first.unitId,'front'),gallery=asRecords(first.unitId,'gallery'),hero=main?.processedUrl||data.image_url||'';
    const extras=[...gallery.map(x=>x.originalUrl),...(main?[]:data.images.filter(x=>x&&x!==data.image_url))].slice(0,6),dims=dimensionEntries(data.specs),others=otherSpecEntries(data.specs),card=document.createElement('article');card.className='customer-card pi-product-card';
    card.innerHTML=`<div class="pi-product-media"><div class="customer-image">${hero?`<img src="${escAttr(hero)}" alt="${escAttr(data.title)}">`:'<span>No product photo yet</span>'}</div>${extras.length?`<div class="pi-product-thumbs">${extras.map(src=>`<img src="${escAttr(src)}" alt="Additional product view">`).join('')}</div>`:''}<div class="pi-photo-source">${main?'Premier showroom photo':data.image_url?'Verified stock photo':'No photo available'}</div></div><div class="pi-product-copy"><div class="eyebrow">${escapeHtml(data.brand||g.item)}</div><h3>${escapeHtml(data.title)}</h3><div class="catalog-model">Model # ${escapeHtml(g.model)}</div><div class="pi-price">${data.premier!=null?`<span class="customer-msrp">${money(data.retail)}</span><strong>${money(data.premier)}</strong>`:`<strong>${money(data.retail)}</strong>`}</div><section class="pi-retail-block"><h4>Highlights</h4>${featureMarkup(data.features,10)}</section><section class="pi-retail-block"><h4>About this product</h4><p>${escapeHtml(data.description)}</p></section>${dims.length?`<section class="pi-retail-block"><h4>Dimensions</h4>${retailSpecGrid(dims,8)}</section>`:''}<section class="pi-retail-block"><h4>Specifications</h4>${retailSpecGrid(others,24)}</section>${data.source_url?`<div class="source-line">Product details verified against ${escapeHtml(data.source_url)}</div>`:''}</div>`;
    grid.appendChild(card);
  });
}

async function drawableFromBlob(blob){
  if(typeof blobToDrawable==='function')return await blobToDrawable(blob);
  if('createImageBitmap' in window)return await createImageBitmap(blob);
  const url=URL.createObjectURL(blob);
  try{
    return await new Promise((resolve,reject)=>{
      const img=new Image();
      img.onload=()=>resolve(img);
      img.onerror=()=>reject(new Error('Could not decode appliance image'));
      img.src=url;
    });
  }finally{
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
}
async function alphaBounds(drawable){
  const width=Math.max(1,drawable.width||drawable.naturalWidth||0);
  const height=Math.max(1,drawable.height||drawable.naturalHeight||0);
  const canvas=document.createElement('canvas');
  canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  if(!ctx)return {sx:0,sy:0,sw:width,sh:height};
  ctx.clearRect(0,0,width,height);
  ctx.drawImage(drawable,0,0,width,height);
  let pixels;
  try{pixels=ctx.getImageData(0,0,width,height).data;}
  catch{return {sx:0,sy:0,sw:width,sh:height};}
  let minX=width,minY=height,maxX=-1,maxY=-1;
  for(let y=0;y<height;y++){
    for(let x=0;x<width;x++){
      const alpha=pixels[(y*width+x)*4+3];
      if(alpha<8)continue;
      if(x<minX)minX=x;if(x>maxX)maxX=x;
      if(y<minY)minY=y;if(y>maxY)maxY=y;
    }
  }
  if(maxX<minX||maxY<minY)return {sx:0,sy:0,sw:width,sh:height};
  return {sx:minX,sy:minY,sw:Math.max(1,maxX-minX+1),sh:Math.max(1,maxY-minY+1)};
}

function loadShowroomBackground(){
  if(!showroomImagePromise)showroomImagePromise=new Promise((resolve,reject)=>{
    const img=new Image();
    img.onload=()=>resolve(img);
    img.onerror=()=>{
      const fallback=new Image();
      fallback.onload=()=>resolve(fallback);
      fallback.onerror=reject;
      fallback.src='./showroom-bg.svg';
    };
    img.src='./showroom-bg.jpg?v=1';
  });
  return showroomImagePromise;
}
async function blueCompositeBlob(transparentBlob){
  const appliance=await drawableFromBlob(transparentBlob),bounds=await alphaBounds(appliance),bg=await loadShowroomBackground(),canvas=document.createElement('canvas');canvas.width=1600;canvas.height=1600;const ctx=canvas.getContext('2d');ctx.drawImage(bg,0,0,1600,1600);
  const scale=Math.min(930/bounds.sw,1100/bounds.sh),dw=bounds.sw*scale,dh=bounds.sh*scale,dx=(1600-dw)/2,dy=1415-dh;
  ctx.save();ctx.globalAlpha=.24;ctx.filter='blur(20px)';ctx.fillStyle='#18232c';ctx.beginPath();ctx.ellipse(800,1420,Math.max(190,dw*.36),Math.max(30,dh*.035),0,0,Math.PI*2);ctx.fill();ctx.restore();ctx.drawImage(appliance,bounds.sx,bounds.sy,bounds.sw,bounds.sh,dx,dy,dw,dh);
  return await new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error('Could not create showroom image')),'image/jpeg',.94));
}

function refreshPhotoCopy(){
  const first=document.getElementById('frontPhoto')?.closest('.photo-task');if(first){const title=first.querySelector('.photo-task-title'),sub=first.querySelector('.photo-task-sub');if(title)title.textContent='1. Main listing photo';if(sub)sub.textContent='Optional when a verified exact-model stock photo is available. Uploaded photos are cut out and placed into the Premier showroom.';}
  const page=document.querySelector('#photos .head p');if(page)page.textContent='Use a verified stock image when it is correct, or upload the real appliance. Add as many supporting and damage photos as needed.';
}

const nextUnitBtn=document.getElementById('nextUnit');
if(nextUnitBtn)nextUnitBtn.onclick=()=>{
  const u=state.units[unitIndex],g=groups().find(x=>x.model===u.model),data=g?listingData(g):null,hasMain=photoCount(u,'front')>0||Boolean(data?.image_url),hasTag=photoCount(u,'tag')>0;
  if(!hasMain){toast('Upload a main photo or select a verified stock photo first');return;}
  if(!hasTag){toast('Add the model / serial tag photo first');return;}
  if(unitIndex<state.units.length-1){unitIndex++;renderUnit();toast('Saved. Next appliance.');}else toast('All appliances complete');
};

const draftButton2=document.getElementById('createWebsiteDrafts');
if(draftButton2)draftButton2.onclick=async()=>{
  let created=0,live=false;
  for(const g of groups()){
    const data=listingData(g);if(!['found','review'].includes(data.status))continue;
    const first=state.units[g.indexes[0]],uploaded=getPhoto(first.unitId,'front');
    try{
      const response=await fetch('/api/woo',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:g.model,title:data.title,description:data.description,features:data.features,specs:data.specs,quantity:g.qty,regular_price:data.retail,sale_price:data.premier,image_url:uploaded?'':data.image_url,images:uploaded?[]:data.images})});
      const result=await response.json();state.websiteDrafts[g.model]=result;live=live||Boolean(result.live);created++;
    }catch(err){state.websiteDrafts[g.model]={demo:true,status:'draft',error:err.message};created++;}
  }
  save();renderCatalog();renderCustomerPreview();toast(live?`${created} WooCommerce drafts created`:`${created} demo website drafts prepared`);show('customer');
};

const retailCss=document.createElement('style');retailCss.textContent=`
.pi-photo-source{font-size:10px;color:var(--muted);font-weight:800;text-align:center;margin-top:7px}.pi-stock-picker{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:10px}.pi-stock-choice{border:1px solid var(--line);border-radius:12px;background:#fff;padding:6px;text-align:center;color:var(--navy);font-size:10px;font-weight:900}.pi-stock-choice img{width:100%;aspect-ratio:1;object-fit:contain;background:#f7f8f9;border-radius:8px}.pi-stock-choice span{display:block;padding:5px 2px 1px}.pi-stock-choice.selected{border:2px solid var(--navy);box-shadow:0 0 0 2px rgba(23,50,77,.08)}.pi-retail-block{border-top:1px solid var(--line);padding:18px 0}.pi-retail-block h4{font-size:17px;margin:0 0 10px}.pi-retail-block p{color:#44515e;line-height:1.6;margin:0}.pi-product-copy .pi-feature-list{font-size:14px;line-height:1.65}.pi-product-copy .pi-spec-grid>div{padding:11px}.pi-product-copy .pi-spec-grid b{font-size:11px}.pi-product-copy .pi-spec-grid span{font-size:13px}@media(max-width:760px){.pi-stock-picker{grid-template-columns:repeat(2,1fr)}}`;
document.head.appendChild(retailCss);

refreshPhotoCopy();
// Product-details-v3 owns enrichment cache invalidation so research only refreshes once.
