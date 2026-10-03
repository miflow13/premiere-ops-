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
  // History rows are keyed by manifest ID only. Rows with identical content
  // but different IDs are distinct shipments (a restock of the same model, or
  // the same manifest imported again) and must never be collapsed into one
  // record or re-keyed to an older record's ID. Matching content is only
  // surfaced as an "imported N times" note.
  const byId=new Map();
  for(const incoming of (Array.isArray(rows)?rows:[])){
    const row=cloneJson(incoming);
    const fp=rowFingerprint(row)||`legacy-${row.id||Math.random()}`;
    row.fingerprint=fp;
    if(row.snapshot)row.snapshot.manifestFingerprint=fp;
    const key=String(row.id||`row-${Math.random()}`);
    const existing=byId.get(key);
    if(!existing){byId.set(key,row);continue;}
    const existingTime=new Date(existing.savedAt||existing.importedAt||0).getTime()||0;
    const rowTime=new Date(row.savedAt||row.importedAt||0).getTime()||0;
    byId.set(key,rowTime>=existingTime?row:existing);
  }
  const countByFingerprint=new Map();
  for(const row of byId.values())countByFingerprint.set(row.fingerprint,(countByFingerprint.get(row.fingerprint)||0)+1);
  for(const row of byId.values())row.uploadCount=countByFingerprint.get(row.fingerprint)||1;
  return [...byId.values()].sort((a,b)=>(new Date(b.savedAt||0).getTime()||0)-(new Date(a.savedAt||0).getTime()||0));
}

window.premierRuntime?.on('history:load',rows=>mergedHistoryRows(rows));
window.premierRuntime?.on('history:save',rows=>mergedHistoryRows(rows));

// The identity hook only stamps the content fingerprint. It must never swap
// the active shipment's ID for an older history row with the same content:
// that silently merged a re-import or a repeat individual item into a
// completed record on the server.
window.premierRuntime?.on('manifest:identity',(currentId,{snapshot})=>{
  if(!snapshot)return currentId;
  const fp=manifestContentFingerprint(snapshot);
  if(fp)snapshot.manifestFingerprint=fp;
  return currentId;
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
      small.textContent+=` · same ${noun} imported ${row.uploadCount} times`;
    }
  }
});

// One-time local cleanup. This uses the persistence owner's save path, so the
// same transform runs for future writes without replacing its functions.
try{saveManifestHistory(loadLocalManifestHistory());}
catch(error){console.warn('Could not merge duplicate manifest history',error);}
