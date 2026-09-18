const PREMIER_SHARED_PERSISTENCE_VERSION=1;

const spBaseSave=save;
const spBaseLoadManifestHistory=loadManifestHistory;
const spBaseSaveManifestHistory=saveManifestHistory;
const spBaseRenderManifestHistory=renderManifestHistory;
const spBaseResumeManifest=resumeManifest;
const spBaseSaveFinishLater=saveFinishLater;

let sharedPersistenceConfigured=false;
window.PREMIER_SHARED_STORAGE_CONFIGURED=false;
let sharedRemoteRows=[];
let sharedSaveTimer=null;
let sharedSaving=false;
let sharedSaveQueued=false;

function sharedDateValue(value){
  const t=Date.parse(value||'');
  return Number.isFinite(t)?t:0;
}

function sharedMergedHistory(){
  const local=spBaseLoadManifestHistory();
  const byId=new Map(local.map(row=>[row.id,row]));

  for(const remote of sharedRemoteRows){
    const localRow=byId.get(remote.id);
    const remoteNewer=!localRow||sharedDateValue(remote.savedAt)>sharedDateValue(localRow.savedAt)+500;
    if(remoteNewer){
      byId.set(remote.id,{
        ...remote,
        snapshot:localRow?.snapshot||null,
        _remoteNewer:true,
      });
    }else if(localRow){
      byId.set(remote.id,{...remote,...localRow,shared:true});
    }else{
      byId.set(remote.id,remote);
    }
  }

  return [...byId.values()]
    .sort((a,b)=>sharedDateValue(b.savedAt)-sharedDateValue(a.savedAt))
    .slice(0,PREMIER_HISTORY_LIMIT);
}

loadManifestHistory=function(){
  return sharedMergedHistory();
};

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
      ?'Shared shipment history'
      :'Shipment history on this browser';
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
    sharedSetUi();
    if(render&&currentScreen==='history')spBaseRenderManifestHistory();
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

async function sharedFlushShipment(){
  clearTimeout(sharedSaveTimer);
  sharedSaveTimer=null;
  if(!state?.units?.length)return false;
  if(sharedSaving){sharedSaveQueued=true;return false;}

  sharedSaving=true;
  const snapshot=cloneJson(state);
  try{
    const response=await fetch('/api/shipments',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({snapshot}),
      cache:'no-store'
    });
    const result=await response.json();
    if(response.status===503&&!result.configured){
      sharedPersistenceConfigured=false;
      sharedSetUi();
      return false;
    }
    if(!response.ok)throw new Error(result.error||`Shared save failed (${response.status})`);

    sharedPersistenceConfigured=Boolean(result.configured);
    window.PREMIER_SHARED_STORAGE_CONFIGURED=sharedPersistenceConfigured;
    if(result.shipment){
      sharedRemoteRows=[
        result.shipment,
        ...sharedRemoteRows.filter(row=>row.id!==result.shipment.id)
      ];
    }
    sharedSetUi();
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

save=function(){
  spBaseSave();
  sharedScheduleSave();
};

async function sharedFetchShipment(id){
  const response=await fetch('/api/shipments?id='+encodeURIComponent(id),{cache:'no-store'});
  const result=await response.json();
  if(!response.ok)throw new Error(result.error||`Could not open shipment (${response.status})`);
  return result.shipment;
}

resumeManifest=async function(id){
  const row=loadManifestHistory().find(item=>item.id===id);
  if(row?._remoteNewer||!row?.snapshot){
    try{
      const remote=await sharedFetchShipment(id);
      if(remote?.snapshot){
        const local=spBaseLoadManifestHistory().filter(item=>item.id!==id);
        spBaseSaveManifestHistory([{...remote,_remoteNewer:false},...local]);
      }
    }catch(error){
      toast(error.message||'Could not load shared shipment');
      return;
    }
  }
  return spBaseResumeManifest(id);
};

deleteManifest=async function(id,name='Shipment'){
  const rows=loadManifestHistory();
  const row=rows.find(item=>item.id===id);
  if(!row)return;

  if(!confirm(
    `Delete "${name}" from Manifest History?\n\nThis removes the shared shipment for signed-in Premier staff. Products already published to WooCommerce are not deleted.`
  ))return;

  const deletingActive=Boolean(state?.units?.length&&state.manifestId===id);
  if(deletingActive){
    clearSessionPhotos();
    localStorage.removeItem(PREMIER_ACTIVE_KEY);
    state=null;selectedManifest=null;priceIndex=0;unitIndex=0;
    if(typeof manifestFile!=='undefined'&&manifestFile)manifestFile.value='';
    const fileName=document.getElementById('fileName');
    if(fileName)fileName.textContent='';
    if(typeof processManifest!=='undefined'&&processManifest)processManifest.style.display='none';
  }

  spBaseSaveManifestHistory(spBaseLoadManifestHistory().filter(item=>item.id!==id));
  sharedRemoteRows=sharedRemoteRows.filter(item=>item.id!==id);
  await deletePhotosForManifest(id);

  if(sharedPersistenceConfigured){
    try{
      const response=await fetch('/api/shipments?id='+encodeURIComponent(id),{
        method:'DELETE',
        cache:'no-store'
      });
      const result=await response.json();
      if(!response.ok)throw new Error(result.error||'Could not delete shared shipment');
    }catch(error){
      console.warn(error);
      toast('Deleted locally, but shared delete needs retry');
    }
  }

  refreshPersistenceControls();
  spBaseRenderManifestHistory();
  if(deletingActive)show('landing');
  toast('Manifest deleted');
};

saveFinishLater=function(){
  spBaseSaveFinishLater();
  sharedFlushShipment();
};

renderManifestHistory=function(){
  spBaseRenderManifestHistory();
  sharedRefreshHistory(true);
};

window.addEventListener('pagehide',()=>{
  if(!sharedPersistenceConfigured||!state?.units?.length||!navigator.sendBeacon)return;
  try{
    const body=new Blob(
      [JSON.stringify({snapshot:cloneJson(state)})],
      {type:'application/json'}
    );
    navigator.sendBeacon('/api/shipments',body);
  }catch{}
});

setTimeout(async()=>{
  await sharedRefreshHistory(false);
  if(state?.units?.length)sharedScheduleSave(250);
  sharedSetUi();
},120);
