const PRODUCT_DETAILS_WORKFLOW_VERSION=23;

function allPremierPricesEntered(){
  if(!state?.units?.length)return false;
  return groups().every(g=>{const value=state.units[g.indexes[0]]?.premier;return value!==null&&value!==undefined&&value!==''&&!Number.isNaN(Number(value));});
}
function totalPremierStockValue(){
  if(!allPremierPricesEntered())return null;
  return state.units.reduce((sum,u)=>sum+(Number(u.premier)||0),0);
}
function ensurePremierTotal(){
  const box=document.querySelector('#home .shipment-value');if(!box)return;
  let totals=box.querySelector('.pd-total-values');
  const currentMsrp=document.getElementById('homeMsrp');
  if(!totals){
    totals=document.createElement('div');totals.className='pd-total-values';
    const msrpParent=currentMsrp?.parentElement;
    if(msrpParent){msrpParent.classList.add('pd-total-block');totals.appendChild(msrpParent);}
    const premier=document.createElement('div');premier.className='pd-total-block';premier.innerHTML='<small>Total Premier value</small><strong id="homePremierTotal">—</strong>';
    totals.appendChild(premier);box.prepend(totals);
  }
  const premier=document.getElementById('homePremierTotal'),value=totalPremierStockValue();
  if(premier)premier.textContent=value===null?'—':money(value);
  const note=box.querySelector(':scope > span');
  if(note)note.textContent=value===null?'Premier total appears once every model has a Premier price.':'Total value of all physical units at their entered Premier prices.';
}

function canonicalDimension(data,kind){
  const direct=data?.dimensions?.[kind.toLowerCase()];if(direct)return direct;
  const specs=data?.specs||{};
  const tests={
    height:[/^height$/i,/^product height/i,/height to top of/i,/overall height/i],
    width:[/^width$/i,/^product width/i,/overall width/i],
    depth:[/^depth$/i,/^product depth/i,/depth \(including handles\)/i,/overall depth/i]
  }[kind.toLowerCase()]||[];
  for(const test of tests){const hit=Object.entries(specs).find(([k,v])=>test.test(k)&&String(v??'').trim());if(hit)return hit[1];}
  return '';
}
function productDimensionsMarkup(data){
  const values=[['Height',canonicalDimension(data,'height')],['Width',canonicalDimension(data,'width')],['Depth',canonicalDimension(data,'depth')]].filter(([,v])=>v);
  return values.length?`<div class="pd-dimensions">${values.map(([k,v])=>`<div><span>${k}</span><strong>${escapeHtml(String(v))}</strong></div>`).join('')}</div>`:'<div class="hint">Height, width, and depth were not available from the verified source.</div>';
}
function aboutText(data,g){
  const e=state.enrichment?.[g.model]||{};
  const about=String(e.about_product||data.description||g.description||'').replace(/\s+/g,' ').trim();
  return about||'No verified product overview was available.';
}
function richerSpecGroups(data){
  const specs=data.specs||{},dimensions=[],details=[];
  Object.entries(specs).forEach(([k,v])=>{
    if(!String(v??'').trim())return;
    if(/height|width|depth|dimension|clearance|door open|cutout|opening/i.test(k))dimensions.push([k,v]);
    else details.push([k,v]);
  });
  return {dimensions,details};
}

