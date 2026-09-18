const fs=require('node:fs');
const path=require('node:path');

const root=path.resolve(__dirname,'..');
const gate=fs.readFileSync(path.join(root,'access-gate.js'),'utf8');
const localScripts=[...gate.matchAll(/'\.\/([^']+\.js)'/g)].map(match=>match[1]);
const failures=[];

for(const relative of localScripts){
  const file=path.join(root,relative);
  const source=fs.readFileSync(file,'utf8');

  if(/\bshow\s*=\s*function\b/.test(source)){
    failures.push(`${relative}: directly replaces the global show() router`);
  }
  if(/\bsave\s*=\s*function\b/.test(source)){
    failures.push(`${relative}: directly replaces the global save() lifecycle`);
  }
}

if(failures.length){
  console.error('Frontend architecture guard failed:');
  for(const failure of failures)console.error(' - '+failure);
  process.exit(1);
}

console.log(`Frontend architecture guard passed for ${localScripts.length} application scripts`);
