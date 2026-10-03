// Node smoke test for history-dedupe.js: history rows are keyed by ID, and the
// manifest:identity hook never re-keys the active shipment to an older row.
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const root=path.resolve(__dirname,'..');
const runtimeSource=fs.readFileSync(path.join(root,'runtime.js'),'utf8');
const dedupeSource=fs.readFileSync(path.join(root,'history-dedupe.js'),'utf8');

const localHistory=[];
const context={
  console,
  window:{},
  document:{querySelectorAll:()=>[]},
  cloneJson:value=>JSON.parse(JSON.stringify(value)),
  loadLocalManifestHistory:()=>JSON.parse(JSON.stringify(localHistory)),
  saveManifestHistory:()=>{},
  historyEntryKind:()=>'manifest'
};
context.globalThis=context;
vm.createContext(context);
vm.runInContext(runtimeSource,context);
vm.runInContext(dedupeSource,context);

const runtime=context.window.premierRuntime;
const failures=[];
function check(condition,message){if(!condition)failures.push(message);}

const units=[{sourceRow:2,model:'WRT518SZFM',item:'Refrigerator',description:'Top freezer',msrp:999,cost:600}];
const completed={id:'manifest-old',savedAt:'2026-09-01T10:00:00Z',importedAt:'2026-09-01T09:00:00Z',status:'Complete',snapshot:{manifestId:'manifest-old',units,workflow:{syncedAt:'2026-09-01T12:00:00Z'}}};
const reimport={id:'manifest-new',savedAt:'2026-10-01T10:00:00Z',importedAt:'2026-10-01T09:00:00Z',status:'In progress',snapshot:{manifestId:'manifest-new',units,workflow:{}}};
localHistory.push(completed);

// 1. Identity hook keeps the ID it was given even when an older row has identical content.
const identity=runtime.pipe('manifest:identity','manifest-new',{snapshot:JSON.parse(JSON.stringify(reimport.snapshot))});
check(identity==='manifest-new',`identity hook re-keyed the active shipment to ${identity}`);

// 2. Same content, different IDs -> two rows, both IDs preserved, neither snapshot re-keyed.
const merged=runtime.pipe('history:save',[reimport,completed],{limit:30});
check(merged.length===2,`expected 2 rows, got ${merged.length}`);
const ids=merged.map(row=>row.id).sort();
check(ids.join(',')==='manifest-new,manifest-old',`ids were ${ids.join(',')}`);
for(const row of merged){
  check(row.snapshot.manifestId===row.id,`snapshot for ${row.id} was re-keyed to ${row.snapshot.manifestId}`);
  check(row.uploadCount===2,`uploadCount for ${row.id} should note 2 imports, got ${row.uploadCount}`);
}

// 3. Duplicate rows with the same ID collapse to the newest copy.
const older={...reimport,savedAt:'2026-09-30T10:00:00Z',shipmentName:'older copy'};
const newer={...reimport,shipmentName:'newer copy'};
const collapsed=runtime.pipe('history:load',[older,newer],{limit:30});
check(collapsed.length===1,`same-id rows should collapse, got ${collapsed.length}`);
check(collapsed[0].shipmentName==='newer copy','same-id collapse should keep the newest row');

if(failures.length){
  console.error('History dedupe smoke test failed:');
  for(const failure of failures)console.error(' - '+failure);
  process.exit(1);
}
console.log('History dedupe smoke test passed');
