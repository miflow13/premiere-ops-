const PREMIER_ENRICHMENT_VERSION=5;
const PRODUCT_TITLE_BAD=/(welcome|customer care|owner'?s? center|service\s*&\s*support|support center|product help|manuals?|search results?)/i;

function escAttr(v){return escapeHtml(v).replace(/`/g,'&#96;');}
function regexEscape(v){return String(v).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');}
function manifestBrand(g){const m=String(g.description||'').match(/^\s*([A-Za-zÀ-ÿ0-9 .&'-]+?)\s+-\s+/);return m?m[1].trim():'';}
function fallbackTitle(g,brand=''){
  let text=String(g.description||'').trim(),b=brand||manifestBrand(g);
  if(text){if(b)text=text.replace(new RegExp('^'+regexEscape(b)+'\\s*-\\s*','i'),'');text=text.replace(/^[-–—\s]+/,'').trim();return `${b?b+' ':''}${text}`.trim();}
  return `${b?b+' ':''}${g.item||'Appliance'} ${g.model}`.trim();
}
function productTitle(raw,g,brand=''){
  let t=String(raw||'').replace(/\s+/g,' ').trim();
  if(!t||PRODUCT_TITLE_BAD.test(t)||t.toUpperCase()===g.model)return fallbackTitle(g,brand);
  t=t.replace(/\s*[|•]\s*(Whirlpool|Maytag|KitchenAid|Amana|JennAir|GE Appliances|Frigidaire|Electrolux|LG|Samsung|Bosch|Miele).*$/i,'').trim();
  if(brand&&!new RegExp('^'+regexEscape(brand)+'\\b','i').test(t))t=`${brand} ${t}`;
  return t;
}
function featureMarkup(items,limit=8){return items.length?`<ul class="pi-feature-list">${items.slice(0,limit).map(x=>`<li>${escapeHtml(x)}</li>`).join('')}</ul>`:'<div class="hint">No verified feature bullets found yet.</div>';}
function specMarkup(specs,limit=18){const entries=Object.entries(specs).slice(0,limit);return entries.length?`<div class="pi-spec-grid">${entries.map(([k,v])=>`<div><b>${escapeHtml(k)}</b><span>${escapeHtml(String(v))}</span></div>`).join('')}</div>`:'<div class="hint">No verified specs found yet.</div>';}


function asRecords(unitId,kind){const value=sessionPhotos.get(`${unitId}:${kind}`);if(!value)return[];return Array.isArray(value)?value:[value];}
function writeRecords(unitId,kind,records){sessionPhotos.set(`${unitId}:${kind}`,records);}
function getPhoto(unitId,kind){return asRecords(unitId,kind)[0];}
function setPhoto(unitId,kind,record){const old=asRecords(unitId,kind);old.forEach(revokePhoto);writeRecords(unitId,kind,[record]);}
function addRecords(unitId,kind,records){writeRecords(unitId,kind,[...asRecords(unitId,kind),...records]);}
function photoCount(u,kind){return asRecords(u.unitId,kind).length||(u.photos?.[kind]?Number(u.photos[kind])||1:0);}
function researchImageForUnit(u){const g=groups().find(x=>x.model===u.model);return g?listingData(g).image_url:'';}

function renderPhotoStatus(){
  const u=state.units[unitIndex],defs=[['front','frontStatus','Not added'],['gallery','galleryStatus','Optional'],['tag','tagStatus','Not added'],['damage','damageStatus','Optional']];
  defs.forEach(([kind,id,empty])=>{const el=document.getElementById(id);if(!el)return;const count=photoCount(u,kind),stock=kind==='front'&&!count&&researchImageForUnit(u);el.textContent=count?`✓ ${count} added`:stock?'✓ Stock fallback':empty;el.className='photo-status'+(count||stock?' done':'');});
}
function renderPhotoPreviews(){const u=state.units[unitIndex];[['front','frontPreview'],['gallery','galleryPreview'],['tag','tagPreview'],['damage','damagePreview']].forEach(([kind,id])=>{if(document.getElementById(id))renderPhotoPreview(kind,id,u);});}
function renderPhotoPreview(kind,id,u){
  const wrap=document.getElementById(id),records=asRecords(u.unitId,kind);if(!wrap)return;
  if(kind==='front'&&records[0]){
    const r=records[0];wrap.innerHTML=`<div class="photo-compare"><div class="photo-pane"><span>Original</span><img src="${escAttr(r.originalUrl)}"></div><div class="photo-pane"><span>Showroom listing image</span><img src="${escAttr(r.processedUrl)}"></div></div><div class="photo-note">Background removed locally and placed into Premier's neutral showroom scene.</div><button class="btn remove-photo" data-kind="front" data-index="0">Remove Photo</button>`;
  }else if(kind==='front'){
    const stock=researchImageForUnit(u);wrap.innerHTML=stock?`<div class="pi-stock-fallback"><img src="${escAttr(stock)}" alt="Exact-model stock image" onerror="this.closest('.pi-stock-fallback').remove()"><div class="photo-note">No Premier main photo uploaded. Using the verified exact-model product image as the fallback.</div></div>`:'';
  }else if(records.length){
    wrap.innerHTML=`<div class="pi-thumb-grid">${records.map((r,i)=>`<div class="pi-thumb"><img src="${escAttr(r.originalUrl)}" alt=""><button class="btn remove-photo" data-kind="${kind}" data-index="${i}">Remove</button></div>`).join('')}</div>`;
  }else wrap.innerHTML='';
  wrap.querySelectorAll('.remove-photo').forEach(btn=>btn.onclick=()=>removePhoto(btn.dataset.kind,Number(btn.dataset.index||0)));
}
async function removePhoto(kind,index=0){
  const u=state.units[unitIndex],arr=asRecords(u.unitId,kind),record=arr[index];
  if(record)revokePhoto(record);
  arr.splice(index,1);writeRecords(u.unitId,kind,arr);
  if(u.photos)u.photos[kind]=arr.length;
  save({reason:'photo-remove'});renderPhotoStatus();renderPhotoPreviews();
  // Persistence listens for this to update the browser photo store; without
  // it the removed photo came back on the next reload.
  try{await window.premierRuntime?.emitAsync('photo:removed',{unit:u,kind,index});}
  catch(error){console.warn('Could not persist photo removal',error);}
  toast('Photo removed');
}

async function drawableFromBlob(blob){if('createImageBitmap'in window)return await createImageBitmap(blob);const url=URL.createObjectURL(blob);return await new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>{URL.revokeObjectURL(url);resolve(img)};img.onerror=reject;img.src=url;});}
async function alphaBounds(drawable){const w=drawable.width||drawable.naturalWidth,h=drawable.height||drawable.naturalHeight,c=document.createElement('canvas');c.width=w;c.height=h;const x=c.getContext('2d',{willReadFrequently:true});x.drawImage(drawable,0,0);const d=x.getImageData(0,0,w,h).data;let minX=w,minY=h,maxX=-1,maxY=-1;for(let y=0;y<h;y+=2)for(let xx=0;xx<w;xx+=2)if(d[(y*w+xx)*4+3]>12){minX=Math.min(minX,xx);maxX=Math.max(maxX,xx);minY=Math.min(minY,y);maxY=Math.max(maxY,y);}return maxX<0?{sx:0,sy:0,sw:w,sh:h}:{sx:minX,sy:minY,sw:maxX-minX+1,sh:maxY-minY+1};}
function drawShowroom(ctx,w,h){
  const wall=ctx.createLinearGradient(0,0,0,h*.66);wall.addColorStop(0,'#fafaf8');wall.addColorStop(1,'#e8ecee');ctx.fillStyle=wall;ctx.fillRect(0,0,w,h*.66);
  const floor=ctx.createLinearGradient(0,h*.66,0,h);floor.addColorStop(0,'#d9dfe2');floor.addColorStop(1,'#f7f8f8');ctx.fillStyle=floor;ctx.fillRect(0,h*.66,w,h*.34);
  ctx.strokeStyle='rgba(130,145,154,.22)';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(0,h*.66);ctx.lineTo(w,h*.66);ctx.stroke();
  for(let i=1;i<4;i++){const y=h*(.66+i*.085);ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(w,y);ctx.stroke();}
  [0.18,0.82].forEach(p=>{ctx.fillStyle='rgba(110,125,135,.10)';ctx.fillRect(w*p-70,h*.40,140,h*.22);});
  ctx.fillStyle='rgba(255,255,255,.96)';ctx.fillRect(w*.12,h*.05,w*.28,18);ctx.fillRect(w*.60,h*.05,w*.28,18);
}
async function blueCompositeBlob(transparentBlob){
  const appliance=await drawableFromBlob(transparentBlob),bounds=await alphaBounds(appliance),canvas=document.createElement('canvas');canvas.width=1600;canvas.height=1600;const ctx=canvas.getContext('2d');drawShowroom(ctx,1600,1600);
  const scale=Math.min(980/bounds.sw,1160/bounds.sh),dw=bounds.sw*scale,dh=bounds.sh*scale,dx=(1600-dw)/2,dy=1390-dh;
  ctx.save();ctx.globalAlpha=.22;ctx.filter='blur(18px)';ctx.fillStyle='#17212a';ctx.beginPath();ctx.ellipse(800,1400,Math.max(180,dw*.35),Math.max(28,dh*.035),0,0,Math.PI*2);ctx.fill();ctx.restore();ctx.drawImage(appliance,bounds.sx,bounds.sy,bounds.sw,bounds.sh,dx,dy,dw,dh);
  return await new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error('Could not create showroom image')),'image/jpeg',.94));
}

