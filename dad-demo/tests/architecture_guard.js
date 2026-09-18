const fs=require('node:fs');
const path=require('node:path');

const root=path.resolve(__dirname,'..');
const gate=fs.readFileSync(path.join(root,'access-gate.js'),'utf8');
const localScripts=[...gate.matchAll(/'\.\/([^']+\.js)'/g)].map(match=>match[1]);
const failures=[];

const singleOwnerAssignments=new Map([
  ['renderCatalog','product-details-v3.js'],
  ['renderGuidedDashboard','streamlined-v2.js'],
]);

const hookOwnedRenderers=[
  'renderReview',
  'renderUnit',
  'renderPhotoStatus',
  'renderLiveStoreRows',
  'renderOperationsDashboard',
];

for(const relative of localScripts){
  const file=path.join(root,relative);
  const source=fs.readFileSync(file,'utf8');

  if(/\bshow\s*=\s*function\b/.test(source)){
    failures.push(`${relative}: directly replaces the global show() router`);
  }
  if(/\bsave\s*=\s*function\b/.test(source)){
    failures.push(`${relative}: directly replaces the global save() lifecycle`);
  }

  for(const renderer of hookOwnedRenderers){
    const pattern=new RegExp(`\\b${renderer}\\s*=\\s*function\\b`);
    if(pattern.test(source)){
      failures.push(`${relative}: wraps ${renderer}() instead of using a render lifecycle hook`);
    }
  }

  for(const [renderer,owner] of singleOwnerAssignments){
    const pattern=new RegExp(`\\b${renderer}\\s*=\\s*function\\b`);
    if(pattern.test(source)&&relative!==owner){
      failures.push(`${relative}: reassigns ${renderer}(); owner is ${owner}`);
    }
  }
}

if(failures.length){
  console.error('Frontend architecture guard failed:');
  for(const failure of failures)console.error(' - '+failure);
  process.exit(1);
}

console.log(`Frontend architecture guard passed for ${localScripts.length} application scripts`);
