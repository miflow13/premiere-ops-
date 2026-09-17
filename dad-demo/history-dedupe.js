const hdRawLoadManifestHistory=loadManifestHistory;
const hdRawSaveManifestHistory=saveManifestHistory;
const hdRawManifestIdentity=manifestIdentity;

function stableManifestSource(snapshot){
  if(!snapshot?.units?.length)return '';
  return snapshot.units.map(u=>[
    Number(u.sourceRow)||0,
    String(u.model||'').trim().toUpperCase(),
    String(u.item||'').trim().toLowerCase(),
    String(u.description||'').trim().replace(/\s+/g,' ').toLowerCase(),
    Number(u.msrp)||0,
    Number(u.cost)||0
  ].join('|')).sort().join('\n');
}
function manifestContentFingerprint(snapshot){
  const source=stableManifestSource(snapshot);if(!source)return '';
  let hash=2166136261;
  for(let i=0;i<source.length;i++){
    hash^=source.charCodeAt(i);
    hash=Math.imul(hash,16777619)>>>0;
  }
  return `mf-${hash.toString(16).padStart(8,'0')}-${snapshot.units.length}`;
}
function rowFingerprint(row){
  return row?.fingerprint||row?.snapshot?.manifestFingerprint||manifestContentFingerprint(row?.snapshot);
}
function mergedHistoryRows(rows){
  const map=new Map();
  for(const incoming of (Array.isArray(rows)?rows:[])){
    const row=cloneJson(incoming),fp=rowFingerprint(row)||`legacy-${row.id||Math.random()}`;
    row.fingerprint=fp;
    if(row.snapshot){row.snapshot.manifestFingerprint=fp;row.snapshot.manifestId=row.id||row.snapshot.manifestId;}
    const existing=map.get(fp);
    if(!existing){row.uploadCount=Math.max(1,Number(row.uploadCount)||1);map.set(fp,row);continue;}
    const existingTime=new Date(existing.savedAt||existing.importedAt||0).getTime()||0;
    const rowTime=new Date(row.savedAt||row.importedAt||0).getTime()||0;
    const newest=rowTime>=existingTime?row:existing;
    const oldestImported=[existing.importedAt,row.importedAt].filter(Boolean).sort()[0]||newest.importedAt;
    newest.id=existing.id||row.id||newest.id;
    newest.fingerprint=fp;
    newest.firstImportedAt=existing.firstImportedAt||row.firstImportedAt||oldestImported;
    newest.uploadCount=(Number(existing.uploadCount)||1)+(Number(row.uploadCount)||1);
    if(newest.snapshot){newest.snapshot.manifestId=newest.id;newest.snapshot.manifestFingerprint=fp;}
    map.set(fp,newest);
  }
  return [...map.values()].sort((a,b)=>(new Date(b.savedAt||0).getTime()||0)-(new Date(a.savedAt||0).getTime()||0));
}

loadManifestHistory=function(){
  const merged=mergedHistoryRows(hdRawLoadManifestHistory());
  return merged;
};
saveManifestHistory=function(rows){
  hdRawSaveManifestHistory(mergedHistoryRows(rows));
};
manifestIdentity=function(snapshot=state){
  if(!snapshot)return '';
  const fp=manifestContentFingerprint(snapshot);
  if(!fp)return hdRawManifestIdentity(snapshot);
  const history=mergedHistoryRows(hdRawLoadManifestHistory());
  const sameById=history.find(row=>row.id===snapshot.manifestId&&rowFingerprint(row)===fp);
  const sameByContent=history.find(row=>rowFingerprint(row)===fp);
  snapshot.manifestFingerprint=fp;
  snapshot.manifestId=(sameById||sameByContent)?.id||snapshot.manifestId||`manifest-${fp}`;
  return snapshot.manifestId;
};

const hdBaseUpsert=upsertManifestHistory;
upsertManifestHistory=function(reason='autosave'){
  if(!state?.units?.length)return;
  manifestIdentity(state);
  hdBaseUpsert(reason);
  const rows=loadManifestHistory();
  const current=rows.find(row=>row.id===state.manifestId);
  if(current){
    current.fingerprint=state.manifestFingerprint;
    current.uploadCount=Math.max(1,Number(current.uploadCount)||1);
    current.snapshot.manifestFingerprint=state.manifestFingerprint;
    saveManifestHistory(rows);
  }
};

const hdBaseRenderHistory=renderManifestHistory;
renderManifestHistory=function(){
  hdBaseRenderHistory();
  document.querySelectorAll('#manifestHistoryList .mh-card').forEach((card,index)=>{
    const row=loadManifestHistory()[index];
    if(!row||Number(row.uploadCount)<=1)return;
    const small=card.querySelector('small');
    if(small)small.textContent+=` · same manifest combined ${row.uploadCount} times`;
  });
};

// Migrate any duplicate browser history immediately without touching the active shipment.
try{saveManifestHistory(hdRawLoadManifestHistory());}catch(error){console.warn('Could not merge duplicate manifest history',error);}
