const PREMIER_NAV_PHOTO_FIX_VERSION=1;

function npUnique(values){
  return [...new Set((values||[]).flat().filter(Boolean).map(v=>String(v).trim()).filter(Boolean))];
}
function npGroupForUnit(unit){
  return unit&&state?.units?.length?groups().find(g=>g.model===unit.model):null;
}
function npImageCandidates(unit){
  const g=npGroupForUnit(unit);if(!g)return[];
  if(typeof vfImageUrlsForGroup==='function'){
    const urls=vfImageUrlsForGroup(g);
    if(urls?.length)return npUnique(urls);
  }
  const e=state?.enrichment?.[g.model]||{},data=typeof listingData==='function'?listingData(g):{},uploaded=typeof getPhoto==='function'?getPhoto(unit.unitId,'front'):null;
  const candidates=Array.isArray(e.image_candidates)?e.image_candidates.map(x=>typeof x==='string'?x:x?.url):[];
  return npUnique([
    uploaded?.processedUrl,uploaded?.originalUrl,
    e.selected_image,data?.selected_image,
    e.image_url,e.image,data?.image_url,
    candidates,
    Array.isArray(e.images)?e.images:[],
    Array.isArray(data?.images)?data.images:[]
  ]);
}
function npAttachImage(img,urls,placeholder){
  const list=npUnique(urls);if(!img||!list.length)return false;
  img.referrerPolicy='no-referrer';img.decoding='async';img.loading='eager';
  let i=0;
  const next=()=>{
    if(i>=list.length){
      img.style.display='none';
      if(placeholder)placeholder.style.display='grid';
      return;
    }
    img.src=list[i++];
  };
  img.onload=()=>{img.style.display='block';if(placeholder)placeholder.style.display='none';};
  img.onerror=next;
  next();
  return true;
}

function npEnsureHeader(){
  const top=document.querySelector('.top');if(!top)return;
  top.classList.add('np-header');
  const brand=top.querySelector('.brand');if(brand){brand.title='Inventory Dashboard';brand.setAttribute('aria-label','Open Inventory Dashboard');}
  const newBtn=document.getElementById('newManifest');
  if(newBtn){newBtn.textContent='+ New Shipment';newBtn.classList.add('np-new-shipment');}
  const controls=document.getElementById('persistenceControls');
  if(controls){
    controls.classList.add('np-header-actions');
    if(!document.getElementById('npDashboardButton')){
      const dash=document.createElement('button');dash.type='button';dash.id='npDashboardButton';dash.className='btn secondary compact';dash.textContent='Dashboard';dash.onclick=()=>show('dashboard');controls.prepend(dash);
    }
  }
  npRefreshHeader();
}
const NP_WORKFLOW_SCREENS=new Set(['home','catalog','fixes','review','prices','photos','customer']);
function npRefreshHeader(){
  const dash=document.getElementById('npDashboardButton');
  if(dash)dash.style.display=currentScreen==='dashboard'?'none':'inline-flex';
  const save=document.getElementById('saveFinishLaterButton');
  if(save&&state?.units?.length)save.textContent='Save for Later';
  // On phones the header row (Save for Later) only belongs on shipment steps.
  const controls=document.getElementById('persistenceControls');
  if(controls)controls.classList.toggle('np-off-workflow',!NP_WORKFLOW_SCREENS.has(currentScreen));
}

function npEnsureUnitOverview(){
  const card=document.querySelector('#photos .unit-card');if(!card)return;
  if(card.querySelector('.np-unit-copy'))return;
  const top=card.querySelector('.unit-top'),desc=card.querySelector('.unit-desc'),count=card.querySelector('.unit-count');
  if(!top||!desc)return;
  const copy=document.createElement('div');copy.className='np-unit-copy';
  const thumb=document.createElement('div');thumb.className='np-unit-thumb';
  thumb.innerHTML='<img alt=""><div class="np-unit-placeholder"><span>📷</span><small>Photo</small></div>';
  card.insertBefore(copy,top);copy.appendChild(top);copy.appendChild(desc);card.appendChild(thumb);
  if(count)thumb.appendChild(count);
}
function npRenderUnitOverview(){
  if(!state?.units?.length)return;
  npEnsureUnitOverview();
  const unit=state.units[unitIndex],thumb=document.querySelector('#photos .np-unit-thumb');if(!unit||!thumb)return;
  const img=thumb.querySelector('img'),placeholder=thumb.querySelector('.np-unit-placeholder'),urls=npImageCandidates(unit);
  if(urls.length)npAttachImage(img,urls,placeholder);
  else{img.removeAttribute('src');img.style.display='none';placeholder.style.display='grid';}
}
function npRenderMainPhotoFallback(){
  if(!state?.units?.length)return;
  const unit=state.units[unitIndex],wrap=document.getElementById('frontPreview');if(!unit||!wrap)return;
  const uploaded=typeof getPhoto==='function'?getPhoto(unit.unitId,'front'):null;
  if(uploaded)return;
  const urls=npImageCandidates(unit);if(!urls.length)return;
  wrap.innerHTML='<div class="np-stock-preview"><div class="np-stock-image"><img alt="Verified product photo"><div class="np-stock-placeholder">Photo unavailable</div></div><div class="photo-note"><strong>Verified stock photo</strong><br>This exact-model image will be used unless you upload the real appliance.</div></div>';
  const img=wrap.querySelector('img'),placeholder=wrap.querySelector('.np-stock-placeholder');
  npAttachImage(img,urls,placeholder);
}
function npRefreshPhotoScreen(){
  if(currentScreen!=='photos'||!state?.units?.length)return;
  npRenderUnitOverview();npRenderMainPhotoFallback();
}