// Use the richer enrichment endpoint without changing the manifest importer.
enrichModel=async function(g,force=false){
  if(!state?.enrichment||!g?.model)return null;
  // A shared-save conflict, a history resume, or Start New Manifest can
  // replace `state` while a lookup is in flight. Results must only be written
  // into the shipment that requested them.
  const manifestId=(typeof manifestIdentity==='function'?manifestIdentity(state):state.manifestId)||'';
  const stillActive=()=>Boolean(state?.enrichment)&&(state.manifestId||'')===manifestId;
  const existing=state.enrichment?.[g.model];
  if(typeof shipmentIsComplete==='function'&&shipmentIsComplete()){
    toast('This shipment is complete. Update the live listing from Website Inventory.');
    return existing||null;
  }
  if(existing&&!force&&['found','review','not_found'].includes(existing.status))return existing;
  state.enrichment[g.model]={status:'searching',researchStartedAt:new Date().toISOString()};save();

  const lookup=async(timeoutMs)=>{
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),timeoutMs);
    try{
      const response=await fetch('/api/enrich5',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        signal:controller.signal,
        body:JSON.stringify({
          model:g.model,
          brand:g.brand||'',
          item:g.item,
          description:g.description,
          hint:[g.brand,g.item,g.description].filter(Boolean).join(' ')
        })
      });
      if(!response.ok){
        const error=new Error(`Lookup failed (${response.status})`);
        error.status=response.status;
        throw error;
      }
      return await response.json();
    }finally{
      clearTimeout(timeout);
    }
  };

  try{
    try{
      const first=await lookup(24000);
      if(!stillActive())return null;
      state.enrichment[g.model]=first;
    }catch(firstErr){
      const transient=
        firstErr?.name==='AbortError' ||
        [408,425,429,500,502,503,504].includes(firstErr?.status);
      if(!transient)throw firstErr;
      await new Promise(resolve=>setTimeout(resolve,450));
      const second=await lookup(30000);
      if(!stillActive())return null;
      state.enrichment[g.model]=second;
      if(state.enrichment[g.model]&&typeof state.enrichment[g.model]==='object'){
        state.enrichment[g.model].retried=true;
      }
    }
  }catch(err){
    if(!stillActive())return null;
    const message=err?.name==='AbortError'
      ?'Research timed out twice — retry this model'
      :(err.message||'Lookup failed');
    state.enrichment[g.model]={
      status:'error',model:g.model,error:message,
      description:g.description||'',features:[],specs:{},
      images:[],image_candidates:[],confidence:'low'
    };
  }

  if(!stillActive())return null;
  if(state.enrichment?.[g.model]&&state.enrichment[g.model].status!=='searching'){
    state.enrichment[g.model].researchCompletedAt=new Date().toISOString();
  }
  if(force&&state){
    const w=streamlinedWorkflow();
    w.detailsReviewed=false;
  }
  const result=state.enrichment[g.model];
  window.premierRuntime?.emit('research:model:resolved',{group:g,result,force});
  save({reason:'model-resolved'});
  if(currentScreen==='catalog')renderCatalog();
  window.premierRuntime?.emit('research:model:after',{group:g,result,force});
  return result;
};

async function searchModelPhotos(g,button=null){
  if(!g||!state?.units?.length)return;
  const previous=state.enrichment?.[g.model]||{};
  if(button){button.disabled=true;button.textContent='Searching Photos…';}
  try{
    if(typeof premierResearchExactModelImages!=='function')throw new Error('Photo research helper is unavailable. Refresh and try again.');
    const found=await premierResearchExactModelImages({
      model:g.model,
      brand:g.brand||previous.brand||'',
      item:g.item||'',
      description:g.description||previous.description||'',
      hint:[g.brand||previous.brand,g.item,g.description||previous.description].filter(Boolean).join(' ')
    });
    const candidates=found.candidates||[];
    const images=candidates.map(candidate=>candidate.url).filter(Boolean);
    const imageUrl=found.imageUrl||'';
    state.enrichment[g.model]={
      ...previous,
      images,
      image_candidates:candidates,
      image_url:imageUrl,
      image:imageUrl,
      selected_image:previous.selected_image||imageUrl||'',
      photoSearchAt:new Date().toISOString(),
      photoSearchProviders:found.providers||previous.photoSearchProviders||null
    };
    save({reason:'photo-search'});
    renderCatalog();
    const count=candidates.length;
    toast(count?`Found ${count} photo option${count===1?'':'s'}`:'No verified photo found for this model');
  }catch(error){
    toast(error.message||'Could not search for a photo');
    if(button){button.disabled=false;button.textContent='🔎 Search for Photo';}
  }
}
window.searchModelPhotos=searchModelPhotos;

