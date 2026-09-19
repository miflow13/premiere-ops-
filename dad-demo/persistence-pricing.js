const PREMIER_HISTORY_KEY='premier-intake-manifest-history-v1';
const PREMIER_ACTIVE_KEY='premier-dynamic-demo-v1';
const PREMIER_PHOTO_DB='premier-intake-photos-v1';
const PREMIER_PHOTO_STORE='photos';
const PREMIER_HISTORY_LIMIT=30;

function manifestIdentity(snapshot=state){
  if(!snapshot)return '';
  let id=snapshot.manifestId||'';
  if(!id){
    const token=(globalThis.crypto&&crypto.randomUUID?crypto.randomUUID():`${Date.now()}-${Math.random().toString(16).slice(2)}`);
    id=`manifest-${token}`;
  }
  id=window.premierRuntime?.pipe('manifest:identity',id,{snapshot})||id;
  snapshot.manifestId=id;
  return id;
}
function cloneJson(value){return JSON.parse(JSON.stringify(value));}
function loadLocalManifestHistory(){
  try{const rows=JSON.parse(localStorage.getItem(PREMIER_HISTORY_KEY)||'[]');return Array.isArray(rows)?rows:[];}catch{return [];}
}
function loadManifestHistory(){
  const local=loadLocalManifestHistory();
  return window.premierRuntime?.pipe('history:load',local,{limit:PREMIER_HISTORY_LIMIT})||local;
}
function saveManifestHistory(rows){
  const prepared=window.premierRuntime?.pipe('history:save',Array.isArray(rows)?rows:[],{limit:PREMIER_HISTORY_LIMIT})||rows||[];
  localStorage.setItem(PREMIER_HISTORY_KEY,JSON.stringify(prepared.slice(0,PREMIER_HISTORY_LIMIT)));
}
function manifestProgress(snapshot){
  if(!snapshot?.units?.length)return {done:0,total:4,label:'Empty'};
  const map=new Map();snapshot.units.forEach(u=>{if(!map.has(u.model))map.set(u.model,[]);map.get(u.model).push(u);});
  const gs=[...map.entries()],w=snapshot.workflow||{};
  const details=Boolean(w.detailsReviewed)||gs.every(([model])=>['found','review'].includes(snapshot.enrichment?.[model]?.status));
  const review=Boolean(w.reviewed);
  const prices=gs.every(([,units])=>units[0]?.premier!==null&&units[0]?.premier!==undefined&&units[0]?.premier!=='');
  const photos=Boolean(w.photosSkipped)||snapshot.units.every(u=>Boolean(u.photos?.front)||Boolean(snapshot.enrichment?.[u.model]?.selected_image||snapshot.enrichment?.[u.model]?.image_url||snapshot.enrichment?.[u.model]?.image));
  const done=[details,review,prices,photos].filter(Boolean).length;
  return {done,total:4,label:(w.completedAt||w.syncedAt)?'Complete':`${done}/4 steps`};
}
function prepareManifestSave(reason='autosave'){
  if(!state?.units?.length)return null;
  manifestIdentity(state);
  state.savedAt=new Date().toISOString();
  state.saveReason=reason;
  return state.savedAt;
}
function upsertManifestHistory(reason='autosave',{touch=true}={}){
  if(!state?.units?.length)return;
  if(touch||!state.savedAt)prepareManifestSave(reason);
  const id=manifestIdentity(state),snapshot=cloneJson(state),rows=loadLocalManifestHistory().filter(row=>row.id!==id);
  rows.unshift({id,shipmentName:state.shipmentName||state.sourceFilename||'Shipment',sourceFilename:state.sourceFilename||'',importedAt:state.importedAt||state.savedAt,savedAt:state.savedAt,status:(state.workflow?.completedAt||state.workflow?.syncedAt)?'Complete':state.status||'In progress',units:state.units.length,models:new Set(state.units.map(u=>u.model)).size,totalMsrp:state.units.reduce((sum,u)=>sum+(Number(u.msrp)||0),0),progress:manifestProgress(state),snapshot});
  saveManifestHistory(rows);
}
window.premierRuntime?.on('state:before-save',({meta})=>{
  if(state?.units?.length)prepareManifestSave(meta?.reason||'autosave');
});
window.premierRuntime?.on('state:after-save',({meta})=>{
  if(state?.units?.length)upsertManifestHistory(meta?.reason||'autosave',{touch:false});
  refreshPersistenceControls();
});

