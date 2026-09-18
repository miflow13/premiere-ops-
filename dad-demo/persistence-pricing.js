const PREMIER_HISTORY_KEY='premier-intake-manifest-history-v1';
const PREMIER_ACTIVE_KEY='premier-dynamic-demo-v1';
const PREMIER_PHOTO_DB='premier-intake-photos-v1';
const PREMIER_PHOTO_STORE='photos';
const PREMIER_HISTORY_LIMIT=30;

function manifestIdentity(snapshot=state){
  if(!snapshot)return '';
  if(!snapshot.manifestId){
    const token=(globalThis.crypto&&crypto.randomUUID?crypto.randomUUID():`${Date.now()}-${Math.random().toString(16).slice(2)}`);
    snapshot.manifestId=`manifest-${token}`;
  }
  return snapshot.manifestId;
}
function cloneJson(value){return JSON.parse(JSON.stringify(value));}
function loadManifestHistory(){
  try{const rows=JSON.parse(localStorage.getItem(PREMIER_HISTORY_KEY)||'[]');return Array.isArray(rows)?rows:[];}catch{return [];}
}
function saveManifestHistory(rows){localStorage.setItem(PREMIER_HISTORY_KEY,JSON.stringify(rows.slice(0,PREMIER_HISTORY_LIMIT)));}
function manifestProgress(snapshot){
  if(!snapshot?.units?.length)return {done:0,total:4,label:'Empty'};
  const map=new Map();snapshot.units.forEach(u=>{if(!map.has(u.model))map.set(u.model,[]);map.get(u.model).push(u);});
  const gs=[...map.entries()],w=snapshot.workflow||{};
  const details=Boolean(w.detailsReviewed)||gs.every(([model])=>['found','review'].includes(snapshot.enrichment?.[model]?.status));
  const review=Boolean(w.reviewed);
  const prices=gs.every(([,units])=>units[0]?.premier!==null&&units[0]?.premier!==undefined&&units[0]?.premier!=='');
  const photos=Boolean(w.photosSkipped)||snapshot.units.every(u=>Boolean(u.photos?.front)||Boolean(snapshot.enrichment?.[u.model]?.selected_image||snapshot.enrichment?.[u.model]?.image_url||snapshot.enrichment?.[u.model]?.image));
  const done=[details,review,prices,photos].filter(Boolean).length;
  return {done,total:4,label:w.syncedAt?'Synced':w.completedAt?'Complete':`${done}/4 steps`};
}
function upsertManifestHistory(reason='autosave'){
  if(!state?.units?.length)return;
  const id=manifestIdentity(state);state.savedAt=new Date().toISOString();state.saveReason=reason;
  const snapshot=cloneJson(state),rows=loadManifestHistory().filter(row=>row.id!==id);
  rows.unshift({id,shipmentName:state.shipmentName||state.sourceFilename||'Shipment',sourceFilename:state.sourceFilename||'',importedAt:state.importedAt||state.savedAt,savedAt:state.savedAt,status:state.status||((state.workflow||{}).syncedAt?'Published to Website':'In progress'),units:state.units.length,models:new Set(state.units.map(u=>u.model)).size,totalMsrp:state.units.reduce((sum,u)=>sum+(Number(u.msrp)||0),0),progress:manifestProgress(state),snapshot});
  saveManifestHistory(rows);
}
const ppBaseSave=save;
save=function(){if(state?.units?.length)manifestIdentity(state);ppBaseSave();if(state?.units?.length)upsertManifestHistory('autosave');refreshPersistenceControls();};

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
    if(rows.length){ppBaseSave();refreshPersistenceControls();}
  }catch(error){console.warn('Could not restore saved photos',error);}
}
const ppBaseFrontPhoto=handleFrontPhoto;
handleFrontPhoto=async function(file){const unit=state?.units?.[unitIndex],manifestId=manifestIdentity(state);await ppBaseFrontPhoto(file);if(unit)await persistCurrentPhotoKind(manifestId,unit.unitId,'front');};
const ppBaseSimplePhoto=handleSimplePhoto;
handleSimplePhoto=function(kind,file){const unit=state?.units?.[unitIndex],manifestId=manifestIdentity(state);ppBaseSimplePhoto(kind,file);if(unit)setTimeout(()=>persistCurrentPhotoKind(manifestId,unit.unitId,kind),0);};
function wrapMultiPhotoInput(id,kind){
  const input=document.getElementById(id);if(!input||input.dataset.persistenceWrapped)return;input.dataset.persistenceWrapped='1';const base=input.onchange;
  input.onchange=e=>{const files=[...(e.target.files||[])],unit=state?.units?.[unitIndex],manifestId=manifestIdentity(state);if(base)base.call(input,e);if(unit&&files.length)setTimeout(()=>persistCurrentPhotoKind(manifestId,unit.unitId,kind),30);};
}
wrapMultiPhotoInput('galleryPhoto','gallery');wrapMultiPhotoInput('damagePhoto','damage');
const ppBaseRemovePhoto=removePhoto;
removePhoto=function(kind,index=0){const unit=state?.units?.[unitIndex],manifestId=manifestIdentity(state);ppBaseRemovePhoto(kind,index);if(unit)setTimeout(()=>persistCurrentPhotoKind(manifestId,unit.unitId,kind),10);};

