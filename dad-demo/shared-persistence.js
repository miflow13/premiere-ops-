const PREMIER_SHARED_PERSISTENCE_VERSION=3;
// Shared rows carry no snapshot locally, so History can show far more of
// them than the local snapshot cache keeps (PREMIER_HISTORY_LIMIT).
const PREMIER_SHARED_HISTORY_DISPLAY_LIMIT=200;


let sharedPersistenceConfigured=false;
window.PREMIER_SHARED_STORAGE_CONFIGURED=false;
let sharedRemoteRows=[];
let sharedDeletedIds=new Set();
let sharedSaveTimer=null;
let sharedSaving=false;
let sharedSaveQueued=false;
// A local save advances savedAt while sharedRevision remains the last server
// revision. Preserve that distinction across reloads so offline work is sent
// instead of being mistaken for a clean cache.
let sharedDirty=Boolean(
  state?.units?.length&&
  (!state.sharedRevision||String(state.savedAt||'')!==String(state.sharedRevision||''))
);

function sharedDateValue(value){
  const t=Date.parse(value||'');
  return Number.isFinite(t)?t:0;
}

function sharedMergedHistory(localRows=loadLocalManifestHistory()){
  const local=(Array.isArray(localRows)?localRows:[])
    .filter(row=>!sharedDeletedIds.has(row.id));

  if(!sharedPersistenceConfigured){
    return local
      .sort((a,b)=>sharedDateValue(b.savedAt)-sharedDateValue(a.savedAt))
      .slice(0,PREMIER_HISTORY_LIMIT);
  }

  const localById=new Map(local.map(row=>[row.id,row]));
  const remoteIds=new Set(sharedRemoteRows.map(row=>row.id));
  const merged=[];

  for(const remote of sharedRemoteRows){
    const localRow=localById.get(remote.id);
    merged.push({
      ...localRow,
      ...remote,
      snapshot:localRow?.snapshot||null,
      shared:true,
      _remoteNewer:!localRow||sharedDateValue(remote.savedAt)>sharedDateValue(localRow.savedAt)+500,
    });
  }

  // Preserve genuinely local-only work if it has never successfully reached
  // the server. Once a row has been synced, absence from the remote list means
  // the server is authoritative and the stale local copy must not reappear.
  for(const row of local){
    if(remoteIds.has(row.id)||sharedDeletedIds.has(row.id))continue;
    if(row._sharedSynced)continue;
    merged.push({...row,_localPending:true});
  }

  return merged
    .sort((a,b)=>sharedDateValue(b.savedAt)-sharedDateValue(a.savedAt))
    .slice(0,PREMIER_SHARED_HISTORY_DISPLAY_LIMIT);
}


window.premierRuntime?.on('history:load',rows=>sharedMergedHistory(rows));

function sharedSetUi(){
  const meta=document.getElementById('homeMeta');
  if(meta&&state?.units?.length){
    meta.textContent=sharedPersistenceConfigured
      ?`${state.units.length} appliances · ${groups().length} models · shared across signed-in devices`
      :`${state.units.length} appliances · ${groups().length} models · local backup only`;
  }

  const historyBtn=document.getElementById('manifestHistoryButton');
  if(historyBtn){
    const count=loadManifestHistory().length;
    historyBtn.textContent=count?`History (${count})`:'History';
    historyBtn.title=sharedPersistenceConfigured
      ?'Shared intake history'
      :'Intake history on this browser';
  }
}