window.premierRuntime?.on('render:unit:after',()=>{
  npRenderUnitOverview();
  npRenderMainPhotoFallback();
});

window.premierRuntime?.on('route:after',({to})=>{
  npEnsureHeader();
  if(to==='photos')setTimeout(npRefreshPhotoScreen,0);
});

window.premierRuntime?.on('persistence:controls:after',()=>npEnsureHeader());
window.premierRuntime?.on('photos:restored',()=>{
  if(currentScreen==='photos'&&state?.units?.length)renderUnit();
});

const npCss=document.createElement('style');
npCss.textContent=`
/* Compact, predictable application navigation. */
.np-header{align-items:center}
.np-header-actions{min-width:0}
#npDashboardButton{display:inline-flex}
#newManifest.np-new-shipment{white-space:nowrap}

/* The unit count used to stretch into a tall pill on mobile. Turn the overview into a real image summary instead. */
#photos .unit-card{display:grid;grid-template-columns:minmax(0,1fr) 118px;gap:16px;align-items:start}
#photos .np-unit-copy{min-width:0}
#photos .unit-top{display:block}
#photos .unit-model{line-height:1.16;overflow-wrap:anywhere}
#photos .unit-desc{line-height:1.45}
#photos .np-unit-thumb{position:relative;width:118px;height:118px;border-radius:16px;background:rgba(255,255,255,.10);border:1px solid rgba(255,255,255,.12);overflow:hidden;display:grid;place-items:center}
#photos .np-unit-thumb>img{width:100%;height:100%;object-fit:contain;background:#fff;padding:8px}
#photos .np-unit-placeholder{width:100%;height:100%;display:none;place-items:center;align-content:center;gap:2px;color:#d8e3ec}
#photos .np-unit-placeholder span{font-size:25px}
#photos .np-unit-placeholder small{font-size:12px;font-weight:900;text-transform:uppercase;letter-spacing:.07em}
#photos .np-unit-thumb .unit-count{position:absolute;right:6px;top:6px;align-self:auto!important;width:auto!important;height:auto!important;min-height:0!important;padding:6px 8px!important;background:rgba(23,50,77,.86)!important;color:#fff!important;border-radius:999px!important;line-height:1!important;font-size:12px!important}
#frontPreview .np-stock-preview{padding:8px}
#frontPreview .np-stock-image{height:min(360px,58vh);background:#fff;border-radius:12px;display:grid;place-items:center;overflow:hidden;position:relative}
#frontPreview .np-stock-image img{width:100%;height:100%;max-height:none;object-fit:contain;padding:12px}
#frontPreview .np-stock-placeholder{display:none;place-items:center;color:var(--muted);font-size:13px;font-weight:800}
#frontPreview .np-stock-preview .photo-note strong{color:var(--good)}

@media(max-width:760px){
  .banner{display:none}
  .top.np-header{display:grid!important;grid-template-columns:minmax(0,1fr) auto!important;grid-template-rows:auto auto;gap:9px 10px!important;padding:10px 14px!important;align-items:center!important}
  .top.np-header .brand{min-width:0;gap:9px}
  .top.np-header .logo{width:38px;height:38px;border-radius:11px;flex:0 0 38px}
  .top.np-header .brand strong{font-size:15px;line-height:1.05;white-space:nowrap}
  .top.np-header .brand small{font-size:12px;line-height:1.2;white-space:nowrap}
  .top.np-header #newManifest{grid-column:2;grid-row:1;min-height:38px!important;padding:8px 11px!important;font-size:12px!important;border-radius:12px!important}
  .top.np-header #persistenceControls{grid-column:1/-1;grid-row:2;display:flex!important;flex-wrap:nowrap!important;justify-content:flex-start!important;gap:6px!important;overflow-x:auto;-webkit-overflow-scrolling:touch;scrollbar-width:none;padding:0 0 1px}
  .top.np-header #persistenceControls::-webkit-scrollbar{display:none}
  /* Dashboard and History live in the bottom nav on phones; the header row
     keeps only Save for Later, and disappears on the Dashboard. */
  .top.np-header #manifestHistoryButton,.top.np-header #npDashboardButton{display:none!important}
  .top.np-header #persistenceControls.dv2-hide-on-dashboard,.top.np-header #persistenceControls.np-off-workflow{display:none!important}
  .top.np-header #persistenceControls .btn{flex:0 0 auto!important;white-space:nowrap!important;min-height:44px!important;padding:7px 12px!important;font-size:12px!important;border-radius:11px!important}
  #photos .unit-card{grid-template-columns:minmax(0,1fr) 96px;gap:11px;padding:15px}
  #photos .np-unit-thumb{width:96px;height:96px;border-radius:14px}
  #photos .unit-model{font-size:clamp(20px,5.7vw,26px)!important}
  #photos .unit-id{font-size:12px}
  #photos .unit-desc{font-size:13px;margin-top:10px}
  .wp-workflow-strip{scrollbar-width:none}
  .wp-workflow-strip::-webkit-scrollbar{display:none}
}
@media(max-width:390px){
  .top.np-header .brand small{display:none}
  #photos .unit-card{grid-template-columns:minmax(0,1fr) 82px}
  #photos .np-unit-thumb{width:82px;height:82px}
}
`;
document.head.appendChild(npCss);

npEnsureHeader();
if(currentScreen==='photos')npRefreshPhotoScreen();