renderCatalog=function(){
  const gs=groups(),wrap=document.getElementById('catalogList');wrap.innerHTML='';
  const completed=gs.filter(g=>['found','review','not_found','error'].includes(state.enrichment?.[g.model]?.status)).length;
  document.getElementById('catalogProgress').textContent=`${completed} of ${gs.length} researched`;
  gs.forEach(g=>{
    const data=listingData(g),e=state.enrichment?.[g.model]||{},first=state.units[g.indexes[0]],uploaded=getPhoto(first.unitId,'front'),hero=listingPhotoUrl(uploaded)||data.image_url||'',groupspec=richerSpecGroups(data),card=document.createElement('article');
    card.className='catalog-card pd-detail-card';
    const badge=e.identity_conflict?'Needs review · brand/title conflict':e.status==='found'?'Verified match':e.status==='searching'?'Searching…':e.status==='review'?'Needs review':e.status==='error'?'Lookup error':e.status==='not_found'?'Not found':'Waiting';
    const identityNote=e.identity_conflict?'<div class="pd-identity-warning"><strong>Check product identity</strong><span>The sources disagree on the brand or product title. Confirm this exact model before continuing.</span></div>':'';
    card.innerHTML=`<div class="pd-product-top"><div class="pd-detail-image">${hero?`<img src="${escAttr(hero)}" alt="${escAttr(data.title)}" onerror="this.remove()">`:'<span>No verified image yet</span>'}</div><div class="pd-product-summary"><div class="catalog-top"><div><div class="eyebrow">${escapeHtml(data.brand||g.item)}</div><h3>${escapeHtml(data.title)}</h3><div class="catalog-model">Model # ${escapeHtml(g.model)} · ${g.qty} unit${g.qty===1?'':'s'}</div></div><span class="status-pill ${e.identity_conflict||e.status==='review'||e.status==='searching'?'work':e.status==='found'?'good':'bad'}">${badge}</span></div><div class="money-meta"><span>MSRP ${money(g.msrp)}</span><span class="private">Internal cost ${money(g.cost)}</span></div><section class="pd-section"><h4>Dimensions</h4>${productDimensionsMarkup({...data,dimensions:e.dimensions||{}})}</section></div></div>${identityNote}<section class="pd-section pd-about"><h4>About This Product</h4><p>${escapeHtml(aboutText(data,g))}</p></section><section class="pd-section"><h4>Stock Photo</h4><p class="hint">Pick a photo of this exact model, if one is shown.</p>${imagePickerMarkup(g,data)}</section><details class="pd-more"><summary>More product info</summary><section class="pd-section"><h4>Highlights</h4>${featureMarkup(data.features,12)}</section>${groupspec.dimensions.length?`<section class="pd-section"><h4>Full Dimensions</h4>${specTable(groupspec.dimensions)}</section>`:''}<section class="pd-section"><h4>Product Details</h4>${groupspec.details.length?specTable(groupspec.details):'<div class="hint">No additional verified product details found yet.</div>'}</section><div class="source-line">${data.source_url?`Where this came from: ${escapeHtml(data.source_url)}`:'No verified source confirmed'}${e.detail_sources?.length?`<br>Other source${e.detail_sources.length===1?'':'s'}: ${e.detail_sources.map(escapeHtml).join(' · ')}`:''}${e.field_sources?.dimensions?`<br>Dimensions from: ${escapeHtml(e.field_sources.dimensions)}`:''}${e.field_sources?.description?`<br>Description from: ${escapeHtml(e.field_sources.description)}`:''}</div></details><div class="catalog-actions"><button class="btn secondary retry" data-model="${escAttr(g.model)}">Research Again</button><button class="btn secondary preview-one" data-model="${escAttr(g.model)}">Customer Preview</button></div>`;
    wrap.appendChild(card);
  });
  wrap.querySelectorAll('.retry').forEach(btn=>btn.onclick=async()=>{const g=gs.find(x=>x.model===btn.dataset.model);if(!g)return;btn.disabled=true;btn.textContent='Researching…';await enrichModel(g,true);renderCatalog();bindProductDetailsComplete();});
  wrap.querySelectorAll('.preview-one').forEach(btn=>btn.onclick=()=>{show('customer');setTimeout(()=>renderCustomerPreview(btn.dataset.model),0);});
  wrap.querySelectorAll('.pi-stock-choice').forEach(btn=>btn.onclick=()=>setStockImage(btn.dataset.model,btn.dataset.url));
  wrap.querySelectorAll('.pi-photo-search').forEach(btn=>btn.onclick=async()=>{const g=gs.find(x=>x.model===btn.dataset.model);if(g)await searchModelPhotos(g,btn);});
  setTimeout(bindProductDetailsComplete,0);
  window.premierRuntime?.emit('render:catalog:after',{groups:gs});
};