function ensurePhotoEnhancements(){
  const tag=document.getElementById('tagPhoto')?.closest('.photo-task');
  if(tag&&!document.getElementById('galleryPhoto')){
    const section=document.createElement('div');section.className='photo-task';section.innerHTML=`<div class="photo-task-head"><div><div class="photo-task-title">Additional listing photos</div><div class="photo-task-sub">Optional. Add interior, side, door-open, or detail photos.</div></div><span class="photo-status" id="galleryStatus">Optional</span></div><label class="btn secondary wide upload-photo" for="galleryPhoto">➕ Add More Photos</label><input type="file" id="galleryPhoto" accept="image/*" multiple><div class="preview" id="galleryPreview"></div>`;tag.parentNode.insertBefore(section,tag);
  }
  const gallery=document.getElementById('galleryPhoto');if(gallery)gallery.onchange=e=>{const u=state.units[unitIndex],files=[...e.target.files];addRecords(u.unitId,'gallery',files.map(f=>({originalUrl:URL.createObjectURL(f),name:f.name})));if(u.photos)u.photos.gallery=asRecords(u.unitId,'gallery').length;save();renderPhotoStatus();renderPhotoPreviews();e.target.value='';toast(`${files.length} photo${files.length===1?'':'s'} added`);};
  const damage=document.getElementById('damagePhoto');if(damage){damage.multiple=true;damage.onchange=e=>{const u=state.units[unitIndex],files=[...e.target.files];addRecords(u.unitId,'damage',files.map(f=>({originalUrl:URL.createObjectURL(f),name:f.name})));if(u.photos)u.photos.damage=asRecords(u.unitId,'damage').length;save();renderPhotoStatus();renderPhotoPreviews();e.target.value='';toast(`${files.length} damage photo${files.length===1?'':'s'} added`);};}
  const photoHead=document.querySelector('#photos .head p');if(photoHead)photoHead.textContent='Main appliance photos are cut out automatically and placed into a clean showroom scene. Add as many supporting photos as needed.';
}




