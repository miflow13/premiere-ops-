const fs=require('node:fs');
const path=require('node:path');

const root=path.resolve(__dirname,'..');
const gate=fs.readFileSync(path.join(root,'access-gate.js'),'utf8');
const localScripts=[...gate.matchAll(/'\.\/([^']+\.js)'/g)].map(match=>match[1]);
const failures=[];
const indexHtml=fs.readFileSync(path.join(root,'index.html'),'utf8');
const startupSplashIndex=localScripts.indexOf('startup-splash.js');
const runtimeIndex=localScripts.indexOf('runtime.js');
if(startupSplashIndex<0){
  failures.push('access-gate.js: startup-splash.js must be loaded with the authenticated app');
}
if(startupSplashIndex>=0&&runtimeIndex>=0&&startupSplashIndex<runtimeIndex){
  failures.push('access-gate.js: startup-splash.js must load after runtime.js');
}
if(!indexHtml.includes('href="./startup-splash.css"')){
  failures.push('index.html: startup-splash.css must be loaded');
}
if(!fs.existsSync(path.join(root,'startup-splash.js'))||!fs.existsSync(path.join(root,'startup-splash.css'))){
  failures.push('startup splash: JS and CSS must remain separate owned files');
}
if(!gate.includes('premierArmStartupSplash()')||!gate.includes("classList.add('ps-splash-pending')")){
  failures.push('access-gate.js: authenticated startup must pre-arm the splash veil before unlocking the app');
}
const vercel=JSON.parse(fs.readFileSync(path.join(root,'vercel.json'),'utf8'));
const mediaRewrite=(vercel.rewrites||[]).find(rule=>rule.source==='/media/:image');
if(!mediaRewrite||mediaRewrite.destination!=='/api/images?id=:image'){
  failures.push('vercel.json: /media/:image must rewrite to /api/images?id=:image for WooCommerce-compatible image URLs');
}
const aiShowcaseIndex=localScripts.indexOf('ai-showcase.js');
const photoFlowIndex=localScripts.indexOf('photo-flow-v2.js');
if(aiShowcaseIndex<0){
  failures.push('access-gate.js: ai-showcase.js must be loaded for the AI product photo workflow');
}
if(aiShowcaseIndex>=0&&photoFlowIndex>=0&&aiShowcaseIndex<photoFlowIndex){
  failures.push('access-gate.js: ai-showcase.js must load after photo-flow-v2.js so it owns the final main-photo handler');
}
if(!fs.existsSync(path.join(root,'api','showcase.py'))){
  failures.push('api/showcase.py: AI showcase endpoint must exist');
}
const imageResearchIndex=localScripts.indexOf('image-research.js');
if(imageResearchIndex<0){
  failures.push('access-gate.js: shared image-research.js must be loaded');
}
for(const consumer of ['product-details-v3.js','live-product-editor.js']){
  const index=localScripts.indexOf(consumer);
  if(index>=0&&imageResearchIndex>=0&&imageResearchIndex>index){
    failures.push(`access-gate.js: image-research.js must load before ${consumer}`);
  }
}
const inventoryBrowserIndex=localScripts.indexOf('inventory-browser.js');
const inventoryStoreIndex=localScripts.indexOf('site-prices.js');
const dashboardV2Index=localScripts.indexOf('dashboard-v2.js');
if(inventoryBrowserIndex<0){
  failures.push('access-gate.js: inventory-browser.js must be loaded');
}
if(dashboardV2Index>=0&&inventoryBrowserIndex>=0&&inventoryBrowserIndex>dashboardV2Index){
  failures.push('access-gate.js: inventory-browser.js must load before dashboard-v2.js');
}
for(const consumer of ['operations-dashboard.js','live-product-editor.js','write-auth.js','inventory-browser.js','dashboard-v2.js']){
  const index=localScripts.indexOf(consumer);
  if(index>=0&&inventoryStoreIndex>=0&&inventoryStoreIndex>index){
    failures.push(`access-gate.js: site-prices.js must load before ${consumer}`);
  }
}
if(!fs.existsSync(path.join(root,'inventory-browser.css'))){
  failures.push('inventory-browser.css: inventory browser styling must live in its own stylesheet');
}
const dashboardV2=fs.readFileSync(path.join(root,'dashboard-v2.js'),'utf8');
const dashboardV2CssPath=path.join(root,'dashboard-v2.css');

