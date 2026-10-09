const STREAMLINED_WORKFLOW_VERSION=3;
const RESEARCH_ACTIVE_WINDOW_MS=75000;
// True while Finish & Sync is publishing. Every save() re-renders the guided
// dashboard with a fresh button, so the guard lives here, not on the DOM.
let shipmentSyncInFlight=false;
window.premierShipmentSyncInFlight=()=>shipmentSyncInFlight;

function streamlinedWorkflow(){
  if(!state)return null;
  const w=ensureWorkflowState();
  if(typeof w.detailsReviewed!=='boolean')w.detailsReviewed=false;
  if(typeof w.photosSkipped!=='boolean')w.photosSkipped=false;
  if(!('syncedAt' in w))w.syncedAt=null;
  if(!('syncResults' in w))w.syncResults=null;
  return w;
}
function shipmentIsComplete(snapshot=state){
  return Boolean(snapshot?.workflow?.completedAt||snapshot?.workflow?.syncedAt);
}
window.shipmentIsComplete=shipmentIsComplete;

function researchIsActive(g){
  const entry=state.enrichment?.[g.model];
  if(entry?.status!=='searching')return false;
  if(researchRunning)return true;
  const started=Date.parse(entry.researchStartedAt||'');
  return Number.isFinite(started)&&Date.now()-started<RESEARCH_ACTIVE_WINDOW_MS;
}
// A saved "searching" entry counts as active for RESEARCH_ACTIVE_WINDOW_MS so
// another device's lookup is not interrupted. When nothing is running here,
// re-render once that window ends; otherwise the main button stays disabled as
// "Researching…" until Dad happens to navigate away and back.
let researchWindowTimer=null;
function scheduleResearchWindowRefresh(){
  clearTimeout(researchWindowTimer);
  researchWindowTimer=null;
  if(!state?.units?.length||researchRunning)return;
  let soonest=Infinity;
  for(const g of groups()){
    const entry=state.enrichment?.[g.model];
    if(entry?.status!=='searching')continue;
    const started=Date.parse(entry.researchStartedAt||'');
    if(Number.isFinite(started))soonest=Math.min(soonest,started+RESEARCH_ACTIVE_WINDOW_MS-Date.now());
  }
  if(!Number.isFinite(soonest)||soonest<=0)return;
  researchWindowTimer=setTimeout(()=>{
    researchWindowTimer=null;
    if(state?.units?.length&&typeof renderGuidedDashboard==='function')renderGuidedDashboard();
  },soonest+250);
}
function modelNeedsFix(g){
  const entry=state.enrichment?.[g.model];
  const status=entry?.status;
  if(['not_found','error'].includes(status))return true;
  if(!status)return !researchRunning;
  if(status==='searching')return !researchIsActive(g);
  return false;
}
function modelsNeedingFix(){return groups().filter(modelNeedsFix);}
function wooWritesAvailable(){
  // Shipment publishing is gated separately from listing maintenance. On Vercel
  // production it also requires PREMIER_PRODUCTION_WRITES_ENABLED=true.
  return typeof inventoryStoreState!=='undefined' &&
    inventoryStoreState?.source==='woocommerce-api' &&
    Boolean(inventoryStoreState?.writable) &&
    Boolean(inventoryStoreState?.shipmentWritable);
}

// The dashboard now treats research as automatic, but requires a quick product-details review.
guidedCounts=function(){
  if(!state?.units?.length)return null;
  const gs=groups(),workflow=streamlinedWorkflow();
  const researched=gs.filter(g=>['found','review','not_found','error'].includes(state.enrichment?.[g.model]?.status)).length;
  const unresolved=gs.filter(modelNeedsFix).length;
  const active=gs.filter(researchIsActive).length;
  const searching=researchRunning?Math.max(0,gs.length-researched-unresolved):active;
  const matched=Math.max(0,gs.length-unresolved-searching);
  const priced=gs.filter(g=>{const value=state.units[g.indexes[0]]?.premier;return value!==null&&value!==undefined&&value!=='';}).length;
  const photoReady=workflow.photosSkipped?state.units.length:state.units.filter(u=>photoCount(u,'front')>0||Boolean(researchImageForUnit(u))).length;
  return {gs,workflow,researched,matched,unresolved,searching,active,priced,photoReady};
};

guidedNextStep=function(){
  const c=guidedCounts();
  if(!c)return {key:'upload',label:'Add Manifest',sub:'Start by uploading a shipment manifest.',go:'upload'};
  if(shipmentIsComplete())return {key:'done',label:'Shipment Complete',sub:'This shipment is closed and saved for documentation. Website listings can still be updated from Website Inventory.',done:true};
  if(shipmentSyncInFlight)return {key:'syncing',label:'Syncing website…',sub:'Premier Intake is publishing this shipment to WooCommerce. Keep this page open until it finishes.',disabled:true};
  if(!c.workflow.detailsReviewed){
    if(c.searching>0)return {key:'researching',label:`Researching ${c.researched} of ${c.gs.length} models${c.active?` · ${c.active} active`:''}…`,sub:'Premier Intake is finding titles, specifications, and stock photos automatically.',disabled:true};
    if(c.unresolved>0)return {key:'fixes',label:`Fix ${c.unresolved} product${c.unresolved===1?'':'s'}`,sub:'Only products that need attention are shown.',go:'fixes'};
    return {key:'catalog',label:'Review Product Details',sub:'Check the researched information once, then complete this step.',go:'catalog'};
  }
  if(!c.workflow.reviewed)return {key:'review',label:'Review Shipment',sub:'Confirm the shipment quantities, titles, MSRP, cost, and key specs.',go:'review'};
  if(c.priced<c.gs.length)return {key:'prices',label:`Add Premier Prices · ${c.priced}/${c.gs.length}`,sub:'Enter all Premier prices from one list instead of clicking through appliances.',go:'prices'};
  if(!c.workflow.photosSkipped&&c.photoReady<state.units.length)return {key:'photos',label:`Photos · ${c.photoReady}/${state.units.length}`,sub:'Use verified stock photos, upload real photos, or skip the photo step for this shipment.',go:'photos'};
  if(!c.workflow.syncedAt&&!wooWritesAvailable())return {key:'complete-readonly',label:'Complete Test — No Website Changes',sub:'Save this shipment to History without sending anything to WooCommerce.',finish:true};
  if(!c.workflow.syncedAt)return {key:'sync',label:'Finish & Sync Website',sub:'Send the completed inventory to WooCommerce and update matching products by model number.',finish:true};
  return {key:'done',label:'Shipment Complete',sub:'Inventory has been synced to WooCommerce.',done:true};
};