const nextUnitButton=document.getElementById('nextUnit');if(nextUnitButton)nextUnitButton.onclick=()=>{const u=state.units[unitIndex],hasMain=Boolean(getPhoto(u.unitId,'front')||researchImageForUnit(u)),hasTag=Boolean(getPhoto(u.unitId,'tag')||u.photos?.tag);if(!hasMain){toast('Add a main photo or research an exact-model stock image first');return;}if(!hasTag){toast('Add the model / serial tag photo first');return;}if(unitIndex<state.units.length-1){unitIndex++;renderUnit();toast('Saved. Next appliance.');}else toast('All appliances complete');};

const css=document.createElement('style');css.textContent=`
.pi-research-layout{display:grid;grid-template-columns:220px 1fr;gap:18px}.pi-research-image{min-height:220px;border:1px solid var(--line);border-radius:16px;background:#f7f8f9;display:grid;place-items:center;overflow:hidden;color:var(--muted);font-size:12px}.pi-research-image img{width:100%;height:100%;max-height:270px;object-fit:contain;padding:12px}.pi-section{padding:14px 0;border-top:1px solid var(--line)}.pi-section:first-of-type{margin-top:12px}.pi-section h4{margin:0 0 8px;font-size:13px}.pi-section p{margin:0;color:#44515e;line-height:1.55;font-size:13px}.pi-feature-list{margin:0;padding-left:20px;color:#3f4c59;font-size:13px;line-height:1.55}.pi-feature-list li+li{margin-top:4px}.pi-spec-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}.pi-spec-grid>div{background:#f6f8fa;border-radius:10px;padding:9px}.pi-spec-grid b{display:block;font-size:12px;color:#4b5563}.pi-spec-grid span{font-size:12px}.pi-thumb-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;padding:8px}.pi-thumb{background:#fff;border:1px solid var(--line);border-radius:12px;overflow:hidden}.pi-thumb img{width:100%;aspect-ratio:1;object-fit:cover}.pi-thumb .remove-photo{width:calc(100% - 12px);margin:6px}.pi-stock-fallback{padding:8px}.pi-stock-fallback img{width:100%;max-height:320px;object-fit:contain;background:#fff;border-radius:10px}.customer-grid{grid-template-columns:1fr!important}.pi-product-card{display:grid;grid-template-columns:minmax(300px,42%) 1fr;overflow:hidden}.pi-product-media{padding:18px;background:#f7f8f9;border-right:1px solid var(--line)}.pi-product-card .customer-image{min-height:390px;background:#fff;border:1px solid var(--line);border-radius:14px;overflow:hidden}.pi-product-card .customer-image img{padding:16px}.pi-product-thumbs{display:grid;grid-template-columns:repeat(5,1fr);gap:7px;margin-top:9px}.pi-product-thumbs img{width:100%;aspect-ratio:1;object-fit:cover;background:#fff;border:1px solid var(--line);border-radius:9px}.pi-product-copy{padding:22px}.pi-product-copy h3{font-size:25px;line-height:1.25;margin:4px 0 7px}.pi-price{margin:18px 0}.pi-price strong{display:block;font-size:30px}.pi-price .customer-msrp{display:block;margin-bottom:2px}@media(max-width:760px){.pi-research-layout,.pi-product-card{grid-template-columns:1fr}.pi-product-media{border-right:0;border-bottom:1px solid var(--line)}.pi-spec-grid{grid-template-columns:1fr}.pi-thumb-grid{grid-template-columns:repeat(2,1fr)}}`;
document.head.appendChild(css);

ensurePhotoEnhancements();
// Enrichment cache ownership belongs to app.js / product-details-v3.
// Loading a newer UI helper must never erase completed model research or
// restart searches on another signed-in device.
if(state?.units?.length&&typeof LOOKUP_VERSION!=='undefined'&&state.lookupVersion!==LOOKUP_VERSION){
  state.enrichment=state.enrichment||{};
  state.websiteDrafts=state.websiteDrafts||{};
  state.lookupVersion=LOOKUP_VERSION;
  save();
}
