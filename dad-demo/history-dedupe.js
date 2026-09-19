function stableManifestSource(snapshot){
  if(!snapshot?.units?.length)return '';
  const entryKind=snapshot.manualEntry===true?'item':'manifest';
  return entryKind+'\n'+snapshot.units.map(u=>[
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
    newest.uploadCount=Math.max(Number(existing.uploadCount)||1,Number(row.uploadCount)||1)+1;
    if(newest.snapshot){newest.snapshot.manifestId=newest.id;newest.snapshot.manifestFingerprint=fp;}
    map.set(fp,newest);
  }
  return [...map.values()].sort((a,b)=>(new Date(b.savedAt||0).getTime()||0)-(new Date(a.savedAt||0).getTime()||0));
}

window.premierRuntime?.on('history:load',rows=>mergedHistoryRows(rows));
window.premierRuntime?.on('history:save',rows=>mergedHistoryRows(rows));

window.premierRuntime?.on('manifest:identity',(currentId,{snapshot})=>{
  if(!snapshot)return currentId;
  const fp=manifestContentFingerprint(snapshot);
  if(!fp)return currentId;
  snapshot.manifestFingerprint=fp;
  const history=mergedHistoryRows(loadLocalManifestHistory());
  const sameById=history.find(row=>row.id===currentId&&rowFingerprint(row)===fp);
  const sameByContent=history.find(row=>rowFingerprint(row)===fp);
  return (sameById||sameByContent)?.id||currentId||`manifest-${fp}`;
});

window.premierRuntime?.on('render:history:after',({rows})=>{
  for(const row of (rows||[])){
    if(!row||Number(row.uploadCount)<=1)continue;
    const card=[...document.querySelectorAll('#manifestHistoryList .mh-card')].find(node=>node.dataset.manifestId===String(row.id||''));
    if(!card)continue;
    const small=card.querySelector('small');
    if(small&&!small.dataset.dedupeNote){
      small.dataset.dedupeNote='1';
      const noun=typeof historyEntryKind==='function'&&historyEntryKind(row)==='item'?'item':'manifest';
      small.textContent+=` · same ${noun} combined ${row.uploadCount} times`;
    }
  }
});

// One-time local cleanup. This uses the persistence owner's save path, so the
// same transform runs for future writes without replacing its functions.
try{saveManifestHistory(loadLocalManifestHistory());}
catch(error){console.warn('Could not merge duplicate manifest history',error);}