guidedStepRows=function(){
  const c=guidedCounts();if(!c||shipmentIsComplete())return[];
  return [
    {key:'details',title:'Product details',desc:c.workflow.detailsReviewed?'Reviewed':c.searching?`${c.researched}/${c.gs.length} researched${c.active?` · ${c.active} active`:''}`:c.unresolved?`${c.unresolved} need attention`:'Ready to review',done:Boolean(c.workflow.detailsReviewed),go:c.unresolved?'fixes':'catalog',auto:true},
    {key:'review',title:'Review shipment',desc:c.workflow.reviewed?'Approved':'Check the final shipment information',done:Boolean(c.workflow.reviewed),go:'review'},
    {key:'prices',title:'Premier prices',desc:`${c.priced}/${c.gs.length} models priced`,done:c.priced===c.gs.length,go:'prices'},
    {key:'photos',title:'Photos',desc:c.workflow.photosSkipped?'Skipped':`${c.photoReady}/${state.units.length} units have a listing image`,done:c.workflow.photosSkipped||c.photoReady===state.units.length,go:'photos'}
  ];
};

function ensureFixesScreen(){
  if(document.getElementById('fixes'))return;
  const main=document.querySelector('main');if(!main)return;
  const section=document.createElement('section');section.id='fixes';section.className='screen';
  section.innerHTML=`<div class="head"><button class="back" data-go="home">‹</button><div><h2>Fix Product Matches</h2><p>Only products that need attention are shown here.</p></div></div><div id="fixesSummary" class="card sf-fix-summary"></div><div id="fixesList" class="catalog-list"></div><div class="sticky-actions"><button class="btn primary wide" id="completeFixes">Complete Fixes</button><div class="hint center" id="fixesHint"></div></div>`;
  main.appendChild(section);
  section.querySelector('[data-go="home"]').onclick=()=>show('home');
}

function acceptResearchedMatch(model){
  const e=state.enrichment?.[model];if(!e)return;
  e.status='found';e.confidence=e.confidence==='low'?'manual':e.confidence;e.manualAccepted=true;
  const w=streamlinedWorkflow();w.detailsReviewed=false;save();renderFixes();toast('Match accepted');
}
function useManifestOnly(model){
  const g=groups().find(x=>x.model===model);if(!g)return;
  const existing=state.enrichment?.[model]||{};
  state.enrichment[model]={...existing,status:'found',confidence:'manual',manualAccepted:true,title:fallbackTitle(g,manifestBrand(g)),description:g.description||`${g.item} ${g.model}`,brand:manifestBrand(g)||'',features:[],specs:{},images:[],image_url:'',source_url:''};
  const w=streamlinedWorkflow();w.detailsReviewed=false;save();renderFixes();toast('Using manifest details');
}

function renderFixes(){
  ensureFixesScreen();
  const list=document.getElementById('fixesList'),summary=document.getElementById('fixesSummary'),button=document.getElementById('completeFixes'),hint=document.getElementById('fixesHint');
  const needs=modelsNeedingFix();
  summary.innerHTML=needs.length?`<div class="eyebrow">Needs attention</div><strong>${needs.length} product${needs.length===1?'':'s'} left</strong><p>Retry the lookup, accept a close researched match, or continue using the manifest information.</p>`:`<div class="eyebrow">All fixed</div><strong>✓ Every product is ready</strong><p>Continue to the full Product Details review.</p>`;
  list.innerHTML='';
  needs.forEach(g=>{
    const e=state.enrichment?.[g.model]||{},data=listingData(g),card=document.createElement('div');card.className='catalog-card sf-fix-card';
    const label=e.status==='review'?'Needs review':e.status==='error'?'Lookup error':e.status==='searching'||!e.status?'Research interrupted':'Not found';
    card.innerHTML=`<div class="catalog-top"><div><div class="eyebrow">${escapeHtml(data.brand||g.item)}</div><div class="catalog-title">${escapeHtml(data.title)}</div><div class="catalog-model">Model # ${escapeHtml(g.model)} · ${g.qty} unit${g.qty===1?'':'s'}</div></div><span class="status-pill ${e.status==='review'?'work':'bad'}">${label}</span></div><p class="catalog-desc">${escapeHtml(data.description||g.description||'No description found.')}</p>${Object.keys(data.specs||{}).length?`<section class="pi-section"><h4>Found specs</h4>${specMarkup(data.specs,8)}</section>`:''}<div class="sf-fix-actions"><button class="btn secondary sf-retry" data-model="${escAttr(g.model)}">Research Again</button>${e.status==='review'?`<button class="btn primary sf-accept" data-model="${escAttr(g.model)}">Accept Match</button>`:`<button class="btn primary sf-manifest" data-model="${escAttr(g.model)}">Use Manifest Details</button>`}</div>${e.error?`<div class="source-line">Lookup note: ${escapeHtml(e.error)}</div>`:''}`;
    list.appendChild(card);
  });
  list.querySelectorAll('.sf-retry').forEach(btn=>btn.onclick=async()=>{const g=groups().find(x=>x.model===btn.dataset.model);if(!g)return;btn.disabled=true;btn.textContent='Researching…';await enrichModel(g,true);renderFixes();});
  list.querySelectorAll('.sf-accept').forEach(btn=>btn.onclick=()=>acceptResearchedMatch(btn.dataset.model));
  list.querySelectorAll('.sf-manifest').forEach(btn=>btn.onclick=()=>useManifestOnly(btn.dataset.model));
  button.disabled=needs.length>0;button.textContent=needs.length?`Fix ${needs.length} product${needs.length===1?'':'s'} first`:'Complete Fixes — Review Product Details';
  hint.textContent=needs.length?'Only these products are blocking the next step.':'No other products need attention.';
  button.onclick=()=>{if(modelsNeedingFix().length)return;show('catalog');};
  window.premierRuntime?.emit('render:fixes:after',{needs});
}

function bindProductDetailsComplete(){
  const button=document.getElementById('createWebsiteDrafts');if(!button)return;
  const needs=modelsNeedingFix();
  button.textContent=needs.length?`Fix ${needs.length} product${needs.length===1?'':'s'} first`:'Complete Product Details — Continue';
  button.onclick=()=>{
    if(modelsNeedingFix().length){show('fixes');return;}
    const w=streamlinedWorkflow();w.detailsReviewed=true;save();toast('Product details complete');show('review');
  };
  const hint=button.parentElement?.querySelector('.hint');if(hint)hint.textContent=wooWritesAvailable()?'Website sync happens once, at the end of the guided shipment workflow.':'Safe testing mode: this shipment cannot change WooCommerce.';
}