function ensurePersistenceScreens(){
  const main=document.querySelector('main');if(!main)return;
  if(!document.getElementById('history')){const section=document.createElement('section');section.id='history';section.className='screen';section.innerHTML=`<div class="head"><button class="back" id="historyBack">‹</button><div><h2>Manifest History</h2><p>Open earlier shipments, including completed website syncs and work saved for later.</p></div></div><div id="manifestHistoryList" class="mh-list"></div>`;main.appendChild(section);section.querySelector('#historyBack').onclick=()=>show('landing');}
  if(!document.getElementById('price-manager')){const section=document.createElement('section');section.id='price-manager';section.className='screen';section.innerHTML=`<div class="head"><button class="back" id="priceManagerBack">‹</button><div><h2>Website Price Manager</h2><p>Change Premier or retail pricing here, then explicitly sync the change to the matching WooCommerce SKU.</p></div></div><div class="card wpm-toolbar"><div><div class="eyebrow">WooCommerce pricing</div><strong id="wpmStatus">Loading prices…</strong><p>Updates are matched by exact model number / SKU. Nothing publishes from typing alone.</p></div><button class="btn primary" id="syncAllPrices">Sync All Prices</button></div><div id="websitePriceList" class="wpm-list"></div>`;main.appendChild(section);section.querySelector('#priceManagerBack').onclick=()=>show('home');}
}
function historyStatus(row){if(row.snapshot?.workflow?.syncedAt)return 'Published to Website';if(row.snapshot?.workflow?.completedAt)return 'Complete';if(row.snapshot?.saveReason==='finish-later')return 'Saved for later';return row.status||'In progress';}
function renderManifestHistory(){
  ensurePersistenceScreens();const list=document.getElementById('manifestHistoryList'),rows=loadManifestHistory();
  if(!rows.length){list.innerHTML='<div class="card mh-empty"><strong>No saved manifests yet</strong><p>Your current and completed shipments will appear here automatically.</p></div>';return;}
  list.innerHTML=rows.map(row=>`<article class="card mh-card" data-manifest-id="${escAttr(row.id)}"><div><div class="eyebrow">${escapeHtml(historyStatus(row))}</div><strong>${escapeHtml(row.shipmentName||'Shipment')}</strong><span>${row.units||0} appliances · ${row.models||0} models · ${money(row.totalMsrp||0)} MSRP</span><small>Last saved ${new Date(row.savedAt).toLocaleString()} · ${escapeHtml(row.progress?.label||'')}</small></div><div class="mh-actions"><button class="btn secondary mh-open" data-id="${escAttr(row.id)}">Open</button><button class="btn danger mh-delete" data-id="${escAttr(row.id)}" data-name="${escAttr(row.shipmentName||'Shipment')}">Delete</button></div></article>`).join('');
  list.querySelectorAll('.mh-open').forEach(btn=>btn.onclick=()=>resumeManifest(btn.dataset.id));
  list.querySelectorAll('.mh-delete').forEach(btn=>btn.onclick=()=>deleteManifest(btn.dataset.id,btn.dataset.name));
}
async function deleteManifest(id,name='Shipment'){
  const rows=loadManifestHistory(),row=rows.find(x=>x.id===id);if(!row)return;
  if(!confirm(`Delete "${name}" from Manifest History?\n\nThis removes the saved manifest and its locally stored photos from this browser. It does NOT delete products already published to WooCommerce.`))return;
  const deletingActive=Boolean(state?.units?.length&&state.manifestId===id);
  if(deletingActive){
    clearSessionPhotos();
    localStorage.removeItem(PREMIER_ACTIVE_KEY);
    state=null;selectedManifest=null;priceIndex=0;unitIndex=0;
    if(typeof manifestFile!=='undefined'&&manifestFile)manifestFile.value='';
    const fileName=document.getElementById('fileName');if(fileName)fileName.textContent='';
    if(typeof processManifest!=='undefined'&&processManifest)processManifest.style.display='none';
  }
  saveManifestHistory(rows.filter(x=>x.id!==id));
  await deletePhotosForManifest(id);
  refreshPersistenceControls();
  renderManifestHistory();
  if(deletingActive)show('landing');
  toast('Manifest deleted');
}
async function resumeManifest(id){
  const row=loadManifestHistory().find(x=>x.id===id);if(!row?.snapshot)return;
  if(state?.units?.length&&manifestIdentity(state)!==id)upsertManifestHistory('switch-manifest');
  clearSessionPhotos();state=cloneJson(row.snapshot);manifestIdentity(state);

  const versionChanged=
    typeof LOOKUP_VERSION!=='undefined' &&
    state.lookupVersion!==LOOKUP_VERSION;

  // A lookup implementation update should never erase successful research.
  // Only unresolved/failed models are made eligible for another attempt.
  if(versionChanged){
    state.enrichment=state.enrichment||{};
    for(const unit of state.units||[]){
      const model=unit.model;
      const existing=state.enrichment?.[model];
      if(existing&&['not_found','error'].includes(existing.status)){
        delete state.enrichment[model];
      }
    }
    state.lookupVersion=LOOKUP_VERSION;
    const unresolved=(state.units||[]).some(unit=>!state.enrichment?.[unit.model]);
    if(unresolved&&state.workflow){
      state.workflow.detailsReviewed=false;
    }
  }

  localStorage.setItem(PREMIER_ACTIVE_KEY,JSON.stringify(state));
  priceIndex=0;unitIndex=0;
  await restorePhotosForManifest(state.manifestId);
  ppBaseSave();
  show('home');
  toast(`Opened ${state.shipmentName}`);

  const missingResearch=groups().some(g=>!state.enrichment?.[g.model]);
  if(missingResearch)researchAllModels(false);
}
function saveFinishLater(){if(!state?.units?.length)return;upsertManifestHistory('finish-later');localStorage.setItem(PREMIER_ACTIVE_KEY,JSON.stringify(state));show('landing');toast('Saved. You can finish this shipment later.');}
function startNewManifest(){
  if(state?.units?.length)upsertManifestHistory('new-manifest');
  if(!confirm('Start a new manifest? Your current shipment will stay in Manifest History.'))return;
  clearSessionPhotos();localStorage.removeItem(PREMIER_ACTIVE_KEY);state=null;selectedManifest=null;manifestFile.value='';document.getElementById('fileName').textContent='';processManifest.style.display='none';priceIndex=0;unitIndex=0;refreshPersistenceControls();show('landing');toast('Ready for a new manifest');
}
function ensurePersistenceControls(){
  const top=document.querySelector('.top');if(!top)return;let controls=document.getElementById('persistenceControls');
  if(!controls){controls=document.createElement('div');controls.id='persistenceControls';controls.className='pp-top-actions';controls.innerHTML=`<button class="btn secondary compact" id="manifestHistoryButton">History</button><button class="btn secondary compact" id="saveFinishLaterButton">Save & Finish Later</button>`;top.appendChild(controls);controls.querySelector('#manifestHistoryButton').onclick=()=>show('history');controls.querySelector('#saveFinishLaterButton').onclick=saveFinishLater;}
  const newBtn=document.getElementById('newManifest');if(newBtn)newBtn.onclick=startNewManifest;
}
function ensurePriceTask(){
  const tasks=document.querySelector('#home .tasks');if(!tasks||document.getElementById('websitePriceTask'))return;const btn=document.createElement('button');btn.id='websitePriceTask';btn.className='task';btn.innerHTML='<div class="ico">🏷️</div><div><strong>Website Prices</strong><span>Change a price after inventory is live and sync it directly to WooCommerce.</span></div><div class="arrow">›</div>';btn.onclick=()=>show('price-manager');tasks.appendChild(btn);
}
function refreshPersistenceControls(){
  ensurePersistenceControls();ensurePriceTask();const saveBtn=document.getElementById('saveFinishLaterButton');if(saveBtn)saveBtn.style.display=state?.units?.length?'inline-flex':'none';
  const historyBtn=document.getElementById('manifestHistoryButton');if(historyBtn){const count=loadManifestHistory().length;historyBtn.textContent=count?`History (${count})`:'History';}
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
const ppBaseShow=show;
show=function(id){ensurePersistenceScreens();ppBaseShow(id);if(id==='history')renderManifestHistory();if(id==='price-manager')renderWebsitePriceManager();refreshPersistenceControls();};

const ppCss=document.createElement('style');ppCss.textContent=`
.pp-top-actions{display:flex;gap:7px;align-items:center}.mh-list,.wpm-list{display:grid;gap:10px}.mh-card{display:flex;align-items:center;justify-content:space-between;gap:16px}.mh-card strong,.wpm-product strong{display:block;font-size:16px;margin-top:3px}.mh-card span,.mh-card small,.wpm-product span,.wpm-product small{display:block;color:var(--muted);font-size:11px;margin-top:4px}.mh-actions{display:flex;gap:7px;align-items:center}.mh-open,.mh-delete{min-width:92px}.btn.danger{background:#fff;color:#a12b2b;border:1px solid #e7bcbc}.btn.danger:hover{background:#fff5f5}.mh-empty{text-align:center}.mh-empty p{color:var(--muted)}.wpm-toolbar{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:12px}.wpm-toolbar strong{display:block;font-size:18px;margin-top:3px}.wpm-toolbar p{margin:4px 0 0;color:var(--muted);font-size:11px}.wpm-row{display:grid;grid-template-columns:minmax(260px,1fr) minmax(150px,190px) minmax(150px,190px) auto;gap:12px;align-items:end}.wpm-row label>span{display:block;font-size:10px;font-weight:900;color:#53606d;margin-bottom:5px}.wpm-row .money input{height:46px;font-size:17px}.wpm-sync{min-width:145px}.wpm-product small{font-weight:800}.task#websitePriceTask{border-style:dashed}@media(max-width:900px){.wpm-row{grid-template-columns:1fr 1fr}.wpm-product{grid-column:1/-1}.wpm-sync{width:100%}}@media(max-width:760px){.pp-top-actions{flex-wrap:wrap;justify-content:flex-end}.mh-card,.wpm-toolbar{flex-direction:column;align-items:stretch}.mh-actions{display:grid;grid-template-columns:1fr 1fr}.wpm-row{grid-template-columns:1fr}.wpm-product{grid-column:auto}.mh-open,.mh-delete,.wpm-sync{width:100%}}`;
document.head.appendChild(ppCss);

ensurePersistenceScreens();refreshPersistenceControls();
if(state?.units?.length){manifestIdentity(state);upsertManifestHistory('loaded');restorePhotosForManifest(state.manifestId);}