window.premierRuntime?.on('stats:after',()=>ensurePremierTotal());
window.premierRuntime?.on('pricing:model:after',()=>ensurePremierTotal());

const pdCss=document.createElement('style');pdCss.textContent=`
.pd-more{margin-top:12px;border:1px solid var(--line);border-radius:14px;background:#fafbfc}.pd-more>summary{cursor:pointer;min-height:48px;display:flex;align-items:center;padding:12px 14px;font-size:14px;font-weight:850;color:var(--navy)}.pd-more>.pd-section,.pd-more>.source-line{padding:0 14px 12px}
#home .shipment-value{align-items:center}.pd-total-values{display:flex;gap:28px;align-items:center}.pd-total-block small{display:block;color:#cfdae5;font-size:13px;font-weight:800;text-transform:uppercase;letter-spacing:.07em}.pd-total-block strong{display:block;font-size:30px;line-height:1;margin-top:4px}.pd-detail-card{padding:18px}.pd-product-top{display:grid;grid-template-columns:220px 1fr;gap:20px}.pd-detail-image{min-height:220px;border:1px solid var(--line);border-radius:16px;background:#f7f8f9;display:grid;place-items:center;overflow:hidden;color:var(--muted);font-size:13px}.pd-detail-image img{width:100%;height:100%;max-height:280px;object-fit:contain;padding:12px}.pd-product-summary h3{font-size:22px;line-height:1.3;margin:4px 0 6px}.pd-section{border-top:1px solid var(--line);padding:17px 0}.pd-identity-warning{display:flex;gap:10px;align-items:flex-start;margin:14px 0 2px;padding:11px 13px;border:1px solid #e5c77e;background:#fff8e7;border-radius:12px}.pd-identity-warning strong{font-size:13px;color:#725117;white-space:nowrap}.pd-identity-warning span{font-size:12px;line-height:1.45;color:#725117}.pd-section h4{font-size:16px;margin:0 0 10px}.pd-section p{margin:0;color:#3f4d59;line-height:1.65;font-size:14px}.pd-about p{font-size:15px;max-width:900px}.pd-dimensions{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.pd-dimensions>div{background:#f5f7f9;border-radius:12px;padding:11px}.pd-dimensions span{display:block;font-size:12px;font-weight:900;color:#667085;text-transform:uppercase;letter-spacing:.04em}.pd-dimensions strong{display:block;font-size:16px;margin-top:3px}.pd-detail-card .wf-spec-table{max-width:100%}@media(max-width:760px){#home .shipment-value{align-items:flex-start}.pd-total-values{width:100%;justify-content:space-between;gap:15px}.pd-total-block strong{font-size:24px}.pd-product-top{grid-template-columns:1fr}.pd-dimensions{grid-template-columns:repeat(3,1fr)}.pd-about p{font-size:14px}}@media(max-width:480px){.pd-dimensions{grid-template-columns:1fr}.pd-total-values{flex-direction:column;align-items:flex-start}}
`;document.head.appendChild(pdCss);

ensurePremierTotal();
if(state?.units?.length&&state.lookupVersion!==PRODUCT_DETAILS_WORKFLOW_VERSION){
  // Workflow-version changes must never erase finder results that were already
  // completed on another device. Preserve the shared enrichment snapshot and
  // simply mark it as compatible with the current UI version.
  state.enrichment=state.enrichment||{};
  state.websiteDrafts=state.websiteDrafts||{};
  state.lookupVersion=PRODUCT_DETAILS_WORKFLOW_VERSION;
  save();
}