function savePriceInput(input){
  const g=groups().find(x=>x.model===input.dataset.model);if(!g)return;
  const raw=input.value.trim(),value=raw===''?null:Number(raw);
  g.indexes.forEach(i=>state.units[i].premier=value);
  save({reason:'price-change'});
  input.closest('.sf-price-row')?.classList.toggle('done',value!==null&&!Number.isNaN(value));
  updatePriceListProgress();
  window.premierRuntime?.emit('pricing:model:after',{group:g,value,input});
}
function updatePriceListProgress(){
  const gs=groups(),priced=gs.filter(g=>{const v=state.units[g.indexes[0]]?.premier;return v!==null&&v!==undefined&&v!=='';}).length;
  const label=document.getElementById('sfPriceProgress');if(label)label.textContent=`${priced} of ${gs.length} priced`;
  const btn=document.getElementById('sfPriceContinue');if(btn){btn.disabled=priced!==gs.length;btn.textContent=priced===gs.length?'Save Prices — Continue to Photos':`${gs.length-priced} prices left`;}
}
function renderPricingList(){
  if(!state?.units?.length)return;
  const screen=document.getElementById('prices'),oldCard=document.getElementById('priceCard'),oldDone=document.getElementById('priceDone');if(oldCard)oldCard.style.display='none';if(oldDone)oldDone.style.display='none';
  const heading=screen.querySelector('.head h2');if(heading)heading.textContent='Premier Prices';
  const copy=screen.querySelector('.head p');if(copy)copy.textContent='Enter every Premier price from one list. MSRP is already filled from the manifest.';
  let wrap=document.getElementById('sfPriceList');if(!wrap){wrap=document.createElement('div');wrap.id='sfPriceList';screen.appendChild(wrap);}
  const gs=groups();
  wrap.innerHTML=`<div class="card sf-price-toolbar"><div><div class="eyebrow">Quick pricing</div><strong id="sfPriceProgress"></strong><p>Type a price, press Enter or Tab, and keep moving down the list.</p></div></div><div class="sf-price-list">${gs.map(g=>{const data=listingData(g),u=state.units[g.indexes[0]],done=u.premier!==null&&u.premier!==undefined&&u.premier!=='';return `<div class="sf-price-row ${done?'done':''}"><div class="sf-price-product"><div class="eyebrow">${escapeHtml(data.brand||g.item)}</div><strong>${escapeHtml(data.title)}</strong><span>Model ${escapeHtml(g.model)} · ${g.qty} unit${g.qty===1?'':'s'}</span><small>MSRP ${money(g.msrp)} · Cost ${money(g.cost)}</small></div><label><span>Premier price</span><div class="money"><i>$</i><input class="sf-price-input" data-model="${escAttr(g.model)}" inputmode="decimal" value="${u.premier??''}" placeholder="0.00"></div></label></div>`;}).join('')}</div><div class="sf-price-footer"><button class="btn secondary" id="sfPriceBack">Back to Dashboard</button><button class="btn primary" id="sfPriceContinue">Save Prices — Continue</button></div>`;
  wrap.querySelector('#sfPriceBack').onclick=()=>show('home');
  const inputs=[...wrap.querySelectorAll('.sf-price-input')];
  inputs.forEach((input,index)=>{
    input.oninput=()=>savePriceInput(input);
    input.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();savePriceInput(input);(inputs[index+1]||document.getElementById('sfPriceContinue'))?.focus();}};
  });
  wrap.querySelector('#sfPriceContinue').onclick=()=>{inputs.forEach(savePriceInput);if(guidedCounts().priced!==gs.length){toast('Finish the remaining prices first');return;}show('photos');};
  updatePriceListProgress();
  const first=inputs.find(x=>!x.value);setTimeout(()=>first?.focus(),60);
}

function ensurePhotoSkip(){
  const screen=document.getElementById('photos'),head=screen?.querySelector('.head');if(!screen||!head)return;
  // Skipping is the less common choice, so it sits below the photo task
  // instead of above it.
  let card=document.getElementById('sfPhotoSkip');
  if(!card){
    card=document.createElement('div');card.id='sfPhotoSkip';card.className='card sf-photo-skip';
    const nav=screen.querySelector('.unit-nav');
    if(nav)nav.insertAdjacentElement('beforebegin',card);else screen.appendChild(card);
  }
  const w=streamlinedWorkflow();
  card.innerHTML=w.photosSkipped?`<div><div class="eyebrow">Photos skipped</div><strong>✓ This shipment can continue without photo work</strong><p>You can still come back and add photos later.</p></div><button class="btn secondary" id="sfUndoSkip">Add Photos Instead</button>`:`<div><div class="eyebrow">Optional step</div><strong>No photos for this shipment?</strong><p>You can finish without photos. Verified stock photos are used where there is one.</p></div><button class="btn secondary" id="sfSkipPhotos">Skip All Photos</button>`;
  // Read the workflow at click time: a background refresh can replace `state`
  // after this card is drawn, and a captured copy would be a stale object.
  card.querySelector('#sfSkipPhotos')?.addEventListener('click',()=>{const current=streamlinedWorkflow();if(!current)return;current.photosSkipped=true;save();toast('Photo step skipped');show('home');});
  card.querySelector('#sfUndoSkip')?.addEventListener('click',()=>{const current=streamlinedWorkflow();if(!current)return;current.photosSkipped=false;save();ensurePhotoSkip();renderPhotoStatus();});
  const tag=document.getElementById('tagPhoto')?.closest('.photo-task');if(tag){const sub=tag.querySelector('.photo-task-sub');if(sub)sub.textContent='Optional. Add it when you want the physical serial/model tag saved with the unit.';}
}

window.premierRuntime?.on('render:photo-status:after',({unit:u})=>{
  const tag=document.getElementById('tagStatus');
  if(tag&&u&&!photoCount(u,'tag')){tag.textContent='Optional';tag.className='photo-status';}
});

function nextPhotoUnit(){
  const w=streamlinedWorkflow();if(w.photosSkipped){show('home');return;}
  const u=state.units[unitIndex],g=groups().find(x=>x.model===u.model),data=g?listingData(g):null,hasMain=photoCount(u,'front')>0||Boolean(data?.image_url);
  if(!hasMain){toast('Choose a verified stock photo, upload a main photo, or use Skip All Photos');return;}
  if(unitIndex<state.units.length-1){unitIndex++;renderUnit();toast('Saved. Next appliance.');}else{toast('Photo step complete');show('home');}
}