if(fs.existsSync(path.join(root,'api','price.py'))){
  failures.push('api/price.py: post-publish listing updates must use /api/product');
}

if(!fs.existsSync(dashboardV2CssPath)){
  failures.push('dashboard-v2.css: visible dashboard styling must live in a stylesheet');
}
if(/createElement\(['\"]style['\"]\)/.test(dashboardV2)){
  failures.push('dashboard-v2.js: do not inject dashboard CSS from JavaScript; keep it in dashboard-v2.css');
}

if(!gate.includes("payload?.authenticated===false")){
  failures.push('access-gate.js: session expiry must require an explicit authenticated:false API response');
}
if(gate.includes("if(response.status===401&&!url.includes('/api/auth'))")){
  failures.push('access-gate.js: raw HTTP 401 must not automatically expire the Premier session');
}

// These functions still replace an older implementation intentionally, but
// there must be exactly one declared owner while the refactor is incremental.
const singleOwnerAssignments=new Map([
  ['renderCatalog','product-details-v3.js'],
  ['enrichModel','product-details-v3.js'],
  ['renderPricingList','pricing-tools.js'],
]);

// These lifecycles have already been migrated to explicit runtime hooks.
// Reintroducing a function-replacement wrapper is a regression.
const hookOwnedFunctions=[
  'show',
  'save',
  'renderReview',
  'renderUnit',
  'renderPhotoStatus',
  'renderLiveStoreRows',
  'renderOperationsDashboard',
  'renderGuidedDashboard',
  'renderLanding',
  'renderPrice',
  'renderFixes',
  'renderCustomerPreview',
  'updateStats',
  'savePriceInput',
  'updateLiveWebsiteProduct',
  'handleFrontPhoto',
  'handleSimplePhoto',
  'removePhoto',
  'restorePhotosForManifest',
  'refreshPersistenceControls',
  'loadLiveStorePrices',
  'loadOperationsDashboard',
  'loadManifestHistory',
  'renderManifestHistory',
  'resumeManifest',
  'deleteManifest',
];

for(const relative of localScripts){
  const file=path.join(root,relative);
  const source=fs.readFileSync(file,'utf8');

  if(source.includes('/api/products')&&relative!=='site-prices.js'){
    failures.push(`${relative}: only site-prices.js may load /api/products`);
  }
  if(source.includes('/api/price')){
    failures.push(`${relative}: /api/price is obsolete; use one dirty-field /api/product update`);
  }
  if(/\b(?:opsDashboardState|liveStoreState)\b/.test(source)){
    failures.push(`${relative}: use canonical inventoryStoreState`);
  }
  if(/\b(?:ensureLiveStoreScreen|updateLiveWebsiteProduct|renderLiveStoreRows|loadLiveStorePrices)\b/.test(source)){
    failures.push(`${relative}: legacy inventory screen/update ownership is prohibited`);
  }
  if(/(?:id=["']live-prices|#live-prices|\blsp-)/.test(source)){
    failures.push(`${relative}: legacy live-prices markup is prohibited`);
  }
  if(source.includes('Update Website')){
    failures.push(`${relative}: listing UI must expose only Update Listing`);
  }
  if(relative!=='site-prices.js'&&/\bconst\s+inventoryStoreState\b/.test(source)){
    failures.push(`${relative}: site-prices.js exclusively owns inventoryStoreState`);
  }
  if(relative!=='inventory-browser.js'&&/\.id\s*=\s*['"]inventory-browser['"]/.test(source)){
    failures.push(`${relative}: inventory-browser.js exclusively creates the inventory screen`);
  }

  for(const fn of hookOwnedFunctions){
    const pattern=new RegExp(`\\b${fn}\\s*=\\s*(?:async\\s+)?function\\b`);
    if(pattern.test(source)){
      failures.push(`${relative}: replaces ${fn}() instead of using its lifecycle hook`);
    }
  }

  for(const [fn,owner] of singleOwnerAssignments){
    const pattern=new RegExp(`\\b${fn}\\s*=\\s*(?:async\\s+)?function\\b`);
    if(pattern.test(source)&&relative!==owner){
      failures.push(`${relative}: reassigns ${fn}(); owner is ${owner}`);
    }
  }
}

if(failures.length){
  console.error('Frontend architecture guard failed:');
  for(const failure of failures)console.error(' - '+failure);
  process.exit(1);
}

console.log(`Frontend architecture guard passed for ${localScripts.length} application scripts`);