function sharedEnrichmentQuality(entry){
  const status=entry?.status||'';
  if(status==='found')return 5;
  if(status==='review')return 4;
  if(status==='not_found')return 2;
  if(status==='error')return 1;
  if(status==='searching')return 0;
  return -1;
}
function sharedHasResolvedData(entry){
  if(!entry||typeof entry!=='object')return false;
  return Boolean(
    String(entry.title||'').trim() ||
    String(entry.description||entry.about_product||'').trim() ||
    String(entry.source_url||'').trim() ||
    Object.keys(entry.specs||{}).length ||
    (entry.features||[]).length ||
    (entry.images||[]).length
  );
}
function sharedNormalizeSnapshot(snapshot){
  const next=cloneJson(snapshot||{});
  next.enrichment=next.enrichment||{};
  next.websiteDrafts=next.websiteDrafts||{};
  next.workflow=next.workflow||{};
  const locked=Boolean(next.workflow.detailsReviewed||next.workflow.syncedAt||next.workflow.completedAt);
  if(locked){
    Object.entries(next.enrichment).forEach(([model,entry])=>{
      if(entry?.status==='searching'){
        next.enrichment[model]={
          ...entry,
          status:sharedHasResolvedData(entry)?'found':'review',
          researchRecovered:true,
          researchCompletedAt:entry.researchCompletedAt||next.savedAt||new Date().toISOString()
        };
      }
    });
  }
  if(typeof LOOKUP_VERSION!=='undefined')next.lookupVersion=LOOKUP_VERSION;
  return next;
}
function sharedComparableSnapshot(snapshot){
  const next=sharedNormalizeSnapshot(snapshot||{});
  delete next.sharedRevision;
  delete next.sharedEverSynced;
  delete next.savedAt;
  const workflow=next.workflow||{};
  for(const key of ['syncedAt','completedAt','completionMode','syncResults']){
    if(workflow[key]===null||workflow[key]===undefined||workflow[key]==='')delete workflow[key];
  }
  if(!workflow.closedWithoutSync)delete workflow.closedWithoutSync;
  for(const key of ['marketPrices','titleOverrides','websiteDrafts']){
    if(next[key]&&Object.keys(next[key]).length===0)delete next[key];
  }
  for(const unit of next.units||[]){
    if(unit?.photos&&Object.keys(unit.photos).length===0)delete unit.photos;
  }
  return next;
}
function sharedStableJson(value){
  if(Array.isArray(value))return `[${value.map(sharedStableJson).join(',')}]`;
  if(value&&typeof value==='object'){
    return `{${Object.keys(value).sort().map(key=>`${JSON.stringify(key)}:${sharedStableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
// Which local edits a merge will NOT carry: a merge keeps the server's value
// wherever both sides have one, so a price or flag changed on a stale device
// is dropped. Listing them lets the UI say so instead of claiming "combined".
function sharedDroppedLocalChanges(localSnapshot,remoteSnapshot){
  const local=localSnapshot||{},remote=remoteSnapshot||{},dropped=[];
  const remoteById=new Map((remote.units||[]).map(u=>[u.unitId||`${u.model}|${u.serial||''}`,u]));
  const seenModels=new Set();
  for(const lu of local.units||[]){
    const ru=remoteById.get(lu.unitId||`${lu.model}|${lu.serial||''}`);
    if(!ru||seenModels.has(lu.model))continue;
    for(const field of ['premier','retail']){
      const lv=lu[field],rv=ru[field];
      const localSet=lv!==null&&lv!==undefined&&lv!=='';
      const remoteSet=rv!==null&&rv!==undefined&&rv!=='';
      if(localSet&&remoteSet&&Number(lv)!==Number(rv)){
        dropped.push(`${lu.model} ${field==='premier'?'Premier price':'retail price'} ${lv} (website copy kept ${rv})`);
        seenModels.add(lu.model);
      }
    }
  }
  const lw=local.workflow||{},rw=remote.workflow||{};
  for(const [key,label] of [['detailsReviewed','product details review'],['reviewed','shipment review'],['photosSkipped','photo skip']]){
    if(rw[key]&&lw[key]===false)dropped.push(`${label} could not be un-done because the other device had finished it`);
  }
  return dropped;
}
function sharedReportDroppedChanges(dropped){
  if(!dropped.length)return false;
  const first=dropped[0],more=dropped.length>1?` · +${dropped.length-1} more`:'';
  toast(`Newer changes from the other device kept · not applied: ${first}${more}`);
  console.warn('Shared merge dropped local changes',dropped);
  window.premierRuntime?.emit('shared:changes-dropped',{dropped});
  return true;
}
window.sharedDroppedLocalChanges=sharedDroppedLocalChanges;
function sharedMergeSnapshots(localSnapshot,remoteSnapshot,remoteSavedAt=''){
  const local=sharedNormalizeSnapshot(localSnapshot||{});
  const remote=sharedNormalizeSnapshot(remoteSnapshot||{});
  const merged=cloneJson(remote);

  merged.enrichment={...(remote.enrichment||{})};
  const models=new Set([...Object.keys(remote.enrichment||{}),...Object.keys(local.enrichment||{})]);
  for(const model of models){
    const l=local.enrichment?.[model],r=remote.enrichment?.[model];
    if(!r&&l){merged.enrichment[model]=cloneJson(l);continue;}
    if(!l)continue;
    const lq=sharedEnrichmentQuality(l),rq=sharedEnrichmentQuality(r);
    const lt=sharedDateValue(l.researchCompletedAt||l.checkedAt||'');
    const rt=sharedDateValue(r?.researchCompletedAt||r?.checkedAt||'');
    if(lq>rq || (lq===rq&&lt>rt))merged.enrichment[model]=cloneJson(l);
  }

  merged.workflow={...(remote.workflow||{})};
  const lw=local.workflow||{},rw=remote.workflow||{};
  for(const key of ['detailsReviewed','reviewed','photosSkipped']){
    merged.workflow[key]=Boolean(rw[key]||lw[key]);
  }
  merged.workflow.syncedAt=rw.syncedAt||lw.syncedAt||null;
  merged.workflow.completedAt=rw.completedAt||lw.completedAt||merged.workflow.syncedAt||null;
  merged.workflow.completionMode=rw.completionMode||lw.completionMode||(merged.workflow.syncedAt?'woocommerce-sync':merged.workflow.completedAt?'manual-close':null);
  merged.workflow.closedWithoutSync=Boolean(rw.closedWithoutSync||lw.closedWithoutSync);
  merged.workflow.syncResults=rw.syncResults||lw.syncResults||null;

  const remoteUnits=Array.isArray(remote.units)?remote.units:[];
  const localUnits=Array.isArray(local.units)?local.units:[];
  const localById=new Map(localUnits.map(u=>[u.unitId||`${u.model}|${u.serial||''}`,u]));
  merged.units=remoteUnits.map(unit=>{
    const key=unit.unitId||`${unit.model}|${unit.serial||''}`;
    const lu=localById.get(key);
    if(!lu)return unit;
    const out={...unit,photos:{...(unit.photos||{})}};
    if((out.premier===null||out.premier===undefined||out.premier==='')&&lu.premier!==null&&lu.premier!==undefined&&lu.premier!=='')out.premier=lu.premier;
    if((out.retail===null||out.retail===undefined||out.retail==='')&&lu.retail!==null&&lu.retail!==undefined&&lu.retail!=='')out.retail=lu.retail;
    for(const kind of ['front','tag','damage','gallery'])if(lu.photos?.[kind])out.photos[kind]=true;
    return out;
  });

  merged.titleOverrides={...(local.titleOverrides||{}),...(remote.titleOverrides||{})};
  merged.marketPrices={...(local.marketPrices||{}),...(remote.marketPrices||{})};
  merged.websiteDrafts={...(local.websiteDrafts||{}),...(remote.websiteDrafts||{})};
  merged.sharedRevision=remoteSavedAt||remote.sharedRevision||'';
  merged.sharedEverSynced=true;
  merged.savedAt=remoteSavedAt||remote.savedAt||local.savedAt||'';
  if(merged.workflow.completedAt||merged.workflow.syncedAt)merged.status='Complete';
  return sharedNormalizeSnapshot(merged);
}

async function sharedApplyRemoteSnapshot(remote,{notify=true,preservePhotos=false}={}){
  if(!remote?.snapshot)return false;

  if(!preservePhotos){try{clearSessionPhotos();}catch{}}
  state=sharedNormalizeSnapshot(remote.snapshot);
  state.sharedRevision=remote.savedAt||state.sharedRevision||'';
  state.sharedEverSynced=true;
  state.savedAt=remote.savedAt||state.savedAt||'';
  manifestIdentity(state);

  try{localStorage.setItem(PREMIER_ACTIVE_KEY,JSON.stringify(state));}catch{}

  const localRows=loadLocalManifestHistory().filter(row=>row.id!==state.manifestId);
  saveManifestHistory([
    {
      ...remote,
      snapshot:cloneJson(state),
      _sharedSynced:true,
      _sharedSavedAt:remote.savedAt||'',
      _remoteNewer:false,
    },
    ...localRows,
  ]);

  priceIndex=0;
  unitIndex=0;
  if(!preservePhotos){try{await restorePhotosForManifest(state.manifestId);}catch{}}
  sharedDirty=false;

  if((state?.workflow?.completedAt||state?.workflow?.syncedAt)&&typeof archiveCompletedActiveShipment==='function'){
    const name=state.shipmentName||'Shipment';
    archiveCompletedActiveShipment({navigate:true,message:notify?`${name} was completed on another device · moved to History`:''});
    return true;
  }

  if(currentScreen==='home')updateStats();
  else if(currentScreen==='history')renderManifestHistory({refresh:false});
  else if(currentScreen==='catalog')renderCatalog();
  else if(currentScreen==='review')renderReview();
  else if(currentScreen==='prices')renderPrice();
  else if(currentScreen==='photos')renderUnit();

  if(notify)toast('Updated from another device');
  return true;
}

function sharedWriteLocalRows(rows){
  saveManifestHistory(
    rows
      .filter(row=>!sharedDeletedIds.has(row.id))
      .slice(0,PREMIER_HISTORY_LIMIT)
  );
}

function sharedMarkLocalSynced(id,savedAt=''){
  const rows=loadLocalManifestHistory();
  let changed=false;
  const next=rows.map(row=>{
    if(row.id!==id)return row;
    changed=true;
    return {
      ...row,
      _sharedSynced:true,
      _sharedSavedAt:savedAt||row._sharedSavedAt||'',
    };
  });
  if(changed)sharedWriteLocalRows(next);
}

function sharedDropLocalId(id){
  const rows=loadLocalManifestHistory().filter(row=>row.id!==id);
  sharedWriteLocalRows(rows);
}

function sharedFreshIdentity(){
  const token=(globalThis.crypto&&crypto.randomUUID)
    ?crypto.randomUUID()
    :`${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `manifest-${token}`;
}

function sharedRekeyUnsyncedActive(oldId,reason='sync identity reset'){
  if(!state?.units?.length||state.manifestId!==oldId)return false;
  if(state.sharedEverSynced||state.sharedRevision)return false;

  clearTimeout(sharedSaveTimer);
  sharedSaveTimer=null;

  const newId=sharedFreshIdentity();
  sharedDeletedIds.delete(newId);

  // Remove the temporary local-history row under the rejected identity.
  const local=loadLocalManifestHistory().filter(row=>row.id!==oldId);
  saveManifestHistory(local);

  state.manifestId=newId;
  delete state.sharedRevision;
  delete state.sharedEverSynced;
  state.createdAt=state.createdAt||new Date().toISOString();
  state.savedAt=new Date().toISOString();

  try{
    localStorage.setItem(PREMIER_ACTIVE_KEY,JSON.stringify(state));
    upsertManifestHistory(reason);
  }catch{}

  sharedSetUi();
  sharedScheduleSave(120);
  console.warn('Re-keyed unsynced shipment after rejected sync identity',oldId,newId);
  return true;
}

function sharedClearActiveDeleted(id,notify=true){
  sharedDeletedIds.add(id);
  sharedDropLocalId(id);

  if(state?.units?.length&&state.manifestId===id){
    try{clearSessionPhotos();}catch{}
    localStorage.removeItem(PREMIER_ACTIVE_KEY);
    state=null;selectedManifest=null;priceIndex=0;unitIndex=0;
    try{
      if(typeof manifestFile!=='undefined'&&manifestFile)manifestFile.value='';
      const fileName=document.getElementById('fileName');
      if(fileName)fileName.textContent='';
      if(typeof processManifest!=='undefined'&&processManifest)processManifest.style.display='none';
    }catch{}
    if(notify)toast('This shipment was deleted on another device.');
    try{show('landing');}catch{}
  }
}

async function sharedAdoptRemoteActiveIfNewer(){
  if(!sharedPersistenceConfigured||!state?.units?.length||!state.manifestId)return false;
  if(sharedDirty){sharedScheduleSave(80);return false;}
  const remoteRow=sharedRemoteRows.find(row=>row.id===state.manifestId);
  if(!remoteRow)return false;

  const remoteRevision=String(remoteRow.savedAt||'');
  const localRevision=String(state.sharedRevision||'');

  // Once a device has a server revision, revision identity is authoritative.
  // If the server moved on, adopt it instead of comparing wall-clock times.
  if(localRevision){
    if(!remoteRevision||remoteRevision===localRevision)return false;
  }else{
    const remoteTime=sharedDateValue(remoteRevision);
    const localTime=sharedDateValue(state.savedAt);
    if(!remoteTime||remoteTime<=localTime+500)return false;
  }

  try{
    const id=state.manifestId;
    const remote=await sharedFetchShipment(id);
    // Dad may have opened another shipment while this fetch was in flight.
    if(!remote?.snapshot||state?.manifestId!==id)return false;
    return await sharedApplyRemoteSnapshot(remote,{notify:true});
  }catch(error){
    if(error?.deleted){
      sharedClearActiveDeleted(state?.manifestId||'',true);
      return false;
    }
    console.warn('Could not refresh active shipment from shared storage',error);
    return false;
  }
}

async function sharedRefreshHistory(render=true){
  try{
    const response=await fetch('/api/shipments',{cache:'no-store'});
    const result=await response.json();
    if(!response.ok)throw new Error(result.error||`Shared storage error ${response.status}`);

    sharedPersistenceConfigured=Boolean(result.configured);
    window.PREMIER_SHARED_STORAGE_CONFIGURED=sharedPersistenceConfigured;
    sharedRemoteRows=Array.isArray(result.shipments)?result.shipments:[];
    sharedDeletedIds=new Set(
      Array.isArray(result.deleted_ids)?result.deleted_ids:[]
    );

    // Remove locally cached rows the server says are deleted.
    if(sharedDeletedIds.size){
      const local=loadLocalManifestHistory();
      sharedWriteLocalRows(local.filter(row=>!sharedDeletedIds.has(row.id)));
      if(state?.manifestId&&sharedDeletedIds.has(state.manifestId)){
        const activeId=state.manifestId;
        if(state.sharedEverSynced||state.sharedRevision){
          sharedClearActiveDeleted(activeId,true);
        }else{
          sharedRekeyUnsyncedActive(activeId,'fresh-manifest-rekey');
        }
      }
    }

    // Any ID present remotely has successfully been shared at least once.
    for(const remote of sharedRemoteRows){
      sharedMarkLocalSynced(remote.id,remote.savedAt||'');
    }

    await sharedAdoptRemoteActiveIfNewer();
    sharedSetUi();
    if(render&&currentScreen==='history')renderManifestHistory({refresh:false});
    return result;
  }catch(error){
    sharedPersistenceConfigured=false;
    window.PREMIER_SHARED_STORAGE_CONFIGURED=false;
    sharedSetUi();
    console.warn('Shared shipment history unavailable',error);
    return null;
  }
}


function sharedScheduleSave(delay=800){
  if(!state?.units?.length)return;
  clearTimeout(sharedSaveTimer);
  sharedSaveTimer=setTimeout(()=>sharedFlushShipment(),delay);
}

async function sharedPostSnapshot(snapshot,baseRevision=snapshot?.sharedRevision||''){
  const response=await fetch('/api/shipments',{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({snapshot,base_revision:baseRevision}),
    cache:'no-store'
  });
  const result=await response.json();
  return {response,result};
}

function sharedCompletionShouldArchive(snapshot){
  if(!(snapshot?.workflow?.completedAt||snapshot?.workflow?.syncedAt))return false;
  return ['completed','manual-complete'].includes(String(snapshot.saveReason||''));
}

async function sharedRetryConflictSnapshot(localSnapshot,remoteShipment,maxAttempts=3){
  let merged=sharedMergeSnapshots(localSnapshot,remoteShipment.snapshot,remoteShipment.savedAt||'');
  let last=null;
  for(let attempt=0;attempt<maxAttempts;attempt++){
    last=await sharedPostSnapshot(merged,merged.sharedRevision||remoteShipment.savedAt||'');
    if(last.response.status!==409||!last.result.shipment?.snapshot){
      return {...last,snapshot:merged};
    }
    remoteShipment=last.result.shipment;
    merged=sharedMergeSnapshots(merged,remoteShipment.snapshot,remoteShipment.savedAt||'');
  }
  return {...last,snapshot:merged};
}

// A save reply can arrive after Dad has moved on to another shipment or
// item. Only the shipment that is still active may be replaced by the server
// copy; any other one just gets its History row refreshed.
function sharedStoreRemoteHistoryRow(remote){
  if(!remote?.snapshot)return;
  const snapshot=sharedNormalizeSnapshot(remote.snapshot);
  snapshot.sharedRevision=remote.savedAt||snapshot.sharedRevision||'';
  snapshot.sharedEverSynced=true;
  snapshot.savedAt=remote.savedAt||snapshot.savedAt||'';
  const id=remote.id||manifestIdentity(snapshot);
  const localRows=loadLocalManifestHistory().filter(row=>row.id!==id);
  saveManifestHistory([
    {...remote,id,snapshot,_sharedSynced:true,_sharedSavedAt:remote.savedAt||'',_remoteNewer:false},
    ...localRows,
  ]);
}

async function sharedFlushShipment(){
  clearTimeout(sharedSaveTimer);
  sharedSaveTimer=null;
  if(!state?.units?.length)return false;
  if(sharedSaving){sharedSaveQueued=true;return false;}

  sharedSaving=true;
  const snapshot=cloneJson(state);
  const stillActive=()=>Boolean(state?.units?.length)&&state.manifestId===snapshot.manifestId;
  // Returns false when the reply was for a shipment that is no longer active.
  const applyReply=async remote=>{
    if(!stillActive()){
      sharedStoreRemoteHistoryRow(remote);
      return false;
    }
    await sharedApplyRemoteSnapshot(remote,{notify:false,preservePhotos:true});
    return true;
  };
  try{
    let {response,result}=await sharedPostSnapshot(snapshot);

    if(response.ok&&result.immutable&&result.shipment?.snapshot){
      if(await applyReply(result.shipment))sharedDirty=false;
      sharedSetUi();
      return true;
    }

    if(response.status===410&&result.deleted){
      const rejectedId=result.id||snapshot.manifestId;
      if(!snapshot.sharedEverSynced&&!snapshot.sharedRevision&&state?.manifestId===rejectedId){
        if(sharedRekeyUnsyncedActive(rejectedId,'fresh-manifest-rekey')){
          toast('Fresh manifest ID repaired · syncing again');
          return false;
        }
      }
      sharedClearActiveDeleted(rejectedId,true);
      return false;
    }
    if(response.status===409&&result.shipment?.snapshot){
      if(!snapshot.sharedEverSynced&&!snapshot.sharedRevision&&state?.manifestId===snapshot.manifestId){
        if(sharedRekeyUnsyncedActive(snapshot.manifestId,'fresh-manifest-conflict-rekey')){
          toast('Fresh manifest ID repaired · syncing again');
          return false;
        }
      }
      // Merge only monotonic/completed work from this device into the newer
      // server revision. Stable product research must never be replaced by a
      // stale "searching" snapshot from another open device.
      const merged=sharedMergeSnapshots(snapshot,result.shipment.snapshot,result.shipment.savedAt||'');
      const dropped=sharedDroppedLocalChanges(snapshot,result.shipment.snapshot);
      const remoteNormalized=sharedNormalizeSnapshot(result.shipment.snapshot);
      const needsResave=
        sharedStableJson(sharedComparableSnapshot(merged))!==
        sharedStableJson(sharedComparableSnapshot(remoteNormalized));
      if(!needsResave){
        if(await applyReply(result.shipment)&&!sharedReportDroppedChanges(dropped))toast('Newer changes from the other device loaded');
        return false;
      }

      // Persist monotonic work (especially terminal completion) against the
      // newest revision before applying it locally. Applying a completed
      // merge first archives the active state, leaving nothing for the
      // scheduled retry to save.
      const retry=await sharedRetryConflictSnapshot(snapshot,result.shipment);
      response=retry.response;
      result=retry.result;
      if(response.status===409){
        throw new Error('Shared shipment changed repeatedly while combining device updates. Please retry.');
      }
      if(response.status===410&&result.deleted){
        sharedClearActiveDeleted(result.id||snapshot.manifestId,true);
        return false;
      }
      if(!response.ok)throw new Error(result.error||`Shared save failed (${response.status})`);
      if(result.immutable&&result.shipment?.snapshot){
        if(await applyReply(result.shipment))sharedDirty=false;
        sharedSetUi();
        return true;
      }

      const savedAt=result.shipment?.savedAt||retry.snapshot.sharedRevision||'';
      const savedSnapshot={
        ...retry.snapshot,
        sharedRevision:savedAt,
        sharedEverSynced:true,
        savedAt:savedAt||retry.snapshot.savedAt
      };
      if(result.shipment){
        sharedRemoteRows=[result.shipment,...sharedRemoteRows.filter(row=>row.id!==result.shipment.id)];
        sharedMarkLocalSynced(result.shipment.id,savedAt);
      }
      const appliedToActive=await applyReply({...result.shipment,savedAt,snapshot:savedSnapshot});
      if(appliedToActive)sharedDirty=false;
      sharedSetUi();
      if(appliedToActive&&!sharedReportDroppedChanges(dropped))toast('Combined newer changes from both devices');
      return true;
    }
    if(response.status===503&&!result.configured){
      sharedPersistenceConfigured=false;
      window.PREMIER_SHARED_STORAGE_CONFIGURED=false;
      sharedSetUi();
      if(sharedCompletionShouldArchive(snapshot)&&typeof archiveCompletedActiveShipment==='function'){
        archiveCompletedActiveShipment({navigate:true,message:'Shipment complete · saved on this device'});
      }
      return true;
    }
    if(!response.ok)throw new Error(result.error||`Shared save failed (${response.status})`);

    sharedPersistenceConfigured=Boolean(result.configured);
    window.PREMIER_SHARED_STORAGE_CONFIGURED=sharedPersistenceConfigured;
    if(result.shipment){
      sharedRemoteRows=[
        result.shipment,
        ...sharedRemoteRows.filter(row=>row.id!==result.shipment.id)
      ];
      sharedMarkLocalSynced(result.shipment.id,result.shipment.savedAt||'');
      if(state?.manifestId===result.shipment.id){
        const serverRevision=result.shipment.savedAt||state.sharedRevision||'';
        const noNewerLocalEdit=state.savedAt===snapshot.savedAt;
        state.sharedRevision=serverRevision;
        state.sharedEverSynced=true;
        // Only replace savedAt when no newer local edit happened while this
        // request was in flight.
        if(noNewerLocalEdit)state.savedAt=serverRevision;
        try{localStorage.setItem(PREMIER_ACTIVE_KEY,JSON.stringify(state));}catch{}
        sharedDirty=!noNewerLocalEdit;
      }
    }
    sharedSetUi();
    if(
      sharedCompletionShouldArchive(snapshot)&&
      state?.manifestId===snapshot.manifestId&&
      !sharedDirty&&
      typeof archiveCompletedActiveShipment==='function'
    ){
      archiveCompletedActiveShipment({navigate:true,message:'Shipment complete · moved to read-only History'});
    }
    return true;
  }catch(error){
    console.warn('Could not save shipment to shared storage',error);
    return false;
  }finally{
    sharedSaving=false;
    if(sharedSaveQueued){
      sharedSaveQueued=false;
      sharedScheduleSave(150);
    }
  }
}


window.premierRuntime?.on('state:after-save',({meta})=>{
  if(meta?.shared===false)return;
  sharedDirty=true;
  sharedScheduleSave(meta?.immediate?0:undefined);
});

async function sharedFetchShipment(id){
  const response=await fetch('/api/shipments?id='+encodeURIComponent(id),{cache:'no-store'});
  const result=await response.json();
  if(!response.ok){
    const error=new Error(result.error||`Could not open shipment (${response.status})`);
    error.deleted=Boolean(result.deleted);
    error.id=result.id||id;
    error.status=response.status;
    throw error;
  }
  return result.shipment;
}

window.premierRuntime?.on('history:resume:before',async context=>{
  const id=context.id;
  if(sharedPersistenceConfigured){
    try{
      const remote=await sharedFetchShipment(id);
      if(remote?.snapshot){
        const snapshot=sharedNormalizeSnapshot(remote.snapshot);
        snapshot.sharedRevision=remote.savedAt||snapshot.sharedRevision||'';
        snapshot.sharedEverSynced=true;
        snapshot.savedAt=remote.savedAt||snapshot.savedAt||'';
        const local=loadLocalManifestHistory().filter(item=>item.id!==id);
        const row={
          ...remote,
          snapshot,
          _remoteNewer:false,
          _sharedSynced:true,
          _sharedSavedAt:remote.savedAt||'',
        };
        saveManifestHistory([row,...local]);
        // With browser storage full, History keeps only a slim copy of rows
        // that are not active, so hand the fetched row straight to the resume.
        context.row=row;
      }
    }catch(error){
      if(error.deleted){
        context.handled=true;
        sharedClearActiveDeleted(error.id||id,false);
        toast('That shipment was deleted on another device.');
        renderManifestHistory({refresh:false});
        return;
      }
      // Work that never reached the server (offline, or saved while shared
      // storage was failing) only exists locally. Open that copy; the next
      // save will push it.
      const localRow=loadLocalManifestHistory().find(item=>item.id===id);
      if(error.status===404&&localRow?.snapshot&&!localRow._sharedSynced){
        toast('Opening the copy saved on this device · it will sync on the next save');
        return;
      }
      context.handled=true;
      toast(error.message||'Could not load shared shipment');
      return;
    }
  }else{
    const row=loadManifestHistory().find(item=>item.id===id);
    if(row?._remoteNewer||!row?.snapshot){
      try{
        const remote=await sharedFetchShipment(id);
        if(remote?.snapshot){
          const snapshot=sharedNormalizeSnapshot(remote.snapshot);
          snapshot.sharedRevision=remote.savedAt||snapshot.sharedRevision||'';
          snapshot.sharedEverSynced=true;
          snapshot.savedAt=remote.savedAt||snapshot.savedAt||'';
          const local=loadLocalManifestHistory().filter(item=>item.id!==id);
          const fetched={...remote,snapshot,_remoteNewer:false,_sharedSynced:true,_sharedSavedAt:remote.savedAt||''};
          saveManifestHistory([fetched,...local]);
          context.row=fetched;
        }
      }catch(error){
        context.handled=true;
        toast(error.message||'Could not load shipment');
      }
    }
  }
});


window.premierRuntime?.on('history:delete:before',context=>{
  if(sharedPersistenceConfigured){
    context.confirmMessage=`Delete "${context.name}" from History?\n\nThis removes the shared ${typeof historyEntryKind==='function'&&historyEntryKind(context.row)==='item'?'individual item':'manifest'} for signed-in Premier staff. Products already published to WooCommerce are not deleted.`;
  }
});

window.premierRuntime?.on('history:delete:after',async context=>{
  const id=context.id;
  sharedRemoteRows=sharedRemoteRows.filter(item=>item.id!==id);
  if(!sharedPersistenceConfigured)return;

  try{
    const response=await fetch('/api/shipments?id='+encodeURIComponent(id),{
      method:'DELETE',
      cache:'no-store'
    });
    const result=await response.json();
    if(!response.ok)throw new Error(result.error||'Could not delete shared shipment');
    sharedDeletedIds.add(id);
  }catch(error){
    console.warn(error);
    context.warning='Deleted locally, but shared delete needs retry';
  }
});

window.premierRuntime?.on('shipment:flush',()=>{
  return sharedFlushShipment();
});

window.premierRuntime?.on('render:history:after',({refresh})=>{
  if(refresh)sharedRefreshHistory(true);
});

window.addEventListener('pagehide',()=>{
  if(!sharedPersistenceConfigured||!state?.units?.length||!navigator.sendBeacon)return;
  // Only unsynced work is worth a beacon. A no-op beacon used to bump the
  // server revision on every page hide, which made every other device stale.
  if(!sharedDirty||sharedSaving)return;
  try{
    const snapshot=cloneJson(state);
    const body=new Blob(
      [JSON.stringify({
        snapshot,
        base_revision:snapshot.sharedRevision||''
      })],
      {type:'application/json'}
    );
    navigator.sendBeacon('/api/shipments',body);
  }catch{}
});

setTimeout(async()=>{
  await sharedRefreshHistory(false);

  // Do not write merely because this device opened the app. That used to
  // bump savedAt on every device and create a cross-device sync ping-pong.
  if(state?.units?.length&&!sharedDeletedIds.has(state.manifestId)){
    const remote=sharedRemoteRows.find(row=>row.id===state.manifestId);
    if(!remote){
      // Local-only work still needs its first shared save.
      sharedScheduleSave(350);
    }else{
      sharedMarkLocalSynced(remote.id,remote.savedAt||'');
      const remoteRevision=String(remote.savedAt||'');
      const localRevision=String(state.sharedRevision||'');
      const localTime=sharedDateValue(state.savedAt);
      const remoteTime=sharedDateValue(remoteRevision);

      if(!localRevision){
        state.sharedRevision=remoteRevision;
        try{localStorage.setItem(PREMIER_ACTIVE_KEY,JSON.stringify(state));}catch{}
        if(localTime>remoteTime+500)sharedScheduleSave(350);
      }
    }
  }
  sharedSetUi();
},120);

setInterval(()=>{
  if(document.visibilityState!=='visible'||!window.PREMIER_SESSION_AUTHENTICATED)return;
  sharedRefreshHistory(currentScreen==='history');
},15000);

window.addEventListener('focus',()=>{
  if(window.PREMIER_SESSION_AUTHENTICATED)sharedRefreshHistory(currentScreen==='history');
});