function openPhotoDb(){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(PREMIER_PHOTO_DB,1);
    req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains(PREMIER_PHOTO_STORE))req.result.createObjectStore(PREMIER_PHOTO_STORE,{keyPath:'key'});};
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
  });
}
async function allPhotoRows(){
  const db=await openPhotoDb();
  return await new Promise((resolve,reject)=>{const tx=db.transaction(PREMIER_PHOTO_STORE,'readonly'),req=tx.objectStore(PREMIER_PHOTO_STORE).getAll();req.onsuccess=()=>resolve(req.result||[]);req.onerror=()=>reject(req.error);});
}
async function deletePhotosForManifest(manifestId){
  if(!manifestId)return;
  try{
    const db=await openPhotoDb(),rows=(await allPhotoRows()).filter(r=>r.manifestId===manifestId);
    if(!rows.length)return;
    await new Promise((resolve,reject)=>{
      const tx=db.transaction(PREMIER_PHOTO_STORE,'readwrite'),store=tx.objectStore(PREMIER_PHOTO_STORE);
      rows.forEach(r=>store.delete(r.key));
      tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);
    });
  }catch(error){console.warn('Could not delete saved manifest photos',error);}
}
async function replacePhotoKind(manifestId,unitId,kind,records){
  if(!manifestId||!unitId)return;const db=await openPhotoDb(),all=await allPhotoRows();
  await new Promise((resolve,reject)=>{const tx=db.transaction(PREMIER_PHOTO_STORE,'readwrite'),store=tx.objectStore(PREMIER_PHOTO_STORE);all.filter(r=>r.manifestId===manifestId&&r.unitId===unitId&&r.kind===kind).forEach(r=>store.delete(r.key));records.forEach((r,index)=>store.put({...r,key:`${manifestId}|${unitId}|${kind}|${index}`,manifestId,unitId,kind,index}));tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});
}
async function blobsFromSession(unitId,kind){
  const records=asRecords(unitId,kind),out=[];
  for(const record of records){try{const original=record.originalUrl?await fetch(record.originalUrl).then(r=>r.blob()):null;const processed=record.processedUrl?await fetch(record.processedUrl).then(r=>r.blob()):null;out.push({name:record.name||'',originalBlob:original,processedBlob:processed});}catch{}}
  return out;
}
async function persistCurrentPhotoKind(manifestId,unitId,kind){await replacePhotoKind(manifestId,unitId,kind,await blobsFromSession(unitId,kind));}
async function restorePhotosForManifest(manifestId){
  if(!manifestId)return;
  try{
    const rows=(await allPhotoRows()).filter(r=>r.manifestId===manifestId).sort((a,b)=>a.index-b.index),grouped=new Map();
    rows.forEach(r=>{const key=`${r.unitId}:${r.kind}`;if(!grouped.has(key))grouped.set(key,[]);grouped.get(key).push({name:r.name||'',originalUrl:r.originalBlob?URL.createObjectURL(r.originalBlob):'',processedUrl:r.processedBlob?URL.createObjectURL(r.processedBlob):''});});
    for(const [key,records] of grouped){const [unitId,kind]=key.split(':');writeRecords(unitId,kind,records);const unit=state?.units?.find(u=>u.unitId===unitId);if(unit){unit.photos=unit.photos||{};unit.photos[kind]=records.length;}}
    if(rows.length){window.premierPersistLocalState?.();refreshPersistenceControls();}
    window.premierRuntime?.emit('photos:restored',{manifestId,count:rows.length});
  }catch(error){console.warn('Could not restore saved photos',error);}
}
window.premierRuntime?.on('photo:changed',async({unit,kind})=>{
  if(!unit||!kind)return;
  await persistCurrentPhotoKind(manifestIdentity(state),unit.unitId,kind);
});
function wrapMultiPhotoInput(id,kind){
  const input=document.getElementById(id);if(!input||input.dataset.persistenceWrapped)return;input.dataset.persistenceWrapped='1';const base=input.onchange;
  input.onchange=e=>{const files=[...(e.target.files||[])],unit=state?.units?.[unitIndex],manifestId=manifestIdentity(state);if(base)base.call(input,e);if(unit&&files.length)setTimeout(()=>persistCurrentPhotoKind(manifestId,unit.unitId,kind),30);};
}
wrapMultiPhotoInput('galleryPhoto','gallery');wrapMultiPhotoInput('damagePhoto','damage');
window.premierRuntime?.on('photo:removed',async({unit,kind})=>{
  if(!unit||!kind)return;
  await persistCurrentPhotoKind(manifestIdentity(state),unit.unitId,kind);
});

