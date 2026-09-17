const PREMIER_VISUAL_FIXES_VERSION=1;

function vfUniqueUrls(values){
  return [...new Set(values.flat().filter(Boolean).map(value=>typeof value==='string'?value.trim():String(value||'').trim()).filter(Boolean))];
}

function vfImageUrlsForGroup(group){
  if(!group)return [];
  const data=listingData(group),enrichment=state.enrichment?.[group.model]||{},first=state.units?.[group.indexes?.[0]],uploaded=first&&typeof getPhoto==='function'?getPhoto(first.unitId,'front'):null;
  const candidates=Array.isArray(enrichment.image_candidates)?enrichment.image_candidates.map(candidate=>typeof candidate==='string'?candidate:candidate?.url):[];
  return vfUniqueUrls([
    uploaded?.processedUrl,
    uploaded?.originalUrl,
    data?.selected_image,
    data?.image_url,
    enrichment.selected_image,
    enrichment.image_url,
    enrichment.image,
    candidates,
    Array.isArray(data?.images)?data.images:[],
    Array.isArray(enrichment.images)?enrichment.images:[]
  ]);
}

function vfAttachResilientImage(img,urls,placeholder){
  const list=vfUniqueUrls(urls);if(!img||!list.length)return false;
  img.removeAttribute('onerror');
  img.referrerPolicy='no-referrer';
  img.decoding='async';
  img.loading='lazy';
  let index=Math.max(0,list.indexOf(img.getAttribute('src')||''));
  if(index<0)index=0;
  const useCurrent=img.getAttribute('src')&&list.includes(img.getAttribute('src'));
  if(!useCurrent)img.src=list[0];
  img.onerror=()=>{
    index+=1;
    if(index<list.length){img.src=list[index];return;}
    img.style.display='none';
    if(placeholder)placeholder.style.display='grid';
  };
  img.onload=()=>{img.style.display='block';if(placeholder)placeholder.style.display='none';};
  return true;
}

function vfEnsureImageBox(box,group,label='No verified image found'){
  if(!box||!group)return;
  const urls=vfImageUrlsForGroup(group);
  let placeholder=box.querySelector('.vf-image-placeholder');
  if(!placeholder){
    placeholder=document.createElement('div');placeholder.className='vf-image-placeholder';placeholder.innerHTML=`<span>📷</span><small>${escapeHtml(label)}</small>`;box.appendChild(placeholder);
  }
  let img=box.querySelector('img');
  if(!img&&urls.length){img=document.createElement('img');img.alt=listingData(group)?.title||group.model||'Appliance';box.prepend(img);}
  if(img&&urls.length){vfAttachResilientImage(img,urls,placeholder);}
  else placeholder.style.display='grid';
}

function vfDecorateCatalogImages(){
  if(!state?.units?.length)return;
  const gs=groups();
  document.querySelectorAll('#catalogList .pd-detail-card, #catalogList .pi-research-card').forEach((card,index)=>{
    const group=gs[index];if(!group)return;
    const box=card.querySelector('.pd-detail-image, .pi-research-image');
    vfEnsureImageBox(box,group,'No product photo available yet');
  });
}

function vfDecorateFixImages(){
  if(!state?.units?.length)return;
  document.querySelectorAll('#fixesList .sf-fix-card').forEach(card=>{
    const model=card.querySelector('[data-model]')?.dataset.model||card.querySelector('.catalog-model')?.textContent?.match(/Model\s*#?\s*([^·\s]+)/i)?.[1]||'';
    const group=groups().find(item=>String(item.model).toUpperCase()===String(model).toUpperCase());if(!group)return;
    let layout=card.querySelector('.vf-fix-layout');
    if(!layout){
      const content=document.createElement('div');content.className='vf-fix-content';
      while(card.firstChild)content.appendChild(card.firstChild);
      const image=document.createElement('div');image.className='vf-fix-image';
      layout=document.createElement('div');layout.className='vf-fix-layout';layout.append(image,content);card.appendChild(layout);
    }
    vfEnsureImageBox(layout.querySelector('.vf-fix-image'),group,'No research photo found');
  });
}

function vfDecorateCustomerImages(onlyModel=null){
  if(!state?.units?.length)return;
  const gs=groups().filter(group=>!onlyModel||group.model===onlyModel);
  document.querySelectorAll('#customerGrid .customer-card').forEach((card,index)=>{
    const group=gs[index];if(!group)return;
    const box=card.querySelector('.customer-image');
    vfEnsureImageBox(box,group,'No product photo available yet');
  });
}

const vfBaseRenderCatalog=renderCatalog;
renderCatalog=function(){vfBaseRenderCatalog();vfDecorateCatalogImages();};

if(typeof renderFixes==='function'){
  const vfBaseRenderFixes=renderFixes;
  renderFixes=function(){vfBaseRenderFixes();vfDecorateFixImages();};
}

if(typeof renderCustomerPreview==='function'){
  const vfBaseCustomerPreview=renderCustomerPreview;
  renderCustomerPreview=function(onlyModel=null){vfBaseCustomerPreview(onlyModel);vfDecorateCustomerImages(onlyModel);};
}

const visualFixCss=document.createElement('style');
visualFixCss.textContent=`
/* Keep result badges as pills instead of letting flex/grid stretch them vertically. */
.catalog-top{align-items:flex-start!important}
.status-pill{display:inline-flex!important;align-items:center!important;justify-content:center!important;align-self:flex-start!important;flex:0 0 auto!important;width:auto!important;height:auto!important;min-height:0!important;max-height:none!important;line-height:1.15!important;padding:7px 10px!important;border-radius:999px!important;white-space:nowrap!important}

/* Research/fix cards now show the best available verified/researched image and try alternate candidates when a remote image fails. */
.vf-image-placeholder{width:100%;height:100%;min-height:120px;display:none;place-items:center;align-content:center;gap:6px;text-align:center;color:var(--muted);padding:18px}
.vf-image-placeholder span{font-size:25px}.vf-image-placeholder small{font-size:10px;font-weight:800;line-height:1.35}
.vf-fix-layout{display:grid;grid-template-columns:180px minmax(0,1fr);gap:18px;align-items:start}
.vf-fix-image{width:100%;aspect-ratio:1/1;border:1px solid var(--line);border-radius:15px;background:#f7f8f9;display:grid;place-items:center;overflow:hidden}
.vf-fix-image img{width:100%;height:100%;object-fit:contain;padding:10px;background:#fff}
.pd-detail-image,.pi-research-image,.customer-image{position:relative}
.pd-detail-image img,.pi-research-image img,.customer-image img{object-fit:contain}

@media(max-width:760px){
  .catalog-top{display:grid!important;grid-template-columns:minmax(0,1fr)!important;gap:9px!important}
  .catalog-top .status-pill{justify-self:start!important;margin:0!important}
  .vf-fix-layout{grid-template-columns:1fr;gap:14px}
  .vf-fix-image{aspect-ratio:16/10;max-height:260px}
  .vf-fix-image img{padding:12px}
  .pd-product-summary h3,.catalog-title{overflow-wrap:anywhere}
}
`;
document.head.appendChild(visualFixCss);

if(currentScreen==='catalog')vfDecorateCatalogImages();
if(currentScreen==='fixes')vfDecorateFixImages();
if(currentScreen==='customer')vfDecorateCustomerImages();