// One token per shipment + model. /api/woo stores it on the product so a
// retried, double-started, or second-device sync cannot add the same units twice.
function shipmentSyncToken(snapshot,model){
  const manifestId=String(snapshot?.manifestId||'').trim();
  return manifestId?`${manifestId}:${normalizedSku(model)}`:'';
}
// /api/woo creates or restocks a listing without photos and returns the photos
// it still needs. Attaching them is a second request with its own time budget,
// so a slow photo import can no longer publish a listing without photos
// unnoticed. Resolves to '' when the photos are on the website, else a reason.
const PHOTO_ATTACH_RECHECK_MS=8000;
async function attachPendingListingImages(result,model){
  const images=Array.isArray(result?.pending_images)?result.pending_images:[];
  if(!result?.live||!result?.id||!images.length)return '';
  const send=async extra=>{
    const response=await fetch('/api/woo',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'attach_images',product_id:result.id,model,images,...extra})});
    let body={};
    try{body=await response.json();}catch{}
    if(!response.ok)throw new Error(body.error||`WooCommerce error ${response.status}`);
    return body;
  };
  try{
    let outcome=await send({});
    if(outcome.pending){
      // WooCommerce keeps importing after the request gives up; look once more.
      await new Promise(resolve=>setTimeout(resolve,PHOTO_ATTACH_RECHECK_MS));
      outcome=await send({check_only:true});
    }
    return Number(outcome.image_count)>0?'':'WooCommerce did not keep the photos';
  }catch(error){
    return error?.message||'Photos could not be added';
  }
}
function photoWarningNote(results){
  // A repaired model appears twice; its latest result decides.
  const latest=new Map();
  (results||[]).forEach(item=>{if(item?.model)latest.set(item.model,item);});
  const models=[...latest.values()].filter(item=>item.photo_warning).map(item=>item.model);
  if(!models.length)return '';
  const more=models.length>1?` +${models.length-1} more`:'';
  return ` · photos didn't attach for ${models[0]}${more}. Add them in Website Inventory.`;
}
async function syncOneProduct(g){
  const data=listingData(g),first=state.units[g.indexes[0]];
  let imageUrls=[];
  const hasLocalPhotos=Boolean(
    (typeof getPhoto==='function'&&listingPhotoUrl(getPhoto(first.unitId,'front'))) ||
    (typeof asRecords==='function'&&asRecords(first.unitId,'gallery').length)
  );
  if(typeof premierCollectShipmentImages==='function'){
    try{imageUrls=await premierCollectShipmentImages(g,data,first);}
    catch(error){
      if(hasLocalPhotos)throw new Error(`Could not upload listing photos: ${error.message||error}`);
      console.warn('Could not prepare listing images',g.model,error);
    }
  }
  if(!imageUrls.length){
    imageUrls=[data.image_url,...(data.images||[])].filter((src,index,all)=>src&&all.indexOf(src)===index).slice(0,8);
  }
  const enrichment=state.enrichment?.[g.model]||{};
  const syncDescription=String(enrichment.about_product||enrichment.description||data.description||g.description||'').replace(/\s+/g,' ').trim();
  const payload={model:g.model,brand:data.brand||g.brand||'',item:g.item||'',condition:'new',title:data.title,description:syncDescription,features:data.features,specs:data.specs,source_url:data.source_url||'',confidence:data.confidence||'',quantity:g.qty,regular_price:data.retail,sale_price:data.premier,image_url:imageUrls[0]||'',images:imageUrls,status:'publish',sync_token:shipmentSyncToken(state,g.model)};
  let lastError=null;
  for(let attempt=0;attempt<2;attempt++){
    try{
      const response=await fetch('/api/woo',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      let result={};
      try{result=await response.json();}catch{}
      if(response.ok&&!result.error){
        result.photo_warning=await attachPendingListingImages(result,g.model);
        return result;
      }
      const error=new Error(result.error||`WooCommerce error ${response.status}`);
      error.status=response.status;
      if(attempt===0&&(response.status===429||response.status>=500)){
        await new Promise(resolve=>setTimeout(resolve,650));
        lastError=error;
        continue;
      }
      throw error;
    }catch(error){
      lastError=error;
      if(attempt===0&&!error?.status){
        await new Promise(resolve=>setTimeout(resolve,650));
        continue;
      }
      throw error;
    }
  }
  throw lastError||new Error('WooCommerce sync failed');
}

function normalizedSku(value){
  return String(value||'').trim().toUpperCase();
}
function expectedQuantityAfterSync(g){
  // A restock adds to the website's existing stock, so the quantity to verify
  // is whatever /api/woo reported after the write, not the shipment count.
  const result=state?.websiteDrafts?.[g.model];
  const reported=Number(result?.stock_quantity);
  return Number.isFinite(reported)&&result?.live?reported:Number(g.qty);
}
function verifyWooProductFromInventory(g,products,expected=g.qty){
  const matches=(products||[]).filter(product=>normalizedSku(product.sku)===normalizedSku(g.model));
  if(!matches.length){
    return {ok:false,model:g.model,reason:'missing',expectedQuantity:expected};
  }
  if(matches.length>1){
    return {ok:false,model:g.model,reason:'duplicate-sku',expectedQuantity:expected,productIds:matches.map(product=>product.id)};
  }
  const product=matches[0];
  const actualQuantity=product.stock_quantity==null?null:Number(product.stock_quantity);
  const expectedQuantity=Number(expected);
  if(!product.manage_stock||actualQuantity!==expectedQuantity){
    return {
      ok:false,
      model:g.model,
      reason:'quantity-mismatch',
      expectedQuantity,
      actualQuantity,
      productId:product.id,
      manageStock:Boolean(product.manage_stock)
    };
  }
  if(String(product.status||'').toLowerCase()!=='publish'){
    return {ok:false,model:g.model,reason:'not-published',expectedQuantity,productId:product.id,status:product.status||''};
  }
  return {
    ok:true,
    model:g.model,
    productId:product.id,
    quantity:actualQuantity,
    status:product.status||''
  };
}
async function verifyShipmentInWoo(gs){
  // Inventory reads are owned by site-prices.js. Force one fresh WooCommerce
  // read after writes, then verify the whole shipment from that single snapshot.
  await new Promise(resolve=>setTimeout(resolve,450));
  if(typeof window.loadInventoryProducts!=='function'){
    return {
      checks:gs.map(g=>({ok:false,model:g.model,reason:'inventory-reader-unavailable'})),
      verified:[],
      failures:gs.map(g=>({ok:false,model:g.model,reason:'inventory-reader-unavailable'})),
      at:new Date().toISOString()
    };
  }
  try{
    const products=await window.loadInventoryProducts({status:'publish',force:true});
    const checks=gs.map(g=>verifyWooProductFromInventory(g,products,expectedQuantityAfterSync(g)));
    return {
      checks,
      verified:checks.filter(check=>check.ok),
      failures:checks.filter(check=>!check.ok),
      at:new Date().toISOString()
    };
  }catch(error){
    const failures=gs.map(g=>({ok:false,model:g.model,reason:'verification-error',error:error.message}));
    return {checks:failures,verified:[],failures,at:new Date().toISOString()};
  }
}
async function flushCompletedShipment(reason){
  try{
    const results=await window.premierRuntime?.emitAsync('shipment:flush',{
      reason,
      manifestId:state?.manifestId||''
    })||[];
    return !results.some(result=>result===false);
  }catch(error){
    console.warn('Completed shipment shared save needs retry',error);
    return false;
  }
}
// Sync checks report short codes; Dad sees a sentence instead.
const SYNC_REASON_TEXT={
  'missing':'not found on the website',
  'duplicate-sku':'listed more than once on the website',
  'quantity-mismatch':'the website quantity does not match',
  'not-published':'on the website but not live yet',
  'sync-error':'could not be saved to the website',
  'not verified':'could not be checked'
};
function syncReasonText(reason){return SYNC_REASON_TEXT[reason]||String(reason||'could not be checked');}
async function closeManifestComplete(){
  if(!state?.units?.length||shipmentIsComplete())return;
  if(shipmentSyncInFlight){
    toast('Website sync is still running. Wait for it to finish.');
    return;
  }
  if(researchRunning){
    toast('Still looking up products. Try again when that finishes.');
    return;
  }
  const c=guidedCounts(),remaining=[];
  if(c?.unresolved)remaining.push(c.unresolved+' product match'+(c.unresolved===1?'':'es')+' unresolved');
  if(c&&!c.workflow.detailsReviewed)remaining.push('product details not reviewed');
  if(c&&!c.workflow.reviewed)remaining.push('shipment review not approved');
  if(c&&c.priced<c.gs.length)remaining.push((c.gs.length-c.priced)+' model'+(c.gs.length-c.priced===1?'':'s')+' without Premier price');
  if(c&&!c.workflow.photosSkipped&&c.photoReady<state.units.length)remaining.push((state.units.length-c.photoReady)+' unit'+(state.units.length-c.photoReady===1?'':'s')+' without listing image');
  const detail=remaining.length?'\n\nUnfinished steps that will be skipped:\n• '+remaining.join('\n• '):'';
  if(!confirm('Close this shipment without putting it on the website?\n\nNothing will be published. The shipment moves to History as a finished record and can’t be changed afterwards.'+detail))return;

  const w=streamlinedWorkflow(),completedAt=new Date().toISOString();
  w.completedAt=completedAt;
  w.completionMode='manual-close';
  w.closedWithoutSync=true;
  state.status='Complete';
  state.completedAt=completedAt;
  save({reason:'manual-complete',immediate:true});
  const persisted=await flushCompletedShipment('manual-complete');
  if(!persisted){
    renderGuidedDashboard();
    toast('Shipment closed. It will finish saving when the connection is back.');
    return;
  }
  if(state?.units?.length&&typeof archiveCompletedActiveShipment==='function'){
    archiveCompletedActiveShipment({navigate:false});
  }
  show('dashboard');
  toast('Shipment closed and moved to History');
  if(typeof loadOperationsDashboard==='function')setTimeout(()=>loadOperationsDashboard(true),0);
}
window.closeManifestComplete=closeManifestComplete;

function setSyncProgress(text){
  const button=document.getElementById('gdContinue');
  if(button)button.textContent=text;
}
async function syncShipmentToWoo(){
  if(shipmentSyncInFlight){toast('Website sync is already running');return;}
  if(!state?.units?.length||shipmentIsComplete())return;
  const gs=groups();
  const descriptionReady=gs.filter(g=>{
    const data=listingData(g),e=state.enrichment?.[g.model]||{};
    return String(e.about_product||e.description||data.description||g.description||'').replace(/\s+/g,' ').trim().length>=40;
  }).length;
  const imageReady=gs.filter(g=>{
    const data=listingData(g),first=state.units[g.indexes[0]];
    return Boolean((typeof getPhoto==='function'&&listingPhotoUrl(getPhoto(first.unitId,'front')))||data.image_url);
  }).length;
  const preflight=[
    `${gs.length} product${gs.length===1?'':'s'}`,
    `${descriptionReady}/${gs.length} descriptions ready`,
    `${imageReady}/${gs.length} main images ready`
  ].join(' · ');
  if(!confirm(`Put this shipment on the website?\n\n${preflight}\n\nOnce it is published, the shipment is closed and saved in History. Later changes are made in Website Inventory.`))return;
  if(shipmentSyncInFlight)return;
  shipmentSyncInFlight=true;
  try{
    await runShipmentSync(gs);
  }catch(error){
    console.warn('Website sync stopped',error);
    toast(error?.message||'Website sync failed. Check Website Inventory before trying again.');
  }finally{
    shipmentSyncInFlight=false;
    if(state?.units?.length&&typeof renderGuidedDashboard==='function')renderGuidedDashboard();
  }
}
async function runShipmentSync(gs){
  const manifestId=state?.manifestId||'';
  // Re-read the workflow object after every await: a shared-save conflict can
  // replace `state` while WooCommerce calls are in flight.
  const workflow=()=>{
    if(!state?.units?.length||(state.manifestId||'')!==manifestId)throw new Error('The shipment changed while syncing. Reload and check Website Inventory before syncing again.');
    return streamlinedWorkflow();
  };
  setSyncProgress('Syncing 0/'+gs.length+'…');
  const results=[],errors=[];let cursor=0,finished=0;
  async function worker(){
    while(cursor<gs.length){
      const g=gs[cursor++];
      try{const result=await syncOneProduct(g);results.push({model:g.model,...result});state.websiteDrafts[g.model]=result;}
      catch(error){errors.push({model:g.model,error:error.message});}
      finished++;
      setSyncProgress(`Syncing ${finished}/${gs.length}…`);
      save();
    }
  }
  // Two concurrent Woo requests is fast enough for a shipment while reducing
  // rate-limit spikes and transient failures on shared hosting.
  await Promise.all(Array.from({length:Math.min(2,gs.length)},()=>worker()));
  workflow().syncResults={results,errors,at:new Date().toISOString()};
  if(errors.length){
    save();
    const first=errors[0],more=errors.length>1?` · +${errors.length-1} more`:'';
    toast(`Sync failed · ${first.model}: ${first.error}${more}`);
    renderGuidedDashboard();
    return;
  }

  setSyncProgress('Verifying website…');
  let verification=await verifyShipmentInWoo(gs);

  // Repair only the models WooCommerce failed to read back correctly.
  // syncOneProduct is an SKU upsert, so successful models are not recreated.
  if(verification.failures.length){
    setSyncProgress(`Repairing ${verification.failures.length} item${verification.failures.length===1?'':'s'}…`);
    const repairErrors=[];
    for(const failure of verification.failures){
      const g=gs.find(group=>normalizedSku(group.model)===normalizedSku(failure.model));
      if(!g)continue;
      try{
        const result=await syncOneProduct(g);
        results.push({model:g.model,repair:true,...result});
        state.websiteDrafts[g.model]=result;
      }catch(error){
        repairErrors.push({model:g.model,error:error.message});
      }
    }
    if(repairErrors.length)errors.push(...repairErrors);
    setSyncProgress('Verifying repaired items…');
    verification=await verifyShipmentInWoo(gs);
  }

  const w=workflow();
  w.syncResults={results,errors,verification,at:new Date().toISOString()};
  if(errors.length||verification.failures.length){
    save();
    const failures=[
      ...errors.map(item=>({model:item.model,reason:item.error||'sync-error'})),
      ...verification.failures
    ];
    const unique=[...new Map(failures.map(item=>[item.model,item])).values()];
    const first=unique[0],more=unique.length>1?` · +${unique.length-1} more`:'';
    const reason=first?.reason||first?.error||'not verified';
    toast(`Some items did not reach the website correctly · ${first?.model||'item'}: ${syncReasonText(reason)}${more}. Check Website Inventory.`);
    renderGuidedDashboard();
    return;
  }

  const photoNote=photoWarningNote(results);
  w.syncedAt=new Date().toISOString();
  w.completedAt=w.syncedAt;
  w.completionMode='woocommerce-sync';
  w.closedWithoutSync=false;
  state.status='Complete';
  state.completedAt=w.completedAt;
  save({reason:'completed',immediate:true});
  const persisted=await flushCompletedShipment('completed');
  if(!persisted){
    renderGuidedDashboard();
    toast('Website synced · shared completion save will retry'+photoNote);
    return;
  }
  if(state?.units?.length&&typeof archiveCompletedActiveShipment==='function'){
    archiveCompletedActiveShipment({navigate:true,message:'Shipment complete · moved to read-only History'+photoNote});
  }else{
    toast('Shipment complete · saved to History'+photoNote);
    renderGuidedDashboard();
  }
  if(typeof loadOperationsDashboard==='function')setTimeout(()=>loadOperationsDashboard(true),0);
}


function snapshotModelGroups(snapshot){
  const byModel=new Map();
  for(const unit of snapshot?.units||[]){
    const model=String(unit?.model||'').trim();
    if(!model)continue;
    if(!byModel.has(model))byModel.set(model,{model,qty:0,units:[]});
    const group=byModel.get(model);
    group.qty+=1;
    group.units.push(unit);
  }
  return [...byModel.values()];
}
function snapshotWooPayload(snapshot,group){
  const first=group.units[0]||{};
  const enrichment=snapshot?.enrichment?.[group.model]||{};
  const titleOverride=snapshot?.titleOverrides?.[group.model];
  const brand=String(first.resolvedBrand||enrichment.brand||first.brand||'').trim();
  const item=String(first.item||'Appliance').trim();
  const title=String(
    titleOverride||
    first.resolvedTitle||
    first.displayName||
    enrichment.title||
    first.description||
    [brand,group.model].filter(Boolean).join(' ')||
    group.model
  ).trim();
  const description=String(
    enrichment.about_product||
    enrichment.description||
    first.description||
    `${item} ${group.model}`
  ).replace(/\s+/g,' ').trim();
  const images=[
    enrichment.selected_image,
    enrichment.image_url,
    enrichment.image,
    ...(Array.isArray(enrichment.images)?enrichment.images:[])
  ].filter((src,index,all)=>src&&all.indexOf(src)===index).slice(0,8);
  return {
    model:group.model,
    brand,
    item,
    condition:'new',
    title,
    description,
    features:Array.isArray(enrichment.features)?enrichment.features:[],
    specs:enrichment.specs&&typeof enrichment.specs==='object'?enrichment.specs:{},
    source_url:enrichment.source_url||'',
    confidence:enrichment.confidence||'',
    quantity:group.qty,
    regular_price:first.retail??first.msrp??null,
    sale_price:first.premier??null,
    image_url:images[0]||'',
    images,
    status:'publish',
    sync_token:shipmentSyncToken(snapshot,group.model)
  };
}
async function syncSnapshotProduct(snapshot,group){
  const response=await fetch('/api/woo',{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify(snapshotWooPayload(snapshot,group))
  });
  let result={};
  try{result=await response.json();}catch{}
  if(!response.ok||result.error){
    const error=new Error(result.error||`WooCommerce error ${response.status}`);
    error.status=response.status;
    error.details=result;
    throw error;
  }
  const photoWarning=await attachPendingListingImages(result,group.model);
  if(photoWarning)result.image_warning=[result.image_warning,photoWarning].filter(Boolean).join(' ');
  return result;
}
function possibleLegacyMatches(model,products){
  const needle=normalizedSku(model);
  if(!needle)return [];
  return (products||[]).filter(product=>{
    if(normalizedSku(product.sku)===needle)return false;
    const text=[
      product.name,
      product.description,
      product.short_description,
      product.overview,
      product.permalink
    ].filter(Boolean).join(' ').toUpperCase();
    return text.includes(needle);
  });
}
function renderHistoryRepairStatus(body,{errors=[],missing=[],warnings=[]}={}){
  if(!body)return;
  let card=body.querySelector('#historyRepairStatus');
  if(!card){
    card=document.createElement('div');
    card.id='historyRepairStatus';
    card.className='card sf-repair-status';
    const summary=body.querySelector('.mh-record-summary');
    if(summary)summary.insertAdjacentElement('afterend',card);
    else body.prepend(card);
  }
  const rows=[];
  for(const item of errors){
    rows.push(`<li><strong>${escapeHtml(item.model)}</strong><span>${escapeHtml(item.error||'WooCommerce write failed')}</span></li>`);
  }
  const errorModels=new Set(errors.map(item=>normalizedSku(item.model)));
  for(const item of missing){
    if(errorModels.has(normalizedSku(item.model)))continue;
    rows.push(`<li><strong>${escapeHtml(item.model)}</strong><span>WooCommerce did not return this SKU after repair.</span></li>`);
  }
  const warningRows=warnings.map(item=>`<li><strong>${escapeHtml(item.model)}</strong><span>Product was created without the saved remote image because WooCommerce could not import it.</span></li>`);
  const hasFailures=rows.length>0;
  card.innerHTML=`
    <div class="eyebrow">${hasFailures?'Repair needs attention':'Repair result'}</div>
    <strong>${hasFailures?'Some products could not be repaired':'Website repair completed'}</strong>
    ${rows.length?`<ul class="sf-repair-errors">${rows.join('')}</ul>`:''}
    ${warningRows.length?`<div class="sf-repair-warnings"><b>Image note</b><ul>${warningRows.join('')}</ul></div>`:''}
    <p>${hasFailures?'These details are the actual WooCommerce response from the repair attempt.':'All repaired SKUs were found in Website Inventory after the write.'}</p>`;
}
async function verifyCompletedRecordWebsite(row,button){
  const snapshot=row?.snapshot;
  if(!snapshot?.units?.length){
    toast('This completed record does not contain a shipment snapshot');
    return;
  }
  if(typeof window.loadInventoryProducts!=='function'){
    toast('Website inventory is not ready yet');
    return;
  }
  const originalText=button?.textContent||'Verify / Repair Website';
  if(button){button.disabled=true;button.textContent='Checking website…';}
  try{
    const groups=snapshotModelGroups(snapshot);
    const products=await window.loadInventoryProducts({status:'publish',force:true});
    const checks=groups.map(group=>verifyWooProductFromInventory(group,products));
    const missing=checks.filter(check=>check.reason==='missing');
    const ambiguous=missing
      .map(check=>({check,matches:possibleLegacyMatches(check.model,products)}))
      .filter(item=>item.matches.length);
    const ambiguousModels=new Set(ambiguous.map(item=>normalizedSku(item.check.model)));
    const safeMissing=missing.filter(check=>!ambiguousModels.has(normalizedSku(check.model)));
    const otherFailures=checks.filter(check=>!check.ok&&check.reason!=='missing');

    if(!missing.length){
      if(otherFailures.length){
        const first=otherFailures[0];
        toast(`Website checked · nothing is missing, but ${otherFailures.length} listing${otherFailures.length===1?' needs':'s need'} a look (${first.model}: ${syncReasonText(first.reason)})`);
      }else{
        toast(`Website checked · all ${groups.length} models are listed with the right quantities`);
      }
      return;
    }

    if(!safeMissing.length){
      const names=ambiguous.map(item=>item.check.model).slice(0,5).join(', ');
      toast(`No safe auto-repairs · ${ambiguous.length} missing SKU${ambiguous.length===1?' has':'s have'} possible legacy listing matches: ${names}`);
      return;
    }

    const missingModels=safeMissing.map(item=>item.model);
    const preview=missingModels.slice(0,8).join(', ')+(missingModels.length>8?` +${missingModels.length-8} more`:'');
    const legacyNote=ambiguous.length
      ? `\n\n${ambiguous.length} additional missing SKU${ambiguous.length===1?' was':'s were'} NOT auto-created because a possible legacy no-SKU listing was found.`
      : '';
    const approved=confirm(
      `Repair ${missingModels.length} safely missing website item${missingModels.length===1?'':'s'}?\n\n`+
      `${preview}\n\nOnly exact SKUs that are absent and have no obvious legacy model-number match will be created. Existing SKU listings will not be updated or overwritten.`+
      legacyNote
    );
    if(!approved)return;

    if(button)button.textContent=`Repairing 0/${missingModels.length}…`;
    const errors=[],warnings=[];
    let finished=0;
    for(const model of missingModels){
      const group=groups.find(item=>normalizedSku(item.model)===normalizedSku(model));
      try{
        if(group){
          const result=await syncSnapshotProduct(snapshot,group);
          if(result?.image_warning)warnings.push({model,error:result.image_warning});
        }
      }catch(error){
        errors.push({model,error:error.message,status:error.status||0});
      }
      finished+=1;
      if(button)button.textContent=`Repairing ${finished}/${missingModels.length}…`;
    }

    if(button)button.textContent='Verifying repair…';
    await new Promise(resolve=>setTimeout(resolve,450));
    const refreshed=await window.loadInventoryProducts({status:'publish',force:true});
    const after=groups.map(group=>verifyWooProductFromInventory(group,refreshed));
    const stillMissing=after.filter(check=>check.reason==='missing');

    if(errors.length||stillMissing.length){
      const combined=[...new Set([...errors.map(item=>item.model),...stillMissing.map(item=>item.model)])];
      renderHistoryRepairStatus(button?.closest('#historyRecordBody')||document.getElementById('historyRecordBody'),{
        errors,
        missing:stillMissing,
        warnings
      });
      const firstError=errors[0];
      toast(
        firstError
          ? `Repair incomplete · ${firstError.model}: ${firstError.error}`
          : `Repair incomplete · ${combined.length} SKU${combined.length===1?'':'s'} still missing after WooCommerce write`
      );
      return;
    }

    const remaining=after.filter(check=>!check.ok);
    renderHistoryRepairStatus(button?.closest('#historyRecordBody')||document.getElementById('historyRecordBody'),{
      errors:[],
      missing:remaining,
      warnings
    });
    toast(
      remaining.length
        ? `Repaired ${missingModels.length} missing item${missingModels.length===1?'':'s'} · ${remaining.length} existing listing${remaining.length===1?' needs':'s need'} review`
        : `Repaired ${missingModels.length} missing item${missingModels.length===1?'':'s'} · website verified`
    );
  }catch(error){
    console.warn('Completed shipment website verification failed',error);
    toast(error.message||'Could not verify completed shipment against website inventory');
  }finally{
    if(button){button.disabled=false;button.textContent=originalText;}
  }
}

window.premierRuntime?.on('render:history-record:after',({row,body})=>{
  if(!row?.snapshot?.units?.length||!body)return;
  const actions=body.querySelector('.mh-record-actions');
  if(!actions||actions.querySelector('#historyRecordVerifyWebsite'))return;
  const button=document.createElement('button');
  button.type='button';
  button.id='historyRecordVerifyWebsite';
  button.className='btn secondary';
  button.textContent='Verify / Repair Website';
  button.onclick=()=>verifyCompletedRecordWebsite(row,button);
  actions.insertBefore(button,actions.querySelector('#historyRecordHistory'));
});

window.premierRuntime?.on('render:guided-dashboard:guard',({dash})=>{
  if(!shipmentIsComplete())return true;
  const w=streamlinedWorkflow(),completedAt=w?.completedAt||w?.syncedAt||state?.completedAt;
  dash.innerHTML=`
    <div class="gd-hero card gd-done sf-complete-record">
      <div class="gd-hero-copy">
        <div class="eyebrow">Shipment complete</div>
        <strong>✓ Complete & saved</strong>
        <p>${completedAt?`Completed ${new Date(completedAt).toLocaleString()}. `:''}This shipment is now a documentation record. There are no remaining shipment steps or warnings.</p>
      </div>
      <div class="sf-complete-actions">
        <button class="btn primary" id="sfManageWebsite">Website Inventory</button>
        <button class="btn secondary" id="sfViewHistory">Shipment History</button>
      </div>
    </div>
    <div class="card sf-complete-note">
      <div class="eyebrow">After completion</div>
      <strong>Need to change something customers see?</strong>
      <p>Edit the live WooCommerce title, description, price, or photos from Website Inventory. The completed shipment record stays closed.</p>
    </div>`;
  dash.querySelector('#sfManageWebsite').onclick=()=>openInventoryBrowser('all');
  dash.querySelector('#sfViewHistory').onclick=()=>show('history');
  const oldTasks=document.querySelector('#home .tasks');if(oldTasks)oldTasks.classList.add('gd-old-tasks');
  const oldStats=document.querySelector('#home .stats');if(oldStats)oldStats.classList.add('gd-old-stats');
  return false;
});
window.premierRuntime?.on('render:guided-dashboard:after',({dash,next})=>{
  scheduleResearchWindowRefresh();
  const w=streamlinedWorkflow();
  const hero=document.querySelector('#guidedDashboard .gd-hero');
  const primary=hero?.querySelector('#gdContinue');
  // Closing without publishing is permanent, so it lives folded away under
  // "More options" instead of beside the main button. Individual items never
  // get it: closing one early locked it as a read-only record with nothing
  // published. Save for Later or Delete (History) are the ways to step away.
  const isItem=typeof historyEntryKind==='function'&&historyEntryKind(state)==='item';
  if(primary&&dash&&!shipmentIsComplete()&&!isItem){
    const more=document.createElement('details');
    more.className='card sf-more-options';
    more.id='sfMoreOptions';
    more.innerHTML='<summary>More options</summary><p>Not putting this shipment on the website? Close it without publishing. It moves to History and can’t be changed afterwards.</p>';
    const close=document.createElement('button');
    close.type='button';
    close.id='sfCloseManifest';
    close.className='btn secondary';
    close.textContent=shipmentSyncInFlight?'Publishing…':researchRunning?'Wait for Product Lookup':'Close Without Publishing';
    close.disabled=Boolean(researchRunning||shipmentSyncInFlight);
    close.onclick=closeManifestComplete;
    more.appendChild(close);
    dash.appendChild(more);
  }
  if(next?.key==='complete-readonly'){
    const btn=document.getElementById('gdContinue');if(btn){btn.textContent='Complete Test — No Website Changes';btn.onclick=closeManifestComplete;}
  }
  if(next?.key==='sync'){
    const btn=document.getElementById('gdContinue');if(btn){btn.textContent='Finish & Sync Website';btn.onclick=syncShipmentToWoo;}
  }
  if(next?.key==='done'){
    const draft=document.getElementById('gdCreateDrafts');if(draft)draft.remove();
    const hero=document.querySelector('#guidedDashboard .gd-hero-copy');
    if(hero)hero.innerHTML=`<div class="eyebrow">Shipment complete</div><strong>✓ Inventory synced to WooCommerce</strong><p>${w.syncedAt?`Completed ${new Date(w.syncedAt).toLocaleString()}.`:''} Matching SKUs were updated and new models were created.</p>`;
  }
});
window.premierRuntime?.on('render:landing:after',()=>{
  if(shipmentIsComplete()){
    const card=document.getElementById('continueCard');
    if(card)card.style.display='none';
  }
});
window.premierRuntime?.on('route:after',({to})=>{
  ensureFixesScreen();
  if(to==='fixes')renderFixes();
  if(to==='catalog')setTimeout(bindProductDetailsComplete,0);
  if(to==='prices')setTimeout(renderPricingList,0);
  if(to==='photos'){setTimeout(()=>{ensurePhotoSkip();const next=document.getElementById('nextUnit');if(next)next.onclick=nextPhotoUnit;renderPhotoStatus();},0);}
});

// Any forced re-research should send Product Details back through review.


const sfCss=document.createElement('style');sfCss.textContent=`
.sf-fix-summary{margin-bottom:12px}.sf-fix-summary strong{display:block;font-size:20px;margin-top:3px}.sf-fix-summary p{margin:5px 0 0;color:var(--muted);font-size:12px}.sf-fix-actions{display:flex;gap:8px;margin-top:12px}.sf-fix-actions .btn{flex:1}.sf-price-toolbar{margin-bottom:10px}.sf-price-toolbar strong{display:block;font-size:20px;margin-top:3px}.sf-price-toolbar p{margin:4px 0 0;color:var(--muted);font-size:12px}.sf-price-list{display:grid;gap:8px}.sf-price-row{display:grid;grid-template-columns:1fr minmax(190px,260px);gap:18px;align-items:center;background:#fff;border:1px solid var(--line);border-radius:15px;padding:13px 14px}.sf-price-row.done{border-color:#b8ddc6;background:#fcfffd}.sf-price-product strong{display:block;font-size:14px;line-height:1.3}.sf-price-product span,.sf-price-product small{display:block;color:var(--muted);font-size:12px;margin-top:3px}.sf-price-row label>span{display:block;font-size:12px;font-weight:900;color:#53606d;margin-bottom:5px}.sf-price-row .money input{height:48px;font-size:18px}.sf-price-footer{position:sticky;bottom:var(--premier-nav-space,0px);display:flex;gap:9px;margin-top:14px;padding:12px 0 4px;background:rgba(244,246,248,.96);backdrop-filter:blur(8px)}.sf-price-footer .btn{flex:1}.sf-photo-skip{display:flex;align-items:center;justify-content:space-between;gap:15px;margin-bottom:13px}.sf-photo-skip strong{display:block;font-size:16px;margin-top:3px}.sf-photo-skip p{margin:4px 0 0;color:var(--muted);font-size:13px}.sf-photo-skip .btn{min-width:180px}@media(max-width:760px){.sf-price-row{grid-template-columns:1fr;gap:10px}.sf-price-footer,.sf-fix-actions,.sf-photo-skip{flex-direction:column;align-items:stretch}.sf-photo-skip .btn{min-width:0}}
`;document.head.appendChild(sfCss);

ensureFixesScreen();
if(state?.units?.length){streamlinedWorkflow();renderGuidedDashboard();}

const sfCompleteCss=document.createElement('style');sfCompleteCss.textContent=`
.sf-complete-record{align-items:center}.sf-more-options{margin-top:12px;padding:0!important;overflow:hidden}.sf-more-options>summary{cursor:pointer;min-height:48px;display:flex;align-items:center;padding:12px 16px;font-size:14px;font-weight:850;color:var(--muted)}.sf-more-options>p{margin:0;padding:0 16px;color:var(--muted);font-size:13px;line-height:1.5}.sf-more-options>.btn{margin:12px 16px 16px}.sf-complete-actions{display:flex;gap:8px;flex-wrap:wrap}.sf-complete-actions .btn{min-width:160px}.sf-complete-note{padding:16px 18px}.sf-complete-note strong{display:block;font-size:15px;margin-top:3px}.sf-complete-note p{margin:5px 0 0;color:var(--muted);font-size:13px;line-height:1.5}.sf-repair-status{margin:0 0 12px;padding:16px 18px}.sf-repair-status>strong{display:block;font-size:15px;margin:3px 0 8px}.sf-repair-status>p{margin:9px 0 0;color:var(--muted);font-size:12px}.sf-repair-errors,.sf-repair-warnings ul{margin:8px 0 0;padding:0;list-style:none;display:grid;gap:7px}.sf-repair-errors li,.sf-repair-warnings li{display:grid;gap:2px;padding:9px 10px;border-radius:10px;background:#fff6f4;border:1px solid #f1d0ca}.sf-repair-errors li strong,.sf-repair-warnings li strong{font-size:13px}.sf-repair-errors li span,.sf-repair-warnings li span{font-size:12px;color:var(--muted);line-height:1.4}.sf-repair-warnings{margin-top:12px}.sf-repair-warnings>b{font-size:12px}
@media(max-width:760px){.sf-complete-actions{display:grid;grid-template-columns:1fr}.sf-complete-actions .btn{width:100%;min-width:0}}
`;document.head.appendChild(sfCompleteCss);