function ensurePersistenceScreens(){
  const main=document.querySelector('main');if(!main)return;
  if(!document.getElementById('history')){const section=document.createElement('section');section.id='history';section.className='screen';section.innerHTML=`<div class="head"><button class="back" id="historyBack">‹</button><div><h2>Manifest History</h2><p>Open work saved for later or view completed shipments as read-only records.</p></div></div><div id="manifestHistoryList" class="mh-list"></div>`;main.appendChild(section);section.querySelector('#historyBack').onclick=()=>show('landing');}
  if(!document.getElementById('history-record')){const section=document.createElement('section');section.id='history-record';section.className='screen';section.innerHTML=`<div class="head"><button class="back" id="historyRecordBack">‹</button><div><h2>Completed Shipment</h2><p>Read-only documentation. Customer-facing changes belong in Website Inventory.</p></div></div><div id="historyRecordBody"></div>`;main.appendChild(section);section.querySelector('#historyRecordBack').onclick=()=>show('history');}
}
function manifestRowComplete(row){
  return Boolean(
    row?.snapshot?.workflow?.completedAt||
    row?.snapshot?.workflow?.syncedAt||
    String(row?.status||'').toLowerCase()==='complete'||
    String(row?.progress?.label||'').toLowerCase()==='complete'
  );
}
function historyStatus(row){if(manifestRowComplete(row))return 'Complete';if(row.snapshot?.saveReason==='finish-later')return 'Saved for later';return row.status||'In progress';}
function completedRecordProducts(snapshot){
  const byModel=new Map();
  for(const unit of snapshot?.units||[]){
    const model=String(unit?.model||'').trim()||'Unknown model';
    if(!byModel.has(model))byModel.set(model,{model,qty:0,unit});
    byModel.get(model).qty++;
  }
  return [...byModel.values()].map(row=>{
    const unit=row.unit||{},enrichment=snapshot?.enrichment?.[row.model]||{};
    return {
      ...row,
      title:String(snapshot?.titleOverrides?.[row.model]||unit.resolvedTitle||unit.displayName||enrichment.title||unit.description||`${unit.item||'Appliance'} ${row.model}`).trim(),
      brand:String(unit.resolvedBrand||enrichment.brand||unit.brand||'').trim(),
      retail:unit.retail??unit.msrp??null,
      premier:unit.premier??null,
    };
  });
}
function renderCompletedManifestRecord(row){
  ensurePersistenceScreens();
  const snapshot=row?.snapshot||{},workflow=snapshot.workflow||{},products=completedRecordProducts(snapshot);
  const completedAt=workflow.completedAt||workflow.syncedAt||snapshot.completedAt||row.savedAt||'';
  const completionLabel=workflow.completionMode==='manual-close'?'Closed manually · Website not synced by completion':workflow.syncedAt?'Website synced':'Completed';
  const body=document.getElementById('historyRecordBody');if(!body)return;
  body.innerHTML=`
    <div class="card mh-record-status"><span class="mh-record-check" aria-label="Completed">✓</span><strong>${escapeHtml(completionLabel)}</strong></div>
    <div class="card mh-record-summary">
      <div><div class="eyebrow">Complete · read only</div><strong>${escapeHtml(row.shipmentName||snapshot.shipmentName||'Shipment')}</strong><span>${snapshot.units?.length||row.units||0} appliances · ${products.length||row.models||0} models · ${money(row.totalMsrp||snapshot.units?.reduce((sum,u)=>sum+(Number(u.msrp)||0),0)||0)} MSRP</span><small>${completedAt?`Completed ${new Date(completedAt).toLocaleString()}`:'Completed shipment'}</small></div>
      <div class="mh-record-actions"><button class="btn primary" id="historyRecordWebsite">Website Inventory</button><button class="btn secondary" id="historyRecordHistory">Back to History</button></div>
    </div>
    <div class="mh-record-list">${products.map(product=>`<article class="card mh-record-product"><div><div class="eyebrow">${escapeHtml(product.brand||'Appliance')}</div><strong>${escapeHtml(product.title)}</strong><span>Model # ${escapeHtml(product.model)} · ${product.qty} unit${product.qty===1?'':'s'}</span></div><div class="mh-record-prices"><span>Retail / MSRP <b>${money(product.retail)}</b></span><span>Premier price <b>${money(product.premier)}</b></span></div></article>`).join('')}</div>
    <div class="card mh-record-note"><strong>Shipment record locked</strong><p>This snapshot cannot be resumed, researched again, repriced, or reopened. Edit the live listing from Website Inventory instead.</p></div>`;
  body.querySelector('#historyRecordWebsite').onclick=()=>show('live-prices');
  body.querySelector('#historyRecordHistory').onclick=()=>show('history');
}
async function viewCompletedManifestRecord(id){
  let row=loadManifestHistory().find(item=>item.id===id);
  if(!row)return;
  if(!row.snapshot&&typeof sharedFetchShipment==='function'){
    try{
      const remote=await sharedFetchShipment(id);
      if(remote?.snapshot){
        row={...row,...remote,snapshot:typeof sharedNormalizeSnapshot==='function'?sharedNormalizeSnapshot(remote.snapshot):remote.snapshot};
        const local=loadLocalManifestHistory().filter(item=>item.id!==id);
        saveManifestHistory([{...row,_sharedSynced:true,_sharedSavedAt:remote.savedAt||''},...local]);
      }
    }catch(error){toast(error.message||'Could not load completed shipment');return;}
  }
  if(!manifestRowComplete(row)){return resumeManifest(id);}
  renderCompletedManifestRecord(row);
  show('history-record');
  return row;
}
function archiveCompletedActiveShipment({navigate=true,message=''}={}){
  if(!state?.units?.length||!(state.workflow?.completedAt||state.workflow?.syncedAt))return false;
  const id=manifestIdentity(state);
  upsertManifestHistory('completed',{touch:false});
  try{clearSessionPhotos();}catch{}
  localStorage.removeItem(PREMIER_ACTIVE_KEY);
  state=null;selectedManifest=null;priceIndex=0;unitIndex=0;
  if(typeof manifestFile!=='undefined'&&manifestFile)manifestFile.value='';
  const fileName=document.getElementById('fileName');if(fileName)fileName.textContent='';
  if(typeof processManifest!=='undefined'&&processManifest)processManifest.style.display='none';
  refreshPersistenceControls();
  window.premierRuntime?.emit('shipment:archived',{id});
  if(navigate)show('history');
  if(message)toast(message);
  return true;
}
window.archiveCompletedActiveShipment=archiveCompletedActiveShipment;
window.viewCompletedManifestRecord=viewCompletedManifestRecord;
function renderManifestHistory({refresh=true}={}){
  ensurePersistenceScreens();const list=document.getElementById('manifestHistoryList'),rows=loadManifestHistory();
  if(!rows.length){
    list.innerHTML='<div class="card mh-empty"><strong>No saved manifests yet</strong><p>Your current and completed shipments will appear here automatically.</p></div>';
    window.premierRuntime?.emit('render:history:after',{rows,refresh});
    return;
  }
  list.innerHTML=rows.map(row=>{const complete=manifestRowComplete(row);return `<article class="card mh-card ${complete?'mh-complete':''}" data-manifest-id="${escAttr(row.id)}"><div class="mh-card-main">${complete?'<span class="mh-complete-check" aria-label="Completed">✓</span>':''}<div><div class="eyebrow">${escapeHtml(historyStatus(row))}</div><strong>${escapeHtml(row.shipmentName||'Shipment')}</strong><span>${row.units||0} appliances · ${row.models||0} models · ${money(row.totalMsrp||0)} MSRP</span><small>${complete?'Completed':'Last saved'} ${new Date((row.snapshot?.workflow?.completedAt||row.snapshot?.workflow?.syncedAt||row.savedAt)).toLocaleString()} · ${escapeHtml(row.progress?.label||'')}</small></div></div><div class="mh-actions">${complete?'<button class="btn secondary mh-site">Website Inventory</button>':''}<button class="btn secondary mh-open" data-id="${escAttr(row.id)}" data-complete="${complete?'1':'0'}">${complete?'View Record':'Open'}</button><button class="btn danger mh-delete" data-id="${escAttr(row.id)}" data-name="${escAttr(row.shipmentName||'Shipment')}">Delete</button></div></article>`;}).join('');
  list.querySelectorAll('.mh-site').forEach(btn=>btn.onclick=()=>show('live-prices'));
  list.querySelectorAll('.mh-open').forEach(btn=>btn.onclick=()=>btn.dataset.complete==='1'?viewCompletedManifestRecord(btn.dataset.id):resumeManifest(btn.dataset.id));
  list.querySelectorAll('.mh-delete').forEach(btn=>btn.onclick=()=>deleteManifest(btn.dataset.id,btn.dataset.name));
  window.premierRuntime?.emit('render:history:after',{rows,refresh});
}
async function deleteManifest(id,name='Shipment'){
  const rows=loadManifestHistory(),row=rows.find(x=>x.id===id);if(!row)return;
  const context={
    id,name,row,
    confirmMessage:`Delete "${name}" from Manifest History?\n\nThis removes the saved manifest and its locally stored photos from this browser. It does NOT delete products already published to WooCommerce.`,
    handled:false,
    warning:''
  };
  await window.premierRuntime?.emitAsync('history:delete:before',context);
  if(context.handled)return context.value;
  if(!confirm(context.confirmMessage))return;

  const deletingActive=Boolean(state?.units?.length&&state.manifestId===id);
  context.deletingActive=deletingActive;
  if(deletingActive){
    clearSessionPhotos();
    localStorage.removeItem(PREMIER_ACTIVE_KEY);
    state=null;selectedManifest=null;priceIndex=0;unitIndex=0;
    if(typeof manifestFile!=='undefined'&&manifestFile)manifestFile.value='';
    const fileName=document.getElementById('fileName');if(fileName)fileName.textContent='';
    if(typeof processManifest!=='undefined'&&processManifest)processManifest.style.display='none';
  }
  saveManifestHistory(loadLocalManifestHistory().filter(x=>x.id!==id));
  await deletePhotosForManifest(id);
  await window.premierRuntime?.emitAsync('history:delete:after',context);
  refreshPersistenceControls();
  renderManifestHistory();
  if(deletingActive)show('landing');
  toast(context.warning||'Manifest deleted');
}
async function resumeManifest(id){
  const existing=loadManifestHistory().find(item=>item.id===id);
  if(manifestRowComplete(existing))return viewCompletedManifestRecord(id);
  const context={id,handled:false,value:undefined};
  await window.premierRuntime?.emitAsync('history:resume:before',context);
  if(context.handled)return context.value;
  const row=loadManifestHistory().find(x=>x.id===id);if(!row?.snapshot)return;
  if(state?.units?.length&&manifestIdentity(state)!==id)upsertManifestHistory('switch-manifest');
  clearSessionPhotos();state=cloneJson(row.snapshot);manifestIdentity(state);

  const versionChanged=
    typeof LOOKUP_VERSION!=='undefined' &&
    state.lookupVersion!==LOOKUP_VERSION;

  // A lookup implementation update is not a data change. Keep every saved
  // research result intact; unresolved models can be retried explicitly.
  if(versionChanged){
    state.enrichment=state.enrichment||{};
    state.lookupVersion=LOOKUP_VERSION;
  }

  localStorage.setItem(PREMIER_ACTIVE_KEY,JSON.stringify(state));
  priceIndex=0;unitIndex=0;
  await restorePhotosForManifest(state.manifestId);
  window.premierPersistLocalState?.();
  show('home');
  toast(`Opened ${state.shipmentName}`);
  window.premierRuntime?.emit('history:resume:after',{id,row,state});

  // Opening History is a restore operation, not a new research operation.
  // Keep the exact saved finder state from the originating device. Missing or
  // failed models can be retried explicitly from Product Details.
}
async function saveFinishLater(){
  if(!state?.units?.length)return;
  save({reason:'finish-later',immediate:true});
  try{await window.premierRuntime?.emitAsync('shipment:flush',{reason:'finish-later',manifestId:state.manifestId});}
  catch(error){console.warn('Could not finish shared save before leaving shipment',error);}
  show('landing');
  toast('Saved. You can finish this shipment later.');
}
async function startNewManifest(){
  if(!confirm('Start a new manifest? Your current shipment will stay in Manifest History.'))return;
  if(state?.units?.length){
    save({reason:'new-manifest',immediate:true});
    try{await window.premierRuntime?.emitAsync('shipment:flush',{reason:'new-manifest',manifestId:state.manifestId});}
    catch(error){console.warn('Could not finish shared save before starting a new manifest',error);}
  }
  clearSessionPhotos();localStorage.removeItem(PREMIER_ACTIVE_KEY);state=null;selectedManifest=null;manifestFile.value='';document.getElementById('fileName').textContent='';processManifest.style.display='none';priceIndex=0;unitIndex=0;refreshPersistenceControls();show('landing');toast('Ready for a new manifest');
}
function ensurePersistenceControls(){
  const top=document.querySelector('.top');if(!top)return;let controls=document.getElementById('persistenceControls');
  if(!controls){controls=document.createElement('div');controls.id='persistenceControls';controls.className='pp-top-actions';controls.innerHTML=`<button class="btn secondary compact" id="manifestHistoryButton">History</button><button class="btn secondary compact" id="saveFinishLaterButton">Save & Finish Later</button>`;top.appendChild(controls);controls.querySelector('#manifestHistoryButton').onclick=()=>show('history');controls.querySelector('#saveFinishLaterButton').onclick=saveFinishLater;}
  const newBtn=document.getElementById('newManifest');if(newBtn)newBtn.onclick=startNewManifest;
}
function ensurePriceTask(){
  // Website Inventory is now the single place for post-publish edits.
  document.getElementById('websitePriceTask')?.remove();
}
function refreshPersistenceControls(){
  ensurePersistenceControls();
  ensurePriceTask();
  const complete=typeof shipmentIsComplete==='function'&&shipmentIsComplete();
  const saveBtn=document.getElementById('saveFinishLaterButton');
  if(saveBtn)saveBtn.style.display=state?.units?.length&&!complete?'inline-flex':'none';
  const historyBtn=document.getElementById('manifestHistoryButton');
  const historyCount=loadManifestHistory().length;
  if(historyBtn)historyBtn.textContent=historyCount?`History (${historyCount})`:'History';
  window.premierRuntime?.emit('persistence:controls:after',{complete,historyCount});
}
function wooProductId(model){return state?.websiteDrafts?.[model]?.id||state?.priceSync?.[model]?.id||null;}
async function syncWebsitePrice(model,regularPrice,salePrice,button=null){
  const g=groups().find(x=>x.model===model);if(!g)throw new Error('Model is not in this manifest');
  const regular=regularPrice===''?null:Number(regularPrice),sale=salePrice===''?null:Number(salePrice);
  if(regular!==null&&(!Number.isFinite(regular)||regular<0))throw new Error('Retail price is invalid');if(sale!==null&&(!Number.isFinite(sale)||sale<0))throw new Error('Premier price is invalid');
  if(button){button.disabled=true;button.textContent='Updating…';}
  try{
    const response=await fetch('/api/price',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model,product_id:wooProductId(model),regular_price:regular,sale_price:sale})}),result=await response.json();
    if(!response.ok||result.error)throw new Error(result.error||`WooCommerce error ${response.status}`);
    g.indexes.forEach(i=>{state.units[i].retail=regular;state.units[i].premier=sale;});state.priceSync=state.priceSync||{};state.priceSync[model]={...result,syncedAt:new Date().toISOString(),regular_price:regular,sale_price:sale};
    if(result.id){state.websiteDrafts=state.websiteDrafts||{};state.websiteDrafts[model]={...(state.websiteDrafts[model]||{}),id:result.id,permalink:result.permalink,live:result.live};}
    save();return result;
  }finally{if(button){button.disabled=false;button.textContent='Update Website';}}
}
function renderWebsitePriceManager(){
  if(!state?.units?.length)return;const list=document.getElementById('websitePriceList'),gs=groups();document.getElementById('wpmStatus').textContent=`${gs.length} model${gs.length===1?'':'s'} available`;
  list.innerHTML=gs.map(g=>{const data=listingData(g),u=state.units[g.indexes[0]],sync=state.priceSync?.[g.model],published=state.websiteDrafts?.[g.model],label=sync?.live?'✓ Synced to website':sync?.demo?'Demo sync only':published?.id?'On website':'Not synced yet';return `<article class="card wpm-row"><div class="wpm-product"><div class="eyebrow">${escapeHtml(data.brand||g.item)}</div><strong>${escapeHtml(data.title)}</strong><span>Model / SKU ${escapeHtml(g.model)} · ${g.qty} unit${g.qty===1?'':'s'}</span><small>${escapeHtml(label)}${sync?.syncedAt?` · ${new Date(sync.syncedAt).toLocaleString()}`:''}</small></div><label><span>Retail / MSRP</span><div class="money"><i>$</i><input class="wpm-retail" data-model="${escAttr(g.model)}" inputmode="decimal" value="${u.retail??g.msrp??''}"></div></label><label><span>Premier price</span><div class="money"><i>$</i><input class="wpm-sale" data-model="${escAttr(g.model)}" inputmode="decimal" value="${u.premier??''}"></div></label><button class="btn primary wpm-sync" data-model="${escAttr(g.model)}">Update Website</button></article>`;}).join('');
  list.querySelectorAll('.wpm-sync').forEach(btn=>btn.onclick=async()=>{const row=btn.closest('.wpm-row'),model=btn.dataset.model,regular=row.querySelector('.wpm-retail').value.trim(),sale=row.querySelector('.wpm-sale').value.trim();try{const result=await syncWebsitePrice(model,regular,sale,btn);toast(result.live?'Website price updated':'Demo price update saved');renderWebsitePriceManager();}catch(error){toast(error.message);}});
  document.getElementById('syncAllPrices').onclick=async()=>{const rows=[...list.querySelectorAll('.wpm-row')],button=document.getElementById('syncAllPrices');button.disabled=true;button.textContent='Syncing…';let errors=0,cursor=0;async function worker(){while(cursor<rows.length){const row=rows[cursor++],model=row.querySelector('.wpm-sync').dataset.model;try{await syncWebsitePrice(model,row.querySelector('.wpm-retail').value.trim(),row.querySelector('.wpm-sale').value.trim());}catch{errors++;}}}await Promise.all(Array.from({length:Math.min(4,rows.length)},()=>worker()));button.disabled=false;button.textContent='Sync All Prices';renderWebsitePriceManager();toast(errors?`${errors} price update${errors===1?'':'s'} failed`:'Website prices updated');};
}
window.premierRuntime?.aliasRoute('price-manager','live-prices');
window.premierRuntime?.on('route:after',({to})=>{
  ensurePersistenceScreens();
  if(to==='history')renderManifestHistory();
  refreshPersistenceControls();
});

const ppCss=document.createElement('style');ppCss.textContent=`
.pp-top-actions{display:flex;gap:7px;align-items:center}.mh-list,.wpm-list{display:grid;gap:10px}.mh-card{display:flex;align-items:center;justify-content:space-between;gap:16px}.mh-card-main{display:flex;align-items:center;gap:12px;min-width:0}.mh-card-main>div{min-width:0}.mh-card strong,.wpm-product strong{display:block;font-size:16px;margin-top:3px}.mh-card span,.mh-card small,.wpm-product span,.wpm-product small{display:block;color:var(--muted);font-size:11px;margin-top:4px}.mh-actions{display:flex;gap:7px;align-items:center;flex-wrap:wrap}.mh-complete{border-color:#c9dfd1;background:linear-gradient(145deg,#fff,#f7fcf8)}.mh-complete-check,.mh-record-check{flex:0 0 auto;width:30px;height:30px;border-radius:999px;display:grid!important;place-items:center;background:var(--good);color:#fff!important;font-size:17px!important;font-weight:950;line-height:1;margin:0!important;box-shadow:0 5px 14px rgba(43,117,87,.16)}.mh-open,.mh-delete{min-width:92px}.mh-record-status{margin-bottom:8px;padding:10px 13px;border-color:#c9dfd1;background:#f7fcf8;display:flex;align-items:center;gap:9px}.mh-record-status strong{font-size:11px;color:var(--good)}.mh-record-summary{display:flex;align-items:center;justify-content:space-between;gap:18px;margin-bottom:12px}.mh-record-summary strong{display:block;font-size:20px;margin-top:3px}.mh-record-summary span,.mh-record-summary small{display:block;color:var(--muted);font-size:11px;margin-top:4px}.mh-record-actions{display:flex;gap:8px;flex-wrap:wrap}.mh-record-list{display:grid;gap:9px}.mh-record-product{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:18px;align-items:center}.mh-record-product strong{display:block;font-size:15px;margin-top:3px}.mh-record-product span{display:block;color:var(--muted);font-size:10px;margin-top:3px}.mh-record-prices{display:grid;grid-template-columns:repeat(2,minmax(120px,1fr));gap:8px}.mh-record-prices span{padding:9px 11px;border-radius:10px;background:#f5f7f9;font-size:9px;text-transform:uppercase;letter-spacing:.04em;font-weight:850;color:#667085}.mh-record-prices b{display:block;margin-top:3px;font-size:14px;color:var(--ink);text-transform:none;letter-spacing:0}.mh-record-note{margin-top:12px;border-color:#c9dfd1;background:#f7fcf8}.mh-record-note strong{display:block;font-size:14px}.mh-record-note p{margin:4px 0 0;color:var(--muted);font-size:11px}.btn.danger{background:#fff;color:#a12b2b;border:1px solid #e7bcbc}.btn.danger:hover{background:#fff5f5}.mh-empty{text-align:center}.mh-empty p{color:var(--muted)}.wpm-toolbar{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:12px}.wpm-toolbar strong{display:block;font-size:18px;margin-top:3px}.wpm-toolbar p{margin:4px 0 0;color:var(--muted);font-size:11px}.wpm-row{display:grid;grid-template-columns:minmax(260px,1fr) minmax(150px,190px) minmax(150px,190px) auto;gap:12px;align-items:end}.wpm-row label>span{display:block;font-size:10px;font-weight:900;color:#53606d;margin-bottom:5px}.wpm-row .money input{height:46px;font-size:17px}.wpm-sync{min-width:145px}.wpm-product small{font-weight:800}.task#websitePriceTask{border-style:dashed}@media(max-width:900px){.wpm-row{grid-template-columns:1fr 1fr}.wpm-product{grid-column:1/-1}.wpm-sync{width:100%}}@media(max-width:760px){.pp-top-actions{flex-wrap:wrap;justify-content:flex-end}.mh-card,.wpm-toolbar,.mh-record-summary{flex-direction:column;align-items:stretch}.mh-card-main{align-items:flex-start}.mh-record-product{grid-template-columns:1fr}.mh-record-prices{grid-template-columns:1fr 1fr}.mh-actions{display:grid;grid-template-columns:1fr 1fr}.wpm-row{grid-template-columns:1fr}.wpm-product{grid-column:auto}.mh-open,.mh-delete,.wpm-sync{width:100%}}`;
document.head.appendChild(ppCss);

ensurePersistenceScreens();refreshPersistenceControls();
if(state?.units?.length){
  manifestIdentity(state);
  // Loading is not an edit. Keeping savedAt aligned with sharedRevision lets
  // shared persistence distinguish a clean cache from offline work that still
  // needs to reach the server.
  upsertManifestHistory('loaded',{touch:false});
  const complete=manifestRowComplete({snapshot:state});
  const sharedCompletionConfirmed=Boolean(
    state.sharedEverSynced&&
    state.sharedRevision&&
    String(state.savedAt||'')===String(state.sharedRevision)
  );
  if(complete&&sharedCompletionConfirmed){
    archiveCompletedActiveShipment({navigate:false});
    show('landing');
  }else{
    restorePhotosForManifest(state.manifestId);
  }
}
