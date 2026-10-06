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
function historyEntryKind(rowOrSnapshot){
  const row=rowOrSnapshot||{},snapshot=row.snapshot||row;
  if(
    row.entryType==='item'||
    snapshot?.manualEntry===true||
    /^manual item$/i.test(String(row.sourceFilename||snapshot?.sourceFilename||'').trim())
  )return 'item';
  return 'manifest';
}
function historyEntryLabel(rowOrSnapshot){return historyEntryKind(rowOrSnapshot)==='item'?'Individual Item':'Shipment';}
function loadLocalManifestHistory(){
  let rows=[];
  try{const parsed=JSON.parse(localStorage.getItem(PREMIER_HISTORY_KEY)||'[]');rows=Array.isArray(parsed)?parsed:[];}catch{rows=[];}
  // A debounced history write is visible to readers immediately, without
  // paying for the storage write on every keystroke.
  if(historyPendingState){
    const pending=historyRowFor(historyPendingState);
    return [pending,...rows.filter(row=>row.id!==pending.id)];
  }
  return rows;
}
function loadManifestHistory(){
  const local=loadLocalManifestHistory();
  return window.premierRuntime?.pipe('history:load',local,{limit:PREMIER_HISTORY_LIMIT})||local;
}
function writeLocalHistoryRows(rows){
  try{localStorage.setItem(PREMIER_HISTORY_KEY,JSON.stringify(rows));return true;}
  catch(error){console.warn('Local history write failed',error);return false;}
}
function saveManifestHistory(rows){
  // Any explicit write supersedes a pending debounced row: the caller read
  // history (which already included that row) and decided what to keep.
  historyPendingState=null;clearTimeout(historyUpsertTimer);historyUpsertTimer=null;
  const prepared=window.premierRuntime?.pipe('history:save',Array.isArray(rows)?rows:[],{limit:PREMIER_HISTORY_LIMIT})||rows||[];
  const limited=prepared.slice(0,PREMIER_HISTORY_LIMIT);
  if(writeLocalHistoryRows(limited))return;
  // Storage is full. Rows the server already holds can live without their
  // local snapshot (View Record and Open fetch it back); keep the active
  // shipment's snapshot and any never-synced work intact.
  const activeId=state?.manifestId||'';
  const slim=row=>(row.id===activeId||!row._sharedSynced)?row:{...row,snapshot:null,_snapshotDropped:true};
  if(writeLocalHistoryRows(limited.map(slim)))return;
  if(writeLocalHistoryRows(limited.slice(0,10).map(slim)))return;
  console.warn('History could not be saved locally; shared storage still has it');
}
// Price typing calls save() on every keystroke, and each history write
// re-serialises every stored snapshot. Frequent save reasons are coalesced
// into one write; readers still see the pending row through
// loadLocalManifestHistory, and lifecycle saves write immediately.
// The pending entry is a reference to the shipment object, not a copy: later
// keystrokes mutate that same object, so the row built when typing pauses has
// the latest values, and it still describes the right shipment if `state`
// has since moved on to another one.
const PREMIER_HISTORY_DEBOUNCED_REASONS=new Set(['autosave','price-change','model-resolved']);
let historyPendingState=null,historyUpsertTimer=null;
function flushHistoryUpsert(){
  clearTimeout(historyUpsertTimer);historyUpsertTimer=null;
  const pending=historyPendingState;if(!pending)return;
  historyPendingState=null;
  const row=historyRowFor(pending);
  saveManifestHistory([row,...loadLocalManifestHistory().filter(item=>item.id!==row.id)]);
  // Frequent saves skip the History label refresh (see state:after-save).
  refreshPersistenceControls();
}
window.addEventListener('pagehide',flushHistoryUpsert);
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
// One History row for a shipment object. The manifest id is already assigned
// (upsertManifestHistory runs manifestIdentity first).
function historyRowFor(shipment){
  const snapshot=cloneJson(shipment);
  return {id:shipment.manifestId,entryType:shipment.manualEntry?'item':'manifest',shipmentName:shipment.shipmentName||shipment.sourceFilename||'Shipment',sourceFilename:shipment.sourceFilename||'',importedAt:shipment.importedAt||shipment.savedAt,savedAt:shipment.savedAt,status:(shipment.workflow?.completedAt||shipment.workflow?.syncedAt)?'Complete':shipment.status||'In progress',units:shipment.units.length,models:new Set(shipment.units.map(u=>u.model)).size,totalMsrp:shipment.units.reduce((sum,u)=>sum+(Number(u.msrp)||0),0),progress:manifestProgress(shipment),snapshot};
}
function upsertManifestHistory(reason='autosave',{touch=true,defer=false}={}){
  if(!state?.units?.length)return;
  if(touch||!state.savedAt)prepareManifestSave(reason);
  manifestIdentity(state);
  if(defer){
    // Another shipment's edits are still waiting: write them before this one
    // takes the pending slot, so they are never dropped.
    if(historyPendingState&&historyPendingState!==state)flushHistoryUpsert();
    historyPendingState=state;
    clearTimeout(historyUpsertTimer);
    historyUpsertTimer=setTimeout(flushHistoryUpsert,400);
    return;
  }
  historyPendingState=null;clearTimeout(historyUpsertTimer);historyUpsertTimer=null;
  const row=historyRowFor(state);
  saveManifestHistory([row,...loadLocalManifestHistory().filter(item=>item.id!==row.id)]);
}
window.premierRuntime?.on('state:before-save',({meta})=>{
  if(state?.units?.length)prepareManifestSave(meta?.reason||'autosave');
});
window.premierRuntime?.on('state:after-save',({meta})=>{
  const reason=meta?.reason||'autosave';
  const defer=Boolean(state?.units?.length)&&!meta?.immediate&&PREMIER_HISTORY_DEBOUNCED_REASONS.has(reason);
  if(state?.units?.length)upsertManifestHistory(reason,{touch:false,defer});
  // Refreshing the header reads and merges all of History just to count it.
  // A frequent save (a price keystroke) can't change that count, so it waits
  // for flushHistoryUpsert once typing pauses.
  if(!defer)refreshPersistenceControls();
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
  if(!document.getElementById('history')){const section=document.createElement('section');section.id='history';section.className='screen';section.innerHTML=`<div class="head"><button class="back" id="historyBack">‹</button><div><h2>History</h2><p>Your saved shipments and single items.</p></div></div><div id="manifestHistoryList" class="mh-list"></div>`;main.appendChild(section);section.querySelector('#historyBack').onclick=()=>show('landing');}
  if(!document.getElementById('history-record')){const section=document.createElement('section');section.id='history-record';section.className='screen';section.innerHTML=`<div class="head"><button class="back" id="historyRecordBack">‹</button><div><h2 id="historyRecordTitle">Completed Record</h2><p id="historyRecordSubtitle">Read-only documentation. Customer-facing changes belong in Website Inventory.</p></div></div><div id="historyRecordBody"></div>`;main.appendChild(section);section.querySelector('#historyRecordBack').onclick=()=>show('history');}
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
  const snapshot=row?.snapshot||{},workflow=snapshot.workflow||{},products=completedRecordProducts(snapshot),kind=historyEntryKind(row),isItem=kind==='item';
  const completedAt=workflow.completedAt||workflow.syncedAt||snapshot.completedAt||row.savedAt||'';
  const completionLabel=workflow.completionMode==='manual-close'?'Closed manually · Website not synced by completion':workflow.syncedAt?'Website synced':'Completed';
  // An item closed before it was published has nothing on the website to
  // edit. It cannot be reopened (completed records are immutable), so offer
  // to add it again with the same details instead.
  const canStartAgain=isItem&&Boolean(workflow.closedWithoutSync||workflow.completionMode==='manual-close')&&!workflow.syncedAt&&Boolean(snapshot.units?.length);
  const lockedNote=canStartAgain
    ?'This item was closed before it was finished, so it was never put on the website. Tap Start Again to add it again with the same details.'
    :'This snapshot cannot be resumed, researched again, repriced, or reopened. Edit the live listing from Website Inventory instead.';
  const recordTitle=document.getElementById('historyRecordTitle'),recordSubtitle=document.getElementById('historyRecordSubtitle');
  if(recordTitle)recordTitle.textContent=isItem?'Completed Item':'Completed Shipment';
  if(recordSubtitle)recordSubtitle.textContent=isItem?'A saved record of this item. Change what customers see in Website Inventory.':'A saved record of this shipment. Change what customers see in Website Inventory.';
  const body=document.getElementById('historyRecordBody');if(!body)return;
  body.innerHTML=`
    <div class="card mh-record-status"><span class="mh-record-check" aria-label="Completed">✓</span><strong>${escapeHtml(completionLabel)}</strong><span class="mh-type-pill ${isItem?'item':'manifest'}">${isItem?'Individual Item':'Shipment'}</span></div>
    <div class="card mh-record-summary">
      <div><div class="eyebrow">Complete · read only</div><strong>${escapeHtml(row.shipmentName||snapshot.shipmentName||(isItem?'Individual Item':'Shipment'))}</strong><span>${snapshot.units?.length||row.units||0} appliance${(snapshot.units?.length||row.units||0)===1?'':'s'} · ${products.length||row.models||0} model${(products.length||row.models||0)===1?'':'s'} · ${money(row.totalMsrp||snapshot.units?.reduce((sum,u)=>sum+(Number(u.msrp)||0),0)||0)} MSRP</span><small>${completedAt?`Completed ${new Date(completedAt).toLocaleString()}`:isItem?'Completed item':'Completed manifest'}</small></div>
      <div class="mh-record-actions">${canStartAgain?'<button class="btn primary" id="historyRecordStartAgain">Start Again</button>':''}<button class="btn ${canStartAgain?'secondary':'primary'}" id="historyRecordWebsite">Website Inventory</button><button class="btn secondary" id="historyRecordHistory">Back to History</button></div>
    </div>
    <div class="mh-record-list">${products.map(product=>`<article class="card mh-record-product"><div><div class="eyebrow">${escapeHtml(product.brand||'Appliance')}</div><strong>${escapeHtml(product.title)}</strong><span>Model # ${escapeHtml(product.model)} · ${product.qty} unit${product.qty===1?'':'s'}</span></div><div class="mh-record-prices"><span>Retail / MSRP <b>${money(product.retail)}</b></span><span>Premier price <b>${money(product.premier)}</b></span></div></article>`).join('')}</div>
    <div class="card mh-record-note"><strong>${isItem?'Item':'Shipment'} record locked</strong><p>${escapeHtml(lockedNote)}</p></div>`;
  body.querySelector('#historyRecordWebsite').onclick=()=>openInventoryBrowser('all');
  body.querySelector('#historyRecordHistory').onclick=()=>show('history');
  const startAgain=body.querySelector('#historyRecordStartAgain');
  if(startAgain&&typeof openIndividualItem==='function'){
    const unit=snapshot.units[0]||{};
    startAgain.onclick=()=>openIndividualItem({
      model:unit.model,brand:unit.brand,item:unit.item,description:unit.description,
      qty:snapshot.units.length,msrp:unit.msrp,premier:unit.premier,cost:unit.cost
    });
  }
  window.premierRuntime?.emit('render:history-record:after',{row,body,products});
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
    list.innerHTML='<div class="card mh-empty"><strong>No saved history yet</strong><p>Shipments and single items you add will show up here.</p></div>';
    window.premierRuntime?.emit('render:history:after',{rows,refresh});
    return;
  }
  const renderRow=row=>{
    const complete=manifestRowComplete(row),kind=historyEntryKind(row),isItem=kind==='item',fallback=isItem?'Individual Item':'Shipment';
    return `<article class="card mh-card ${complete?'mh-complete':''}" data-manifest-id="${escAttr(row.id)}" data-entry-kind="${kind}"><div class="mh-card-main">${complete?'<span class="mh-complete-check" aria-label="Completed">✓</span>':''}<div><div class="mh-card-kicker"><span class="mh-type-pill ${kind}">${isItem?'Individual Item':'Shipment'}</span><span class="eyebrow">${escapeHtml(historyStatus(row))}</span></div><strong>${escapeHtml(row.shipmentName||fallback)}</strong><span>${row.units||0} appliance${Number(row.units||0)===1?'':'s'} · ${row.models||0} model${Number(row.models||0)===1?'':'s'} · ${money(row.totalMsrp||0)} MSRP</span><small>${complete?'Completed':'Last saved'} ${new Date((row.snapshot?.workflow?.completedAt||row.snapshot?.workflow?.syncedAt||row.savedAt)).toLocaleString()} · ${escapeHtml(row.progress?.label||'')}</small></div></div><div class="mh-actions">${complete?'<button class="btn secondary mh-site">Website Inventory</button>':''}<button class="btn secondary mh-open" data-id="${escAttr(row.id)}" data-complete="${complete?'1':'0'}">${complete?'View Record':'Open'}</button><button class="btn danger mh-delete" data-id="${escAttr(row.id)}" data-name="${escAttr(row.shipmentName||fallback)}">Delete</button></div></article>`;
  };
  const groups=[
    {kind:'manifest',title:'Shipments',description:'Shipments added from a supplier file.',rows:rows.filter(row=>historyEntryKind(row)==='manifest')},
    {kind:'item',title:'Individual Items',description:'Appliances added one at a time without a manifest.',rows:rows.filter(row=>historyEntryKind(row)==='item')}
  ].filter(group=>group.rows.length);
  list.innerHTML=groups.map(group=>`<section class="mh-group" data-kind="${group.kind}"><div class="mh-group-head"><div><div class="eyebrow">${escapeHtml(group.title)}</div><p>${escapeHtml(group.description)}</p></div><span>${group.rows.length}</span></div><div class="mh-group-list">${group.rows.map(renderRow).join('')}</div></section>`).join('');
  list.querySelectorAll('.mh-site').forEach(btn=>btn.onclick=()=>openInventoryBrowser('all'));
  list.querySelectorAll('.mh-open').forEach(btn=>btn.onclick=()=>btn.dataset.complete==='1'?viewCompletedManifestRecord(btn.dataset.id):resumeManifest(btn.dataset.id));
  list.querySelectorAll('.mh-delete').forEach(btn=>btn.onclick=()=>deleteManifest(btn.dataset.id,btn.dataset.name));
  window.premierRuntime?.emit('render:history:after',{rows,refresh});
}
async function deleteManifest(id,name='Shipment'){
  const rows=loadManifestHistory(),row=rows.find(x=>x.id===id);if(!row)return;
  const context={
    id,name,row,
    confirmMessage:`Delete "${name}" from History?\n\nThis removes the saved ${historyEntryKind(row)==='item'?'item':'shipment'} and its photos from this browser. Nothing is removed from the website.`,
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
  toast(context.warning||`${historyEntryKind(row)==='item'?'Item':'Shipment'} deleted`);
}
async function resumeManifest(id){
  const existing=loadManifestHistory().find(item=>item.id===id);
  if(manifestRowComplete(existing))return viewCompletedManifestRecord(id);
  const context={id,handled:false,value:undefined};
  await window.premierRuntime?.emitAsync('history:resume:before',context);
  if(context.handled)return context.value;
  const row=context.row?.snapshot?context.row:loadManifestHistory().find(x=>x.id===id);
  if(!row?.snapshot){
    toast(`Couldn't open this ${historyEntryKind(existing||{})==='item'?'item':'shipment'}. Check the internet connection and try again.`);
    return;
  }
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

  // A full browser storage must not stop the resume: the shipment is in
  // memory now and its shared copy is already on the server.
  try{localStorage.setItem(PREMIER_ACTIVE_KEY,JSON.stringify(state));}
  catch(error){console.warn('Could not cache the reopened shipment locally',error);}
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
  if(!confirm('Start a new shipment? Your current work stays in History.'))return;
  if(state?.units?.length){
    save({reason:'new-manifest',immediate:true});
    try{await window.premierRuntime?.emitAsync('shipment:flush',{reason:'new-manifest',manifestId:state.manifestId});}
    catch(error){console.warn('Could not finish shared save before starting a new manifest',error);}
  }
  clearSessionPhotos();localStorage.removeItem(PREMIER_ACTIVE_KEY);state=null;selectedManifest=null;manifestFile.value='';document.getElementById('fileName').textContent='';processManifest.style.display='none';priceIndex=0;unitIndex=0;refreshPersistenceControls();show('landing');toast('Ready for a new shipment');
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
window.premierRuntime?.aliasRoute('price-manager','inventory-browser');
window.premierRuntime?.on('route:after',({to})=>{
  ensurePersistenceScreens();
  if(to==='history')renderManifestHistory();
  refreshPersistenceControls();
});

const ppCss=document.createElement('style');ppCss.textContent=`
.pp-top-actions{display:flex;gap:7px;align-items:center}.mh-list,.wpm-list{display:grid;gap:14px}.mh-group{display:grid;gap:8px}.mh-group-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:0 3px}.mh-group-head p{margin:3px 0 0;color:var(--muted);font-size:12px}.mh-group-head>span{min-width:28px;height:28px;border-radius:999px;background:#edf3f8;color:var(--navy);display:grid;place-items:center;font-size:12px;font-weight:900}.mh-group-list{display:grid;gap:10px}.mh-card{display:flex;align-items:center;justify-content:space-between;gap:16px}.mh-card-main{display:flex;align-items:center;gap:12px;min-width:0}.mh-card-main>div{min-width:0}.mh-card-kicker{display:flex;align-items:center;gap:7px;flex-wrap:wrap}.mh-card-kicker .eyebrow{font-size:12px}.mh-type-pill{display:inline-flex!important;align-items:center;width:max-content!important;margin:0!important;padding:4px 7px;border-radius:999px;background:#edf3f8;color:var(--navy)!important;font-size:12px!important;font-weight:900;line-height:1}.mh-type-pill.item{background:#f4edf8;color:#6b3f7c!important}.mh-type-pill.manifest{background:#edf3f8;color:var(--navy)!important}.mh-card strong,.wpm-product strong{display:block;font-size:16px;margin-top:3px}.mh-card span,.mh-card small,.wpm-product span,.wpm-product small{display:block;color:var(--muted);font-size:13px;margin-top:4px}.mh-actions{display:flex;gap:7px;align-items:center;flex-wrap:wrap}.mh-complete{border-color:#c9dfd1;background:linear-gradient(145deg,#fff,#f7fcf8)}.mh-complete-check,.mh-record-check{flex:0 0 auto;width:30px;height:30px;border-radius:999px;display:grid!important;place-items:center;background:var(--good);color:#fff!important;font-size:17px!important;font-weight:950;line-height:1;margin:0!important;box-shadow:0 5px 14px rgba(43,117,87,.16)}.mh-open,.mh-delete{min-width:92px}.mh-record-status{margin-bottom:8px;padding:10px 13px;border-color:#c9dfd1;background:#f7fcf8;display:flex;align-items:center;gap:9px}.mh-record-status strong{font-size:13px;color:var(--good)}.mh-record-summary{display:flex;align-items:center;justify-content:space-between;gap:18px;margin-bottom:12px}.mh-record-summary strong{display:block;font-size:20px;margin-top:3px}.mh-record-summary span,.mh-record-summary small{display:block;color:var(--muted);font-size:13px;margin-top:4px}.mh-record-actions{display:flex;gap:8px;flex-wrap:wrap}.mh-record-list{display:grid;gap:9px}.mh-record-product{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:18px;align-items:center}.mh-record-product strong{display:block;font-size:15px;margin-top:3px}.mh-record-product span{display:block;color:var(--muted);font-size:12px;margin-top:3px}.mh-record-prices{display:grid;grid-template-columns:repeat(2,minmax(120px,1fr));gap:8px}.mh-record-prices span{padding:9px 11px;border-radius:10px;background:#f5f7f9;font-size:12px;text-transform:uppercase;letter-spacing:.04em;font-weight:850;color:#667085}.mh-record-prices b{display:block;margin-top:3px;font-size:14px;color:var(--ink);text-transform:none;letter-spacing:0}.mh-record-note{margin-top:12px;border-color:#c9dfd1;background:#f7fcf8}.mh-record-note strong{display:block;font-size:14px}.mh-record-note p{margin:4px 0 0;color:var(--muted);font-size:13px}.btn.danger{background:#fff;color:#a12b2b;border:1px solid #e7bcbc}.btn.danger:hover{background:#fff5f5}.mh-empty{text-align:center}.mh-empty p{color:var(--muted)}.wpm-toolbar{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:12px}.wpm-toolbar strong{display:block;font-size:18px;margin-top:3px}.wpm-toolbar p{margin:4px 0 0;color:var(--muted);font-size:13px}.wpm-row{display:grid;grid-template-columns:minmax(260px,1fr) minmax(150px,190px) minmax(150px,190px) auto;gap:12px;align-items:end}.wpm-row label>span{display:block;font-size:12px;font-weight:900;color:#53606d;margin-bottom:5px}.wpm-row .money input{height:46px;font-size:17px}.wpm-sync{min-width:145px}.wpm-product small{font-weight:800}.task#websitePriceTask{border-style:dashed}@media(max-width:900px){.wpm-row{grid-template-columns:1fr 1fr}.wpm-product{grid-column:1/-1}.wpm-sync{width:100%}}@media(max-width:760px){.pp-top-actions{flex-wrap:wrap;justify-content:flex-end}.mh-card,.wpm-toolbar,.mh-record-summary{flex-direction:column;align-items:stretch}.mh-card-main{align-items:flex-start}.mh-record-product{grid-template-columns:1fr}.mh-record-prices{grid-template-columns:1fr 1fr}.mh-actions{display:grid;grid-template-columns:1fr 1fr}.wpm-row{grid-template-columns:1fr}.wpm-product{grid-column:auto}.mh-open,.mh-delete,.wpm-sync{width:100%}}`;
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
