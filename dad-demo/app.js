const STORE_KEY='premier-dynamic-demo-v1';
const LOOKUP_VERSION=23;
const PLACEHOLDER_BLUE='#2F6FA6';
let state=loadState();
let selectedManifest=null;
let priceIndex=0;
let unitIndex=0;
let currentScreen='landing';
let premierHistoryReady=false;
let premierHistoryApplying=false;
const sessionPhotos=new Map();
let bgRemovalModulePromise=null;
let researchRunning=false;

function loadState(){
  try{
    const value=JSON.parse(localStorage.getItem(STORE_KEY));
    if(value?.units?.length&&value?.shipmentName){
      value.enrichment=value.enrichment||{};
      value.websiteDrafts=value.websiteDrafts||{};
      if(value.lookupVersion!==LOOKUP_VERSION){
        // Lookup implementation changes must not erase research already saved
        // by this or another device. A user can explicitly retry unresolved
        // models when needed.
        value.lookupVersion=LOOKUP_VERSION;
        localStorage.setItem(STORE_KEY,JSON.stringify(value));
      }
      return value;
    }
  }catch{}
  return null;
}
let localStorageWriteFailed=false;
function persistLocalState(){
  if(state){
    try{
      localStorage.setItem(STORE_KEY,JSON.stringify(state));
      localStorageWriteFailed=false;
    }catch(error){
      // Quota exceeded or storage disabled. Keep going: the shared save that
      // follows this call still runs, so work reaches the server.
      if(!localStorageWriteFailed){
        console.warn('Local save failed; relying on shared storage',error);
        toast("This browser's storage is full. Work is still being saved to shared storage.");
      }
      localStorageWriteFailed=true;
      window.premierRuntime?.emit('storage:local-failed',{error});
    }
  }
  updateStats();
}
window.premierLocalStorageWriteFailed=()=>localStorageWriteFailed;
window.premierPersistLocalState=persistLocalState;
function save(meta={}){
  const detail={state,meta:meta&&typeof meta==='object'?meta:{}};
  window.premierRuntime?.emit('state:before-save',detail);
  persistLocalState();
  window.premierRuntime?.emit('state:after-save',{state,meta:detail.meta});
}
function toast(message){
  const t=document.getElementById('toast');
  t.textContent=message;t.classList.add('show');
  setTimeout(()=>t.classList.remove('show'),1900);
}
function money(value){
  return value==null||value===''?'—':new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2}).format(Number(value));
}
function normalizeHeader(value){return String(value??'').trim().toLowerCase().replace(/[_\s]+/g,' ');}
function normalizeModel(value){return String(value??'').trim().toUpperCase().replace(/\s+/g,'');}
function parseMoney(value){
  if(value==null||value==='')return null;
  if(typeof value==='number'&&Number.isFinite(value))return value;
  const n=Number(String(value).replace(/[$,\s]/g,''));
  return Number.isFinite(n)?n:null;
}
function headerIndex(headers,aliases){
  const normalized=headers.map(normalizeHeader);
  for(const alias of aliases){
    const i=normalized.indexOf(normalizeHeader(alias));
    if(i>=0)return i;
  }
  return -1;
}
function looksLikeModel(value){
  const s=String(value??'').trim().toUpperCase();
  if(s.length<4||s.length>32)return false;
  if(/^[$€£]?\d[\d,]*(?:\.\d+)?$/.test(s))return false;
  const compact=s.replace(/[\s._\/-]+/g,'');
  return /^[A-Z0-9]+$/.test(compact)&&/[A-Z]/.test(compact)&&/\d/.test(compact);
}
function detectManifestLayout(rows){
  const aliases=['model#','model','model number','mfr model','manufacturer model','model no','model no.','sku'];
  for(let r=0;r<Math.min(rows.length,15);r++){
    const values=(rows[r]||[]).map(normalizeHeader);
    const modelI=values.findIndex(v=>aliases.includes(v));
    if(modelI>=0)return {headerRow:r,modelI,detectedBy:'header'};
  }
  let best=null;
  const maxCols=Math.max(0,...rows.slice(0,25).map(r=>(r||[]).length));
  for(let c=0;c<maxCols;c++){
    const hits=[];
    for(let r=0;r<Math.min(rows.length,25);r++)if(looksLikeModel((rows[r]||[])[c]))hits.push(r);
    if(!hits.length)continue;
    let run=1,bestRun=1;
    for(let i=1;i<hits.length;i++){run=hits[i]===hits[i-1]+1?run+1:1;bestRun=Math.max(bestRun,run);}
    const score=hits.length*3+bestRun*2-(hits[0]||0)*0.1;
    if(!best||score>best.score)best={score,modelI:c,firstDataRow:hits[0]};
  }
  if(!best)return {headerRow:0,modelI:-1,detectedBy:'none'};
  return {headerRow:Math.max(0,best.firstDataRow-1),modelI:best.modelI,detectedBy:'pattern',dataStart:best.firstDataRow};
}
function groups(){
  if(!state)return[];
  const map=new Map();
  state.units.forEach((u,i)=>{
    if(!map.has(u.model))map.set(u.model,{model:u.model,brand:u.brand||'',item:u.item,description:u.description,msrp:u.msrp,cost:u.cost,qty:0,indexes:[],sourceRows:[]});
    const g=map.get(u.model);g.qty++;g.indexes.push(i);g.sourceRows.push(u.sourceRow);
  });
  return [...map.values()];
}
function totalMsrp(){return state?.units?.reduce((sum,u)=>sum+(Number(u.msrp)||0),0)||0;}
function premierHistoryDepth(value=history.state){
  const depth=Number(value?.premierDepth);
  return Number.isFinite(depth)&&depth>=0?depth:0;
}
function premierRouteState(screen,depth=premierHistoryDepth()){
  const existing=history.state&&typeof history.state==='object'?history.state:{};
  return {...existing,premierRoute:true,premierScreen:String(screen||'landing'),premierDepth:depth};
}
function premierInitBrowserHistory(){
  if(premierHistoryReady)return;
  premierHistoryReady=true;
  const existing=history.state&&typeof history.state==='object'?history.state:{};
  const depth=existing.premierRoute?premierHistoryDepth(existing):0;
  history.replaceState({...existing,premierRoute:true,premierScreen:currentScreen,premierDepth:depth},document.title);
}
function premierPushRouteHistory(screen,from,options={}){
  if(!premierHistoryReady||premierHistoryApplying||options.history===false||screen===from)return;
  history.pushState(premierRouteState(screen,premierHistoryDepth()+1),document.title);
}
function show(id,options={}){
  options=options&&typeof options==='object'?options:{};
  const requested=id;
  id=window.premierRuntime?.resolveRoute(id)||id;
  if(['home','review','catalog','prices','photos','customer'].includes(id)&&!state?.units?.length)id='upload';
  const from=currentScreen;
  window.premierRuntime?.emit('route:before',{from,to:id,requested});
  currentScreen=id;
  document.querySelectorAll('.screen').forEach(el=>el.classList.toggle('active',el.id===id));
  window.scrollTo({top:0,behavior:options.history===false?'auto':'smooth'});
  if(id==='landing')renderLanding();
  if(id==='home')updateStats();
  if(id==='review')renderReview();
  if(id==='catalog')renderCatalog();
  if(id==='prices'){priceIndex=0;renderPrice();}
  if(id==='photos'){unitIndex=Math.min(unitIndex,Math.max(0,state.units.length-1));renderUnit();}
  if(id==='customer')renderCustomerPreview();
  premierPushRouteHistory(id,from,options);
  window.premierRuntime?.emit('route:after',{from,to:id,requested,browserHistory:options.history===false});
}
window.addEventListener('popstate',event=>{
  if(!premierHistoryReady)return;
  const entry=event.state;
  if(!entry?.premierRoute||!entry.premierScreen)return;
  premierHistoryApplying=true;
  try{show(entry.premierScreen,{history:false,source:'browser'});}
  finally{premierHistoryApplying=false;}
});
document.addEventListener('click',event=>{
  const button=event.target?.closest?.('button.back');
  if(!button||!premierHistoryReady||premierHistoryApplying)return;
  const entry=history.state;
  if(!entry?.premierRoute||premierHistoryDepth(entry)<=0)return;
  event.preventDefault();
  event.stopImmediatePropagation();
  history.back();
},true);
window.premierRuntime?.on('app:ready',()=>premierInitBrowserHistory());
document.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>show(b.dataset.go));
document.getElementById('brandHome').onclick=()=>show('landing');
document.getElementById('continueShipment').onclick=()=>show('home');

function renderLanding(){
  const card=document.getElementById('continueCard');
  if(!state?.units?.length){
    card.style.display='none';
    window.premierRuntime?.emit('render:landing:after',{active:false});
    return;
  }
  card.style.display='block';
  document.getElementById('continueName').textContent=state.shipmentName;
  document.getElementById('continueMeta').textContent=`${state.units.length} appliances · ${groups().length} models · ${money(totalMsrp())} MSRP`;
  window.premierRuntime?.emit('render:landing:after',{active:true});
}
function updateStats(){
  renderLanding();
  document.getElementById('newManifest').style.display=state?.units?.length?'inline-flex':'none';
  if(!state?.units?.length)return;
  const gs=groups();
  const found=gs.filter(g=>state.enrichment?.[g.model]?.status==='found').length;
  const done=gs.filter(g=>['found','review','not_found','error'].includes(state.enrichment?.[g.model]?.status)).length;
  const active=gs.filter(g=>state.enrichment?.[g.model]?.status==='searching').length;
  const drafts=Object.keys(state.websiteDrafts||{}).length;
  document.getElementById('sUnits').textContent=state.units.length;
  document.getElementById('sModels').textContent=gs.length;
  document.getElementById('sFound').textContent=found;
  document.getElementById('sDrafts').textContent=drafts;
  document.getElementById('homeMsrp').textContent=money(totalMsrp());
  document.getElementById('homeShipmentName').textContent=state.shipmentName;
  document.getElementById('homeMeta').textContent=`${state.units.length} appliances · ${gs.length} models · ${window.PREMIER_SHARED_STORAGE_CONFIGURED?'shared across signed-in devices':'saved locally'}`;
  const pill=document.getElementById('researchPill');
  if(researchRunning){pill.textContent=`Researching ${done}/${gs.length}${active?` · ${active} active`:''}`;pill.className='status-pill work';}
  else if(done===gs.length){pill.textContent=`${found}/${gs.length} details found`;pill.className=found?'status-pill good':'status-pill bad';}
  else{pill.textContent=`${done}/${gs.length} researched`;pill.className='status-pill work';}
  window.premierRuntime?.emit('stats:after',{groups:gs,found,done,active,drafts});
}

async function readManifest(file){
  const ext=file.name.toLowerCase().split('.').pop();
  if(!['xlsx','xls','csv'].includes(ext))throw new Error('Please choose an Excel or CSV manifest.');
  const buffer=await file.arrayBuffer();
  const workbook=XLSX.read(buffer,{type:'array',cellDates:false});
  if(!workbook.SheetNames.length)throw new Error('This workbook has no worksheets.');
  const sheet=workbook.Sheets[workbook.SheetNames[0]];
  const rows=XLSX.utils.sheet_to_json(sheet,{header:1,defval:'',raw:true});
  if(rows.length<2)throw new Error('No inventory rows were found.');

  const layout=detectManifestLayout(rows);
  const headerRow=layout.headerRow;
  const headers=(rows[headerRow]||[]).map(v=>String(v??'').trim());
  const modelI=layout.modelI>=0?layout.modelI:headerIndex(headers,['Model#','Model','Model Number','Mfr Model','Manufacturer Model','Model No','Model No.','SKU']);
  const brandI=headerIndex(headers,['Brand','Manufacturer','Mfr','MFG','Make','Manufacturer Name']);
  const categoryI=headerIndex(headers,['Appliance Category','Product Category','Category']);
  const itemI=headerIndex(headers,['Item','Appliance Type','Type','Product Type','Appliance']);
  const descI=headerIndex(headers,['Description','Desc','Product Description','Item Description']);
  const msrpI=headerIndex(headers,['MSRP','Retail','Retail Price','List Price']);
  const costI=headerIndex(headers,['YOUR COST','Your Cost','Cost','Unit Cost','Dealer Cost']);
  if(modelI<0)throw new Error('I could not identify a model-number column in this manifest.');

  const units=[],issues=[];
  const startRow=layout.detectedBy==='pattern'?(layout.dataStart??headerRow+1):headerRow+1;
  if(layout.detectedBy==='pattern')issues.push('Model-number column was detected automatically from visible model values.');
  for(let r=startRow;r<rows.length;r++){
    const row=rows[r]||[];
    const model=normalizeModel(row[modelI]);
    if(!model){
      if(row.some(v=>String(v??'').trim()))issues.push(`Row ${r+1}: missing model number`);
      continue;
    }
    const brand=brandI>=0?String(row[brandI]??'').trim():'';
    const rawCategory=categoryI>=0?String(row[categoryI]??'').trim():'';
    const rawItem=itemI>=0?String(row[itemI]??'').trim():'';
    const categoryLooksLikeCondition=/^(?:new|used|scratch(?:\s*(?:&|and)\s*)?dent)(?:\s+appliances?)?$/i.test(rawCategory);
    const item=(rawCategory&&!categoryLooksLikeCondition?rawCategory:rawItem).trim();
    const description=descI>=0?String(row[descI]??'').trim():'';
    const msrp=msrpI>=0?parseMoney(row[msrpI]):null;
    const cost=costI>=0?parseMoney(row[costI]):null;
    units.push({
      unitId:`PRI-${String(units.length+1).padStart(6,'0')}`,
      sourceRow:r+1,model,brand:brand||'',item:item||'Appliance',condition:'new',description:description||'',
      msrp,cost,retail:null,premier:null,photos:{front:false,tag:false,damage:false}
    });
  }
  if(!units.length)throw new Error('No rows with model numbers were found.');
  return{
    shipmentName:file.name.replace(/\.(xlsx|xls|csv)$/i,''),
    sourceFilename:file.name,importedAt:new Date().toISOString(),issues,units,
    enrichment:{},websiteDrafts:{},lookupVersion:LOOKUP_VERSION
  };
}

const manifestFile=document.getElementById('manifestFile');
const processManifest=document.getElementById('processManifest');
manifestFile.onchange=()=>{
  selectedManifest=manifestFile.files[0]||null;
  document.getElementById('fileName').textContent=selectedManifest?`Selected: ${selectedManifest.name}`:'';
  processManifest.style.display=selectedManifest?'block':'none';
  document.getElementById('importMessage').style.display='none';
};
processManifest.onclick=async()=>{
  if(!selectedManifest)return;
  const message=document.getElementById('importMessage');
  processManifest.disabled=true;processManifest.textContent='Processing…';
  try{
    clearSessionPhotos();
    state=await readManifest(selectedManifest);
    // A newly imported file must never reuse sync identity from any prior
    // shipment/browser state.
    delete state.manifestId;
    delete state.sharedRevision;
    delete state.sharedEverSynced;
    delete state.savedAt;
    state.createdAt=new Date().toISOString();
    save();priceIndex=0;unitIndex=0;
    show('home');toast(`${state.units.length} appliances imported`);
    researchAllModels(false);
  }catch(err){
    message.textContent=err.message||'Could not read this manifest.';
    message.style.display='block';
  }finally{
    processManifest.disabled=false;processManifest.textContent='Process Shipment';
  }
};

function renderReview(){
  const gs=groups();
  document.getElementById('reviewShipmentName').textContent=state.shipmentName;
  document.getElementById('unitTotal').textContent=state.units.length;
  document.getElementById('uniqueTotal').textContent=gs.length;
  document.getElementById('errorTotal').textContent=state.issues.length;
  document.getElementById('reviewMsrp').textContent=money(totalMsrp());
  const list=document.getElementById('itemList');list.innerHTML='';
  gs.forEach(g=>{
    const el=document.createElement('div');el.className='item';
    el.innerHTML=`<div><div class="model">${escapeHtml(g.model)}</div><div class="desc">${escapeHtml(g.item)}${g.description?`<br>${escapeHtml(g.description)}`:''}</div><div class="money-meta"><span>MSRP ${money(g.msrp)}</span><span class="private">Internal cost ${money(g.cost)}</span></div><div style="margin-top:9px"><span class="tag">${g.qty} unit${g.qty>1?'s':''}</span></div></div><div class="badge">Rows ${g.sourceRows.join(', ')}</div>`;
    list.appendChild(el);
  });
  window.premierRuntime?.emit('render:review:after',{groups:gs});
}

async function enrichModel(g,force=false){
  const existing=state.enrichment?.[g.model];
  if(existing&&!force&&['found','review','not_found'].includes(existing.status))return existing;
  state.enrichment[g.model]={status:'searching'};save();
  try{
    const response=await fetch('/api/enrich',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({model:g.model,hint:[g.item,g.description].filter(Boolean).join(' ')})
    });
    if(!response.ok)throw new Error(`Lookup failed (${response.status})`);
    const result=await response.json();
    state.enrichment[g.model]=result;
  }catch(err){
    state.enrichment[g.model]={
      status:'error',model:g.model,error:err.message,
      description:g.description||'',specs:{},confidence:'low'
    };
  }
  save();
  if(currentScreen==='catalog')renderCatalog();
  return state.enrichment[g.model];
}
async function researchAllModels(force=true){
  if(!state||researchRunning)return;
  researchRunning=true;updateStats();
  // Assign the shipment id now so the comparison below is stable even if the
  // first save happens inside the loop.
  const manifestId=(typeof manifestIdentity==='function'?manifestIdentity(state):state.manifestId)||'';
  const sameShipment=()=>Boolean(state?.units?.length)&&(state.manifestId||'')===manifestId;
  let completed=false;
  try{
    const gs=groups();
    let cursor=0;
    async function worker(workerIndex){
      // Stagger the first requests so three workers don't hit search providers
      // in the exact same millisecond.
      if(workerIndex)await new Promise(resolve=>setTimeout(resolve,workerIndex*180));
      // Stop quietly if the shipment was replaced, archived, or cleared while
      // research was running; a new import starts its own research.
      while(cursor<gs.length&&sameShipment()){
        const i=cursor++;
        await enrichModel(gs[i],force);
        if(sameShipment())updateStats();
      }
    }
    const workerCount=Math.min(3,gs.length);
    await Promise.all(Array.from({length:workerCount},(_,i)=>worker(i)));
    completed=sameShipment();
  }catch(error){
    console.warn('Model research stopped early',error);
  }finally{
    // Never leave researchRunning stuck: it blocks auto-research for the next
    // import and disables Close & Complete.
    researchRunning=false;
    updateStats();
  }
  if(!completed)return;
  if(currentScreen==='catalog')renderCatalog();
  toast('Model research finished');
}
document.getElementById('researchAll').onclick=()=>researchAllModels(true);

function listingData(g){
  const e=state.enrichment?.[g.model]||{};
  const first=state.units[g.indexes[0]];
  const title=e.title||g.description||`${g.item} ${g.model}`;
  const description=e.description||g.description||`Model ${g.model}`;
  const specs=e.specs&&typeof e.specs==='object'?e.specs:{};
  return{title,description,specs,brand:e.brand||'',source_url:e.source_url||'',confidence:e.confidence||'unknown',status:e.status||'pending',retail:first.retail??g.msrp,premier:first.premier,qty:g.qty};
}
function renderCatalog(){
  const gs=groups(),wrap=document.getElementById('catalogList');wrap.innerHTML='';
  const finished=gs.filter(g=>['found','review','not_found','error'].includes(state.enrichment?.[g.model]?.status)).length;
  document.getElementById('catalogProgress').textContent=`${finished} of ${gs.length} researched`;
  gs.forEach(g=>{
    const data=listingData(g),e=state.enrichment?.[g.model]||{status:'pending'};
    const card=document.createElement('div');card.className='catalog-card';
    let badgeClass=e.status==='found'?'good':e.status==='searching'?'work':e.status==='review'?'good':'bad';
    let badgeText=e.status==='found'?'Verified match':e.status==='searching'?'Searching…':e.status==='review'?'Verified · limited details':e.status==='error'?'Lookup error':e.status==='not_found'?'Not found':'Waiting';
    const specs=Object.entries(data.specs).slice(0,10);
    card.innerHTML=`<div class="catalog-top"><div><div class="catalog-title">${escapeHtml(data.title)}</div><div class="catalog-model">${escapeHtml(g.model)} · ${escapeHtml(data.brand||g.item)} · ${g.qty} unit${g.qty>1?'s':''}</div></div><span class="status-pill ${badgeClass}">${badgeText}</span></div>
      <div class="catalog-desc">${escapeHtml(data.description)}</div>
      ${specs.length?`<div class="specs">${specs.map(([k,v])=>`<div class="spec"><b>${escapeHtml(k)}</b><span>${escapeHtml(String(v))}</span></div>`).join('')}</div>`:'<div class="hint">No verified specs found yet.</div>'}
      <div class="source-line">${data.source_url?`Source: ${escapeHtml(data.source_url)}`:'No source confirmed'}${e.error?`<br>Lookup note: ${escapeHtml(e.error)}`:''}${e.diagnostic?`<br>Search: ${escapeHtml(e.diagnostic)}`:''}</div>
      <div class="catalog-actions"><button class="btn secondary retry" data-model="${escapeHtml(g.model)}">Research Again</button><button class="btn secondary preview-one" data-model="${escapeHtml(g.model)}">Customer Preview</button></div>`;
    wrap.appendChild(card);
  });
  wrap.querySelectorAll('.retry').forEach(b=>b.onclick=()=>{const g=gs.find(x=>x.model===b.dataset.model);if(g)enrichModel(g,true);});
  wrap.querySelectorAll('.preview-one').forEach(b=>b.onclick=()=>{renderCustomerPreview(b.dataset.model);show('customer');});
}
document.getElementById('createWebsiteDrafts').onclick=async()=>{
  const gs=groups();let created=0;let liveConfigured=false;
  for(const g of gs){
    const data=listingData(g);
    if(!['found','review'].includes(data.status))continue;
    try{
      const response=await fetch('/api/woo',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({
          model:g.model,brand:data.brand||g.brand||'',item:g.item||'',condition:state.units[g.indexes[0]]?.condition||'new',title:data.title,
          description:data.description,features:data.features||[],specs:data.specs,
          source_url:data.source_url||'',confidence:data.confidence||'',
          image_url:data.image_url||'',images:data.images||[],
          quantity:g.qty,regular_price:data.retail,sale_price:data.premier
        })
      });
      const result=await response.json();
      state.websiteDrafts[g.model]=result;
      liveConfigured=liveConfigured||Boolean(result.live);
      created++;
    }catch(err){
      state.websiteDrafts[g.model]={demo:true,status:'draft',error:err.message};
      created++;
    }
  }
  save();renderCatalog();renderCustomerPreview();
  toast(liveConfigured?`${created} WooCommerce drafts created`:`${created} demo website drafts prepared`);
  show('customer');
};

function renderPrice(){
  const gs=groups(),card=document.getElementById('priceCard'),done=document.getElementById('priceDone');
  if(priceIndex>=gs.length){
    card.style.display='none';done.style.display='block';updateStats();
    window.premierRuntime?.emit('render:price:after',{groups:gs,done:true,index:priceIndex});
    return;
  }
  card.style.display='block';done.style.display='none';
  const g=gs[priceIndex],u=state.units[g.indexes[0]],data=listingData(g);
  document.getElementById('priceCount').textContent=`${priceIndex+1} of ${gs.length}`;
  document.getElementById('pricedCount').textContent=`${gs.filter(x=>state.units[x.indexes[0]].premier!=null).length} priced`;
  document.getElementById('priceProgress').style.width=`${(priceIndex/gs.length)*100}%`;
  document.getElementById('priceTitle').textContent=data.title;
  document.getElementById('priceModel').textContent=g.model;
  document.getElementById('sameNote').textContent=(g.qty>1?`${g.qty} physical units share this model. `:'1 physical unit. ')+`Manifest MSRP: ${money(g.msrp)} · Internal cost: ${money(g.cost)}`;
  document.getElementById('retail').value=u.retail??g.msrp??'';
  document.getElementById('retailHint').textContent=u.retail!=null?'Saved retail price':g.msrp!=null?'✓ Filled from manifest MSRP — edit if needed':'No MSRP found — enter retail price';
  document.getElementById('premier').value=u.premier??'';
  document.getElementById('prevPrice').disabled=priceIndex===0;
  document.getElementById('nextPrice').textContent=priceIndex===gs.length-1?'Save & Finish':'Save & Next';
  window.premierRuntime?.emit('render:price:after',{groups:gs,done:false,index:priceIndex,group:g,unit:u});
}
document.getElementById('nextPrice').onclick=()=>{
  const g=groups()[priceIndex];
  const retail=document.getElementById('retail').value.trim(),premier=document.getElementById('premier').value.trim();
  g.indexes.forEach(i=>{state.units[i].retail=retail===''?null:Number(retail);state.units[i].premier=premier===''?null:Number(premier);});
  save();priceIndex++;renderPrice();
};
document.getElementById('prevPrice').onclick=()=>{if(priceIndex>0){priceIndex--;renderPrice();}};

function photoKey(unitId,kind){return `${unitId}:${kind}`;}
function getPhoto(unitId,kind){return sessionPhotos.get(photoKey(unitId,kind));}
function setPhoto(unitId,kind,record){
  const key=photoKey(unitId,kind),old=sessionPhotos.get(key);
  if(old)revokePhoto(old);sessionPhotos.set(key,record);
}
function revokePhoto(record){
  if(!record)return;
  ['originalUrl','processedUrl'].forEach(k=>{if(record[k])URL.revokeObjectURL(record[k]);});
}
function clearSessionPhotos(){for(const r of sessionPhotos.values())revokePhoto(r);sessionPhotos.clear();}
function renderUnit(){
  const u=state.units[unitIndex],same=state.units.filter(x=>x.model===u.model),idx=same.findIndex(x=>x.unitId===u.unitId)+1;
  document.getElementById('unitModel').textContent=u.model;
  document.getElementById('unitId').textContent=u.unitId;
  document.getElementById('unitCount').textContent=`Unit ${idx} of ${same.length}`;
  document.getElementById('unitDesc').textContent=`${u.item}${u.description?' · '+u.description:''}`;
  document.getElementById('prevUnit').disabled=unitIndex===0;
  renderPhotoStatus();renderPhotoPreviews();
  window.premierRuntime?.emit('render:unit:after',{unit:u,index:unitIndex});
}
function renderPhotoStatus(){
  const u=state.units[unitIndex];
  for(const [kind,id] of [['front','frontStatus'],['tag','tagStatus'],['damage','damageStatus']]){
    const yes=u.photos[kind],el=document.getElementById(id);
    el.textContent=yes?'✓ Added':kind==='damage'?'Optional':'Not added';el.className='photo-status'+(yes?' done':'');
  }
  window.premierRuntime?.emit('render:photo-status:after',{unit:u,index:unitIndex});
}
function renderPhotoPreviews(){
  const u=state.units[unitIndex];
  for(const [kind,id] of [['front','frontPreview'],['tag','tagPreview'],['damage','damagePreview']])renderPhotoPreview(kind,id,u);
}
function renderPhotoPreview(kind,id,u){
  const wrap=document.getElementById(id),r=getPhoto(u.unitId,kind);
  if(r&&kind==='front'){
    wrap.innerHTML=`<div class="photo-compare"><div class="photo-pane"><span>Original</span><img src="${r.originalUrl}"></div><div class="photo-pane"><span>Listing preview</span><img src="${r.processedUrl}"></div></div><div class="photo-note">Background removed locally · placeholder blue ${PLACEHOLDER_BLUE}</div><button class="btn remove-photo" data-kind="front">Remove Photo</button>`;
  }else if(r){
    wrap.innerHTML=`<img src="${r.originalUrl}"><button class="btn remove-photo" data-kind="${kind}">Remove Photo</button>`;
  }else if(u.photos[kind]){
    wrap.innerHTML=`<div class="photo-note">Photo was marked added before this page reloaded. Demo image files are not permanently stored yet.</div><button class="btn remove-photo" data-kind="${kind}">Remove Photo</button>`;
  }else wrap.innerHTML='';
  wrap.querySelector('.remove-photo')?.addEventListener('click',()=>removePhoto(kind));
}
async function removePhoto(kind,index=0){
  const u=state.units[unitIndex],key=photoKey(u.unitId,kind),r=sessionPhotos.get(key);
  revokePhoto(r);sessionPhotos.delete(key);u.photos[kind]=false;save({reason:'photo-remove'});
  document.getElementById(kind==='front'?'frontPhoto':kind==='tag'?'tagPhoto':'damagePhoto').value='';
  renderPhotoStatus();renderPhotoPreviews();
  await window.premierRuntime?.emitAsync('photo:removed',{unit:u,kind,index});
  toast('Photo removed');
}
async function loadBackgroundRemoval(){
  if(!bgRemovalModulePromise)bgRemovalModulePromise=import('https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.7.0/+esm');
  return bgRemovalModulePromise;
}
async function blobToDrawable(blob){
  if('createImageBitmap' in window)return await createImageBitmap(blob);
  const url=URL.createObjectURL(blob);
  try{
    return await new Promise((resolve,reject)=>{
      const img=new Image();
      img.onload=()=>resolve(img);
      img.onerror=reject;
      img.src=url;
    });
  }finally{
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
}
async function blueCompositeBlob(transparentBlob){
  const drawable=await blobToDrawable(transparentBlob);
  const width=drawable.width||drawable.naturalWidth;
  const height=drawable.height||drawable.naturalHeight;
  const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext('2d');ctx.fillStyle=PLACEHOLDER_BLUE;ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(drawable,0,0);
  return await new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('Could not create listing image')),'image/jpeg',0.94));
}
async function handleFrontPhoto(file){
  const u=state.units[unitIndex],status=document.getElementById('frontStatus');
  status.textContent='Processing…';status.className='photo-status work';
  const originalUrl=URL.createObjectURL(file);
  try{
    const mod=await loadBackgroundRemoval(),removeBackground=mod.default||mod.removeBackground;
    if(typeof removeBackground!=='function')throw new Error('Background remover did not load');
    const transparent=await removeBackground(file);
    const blue=await blueCompositeBlob(transparent);
    setPhoto(u.unitId,'front',{originalUrl,processedUrl:URL.createObjectURL(blue)});
    u.photos.front=true;save({reason:'photo-change'});renderPhotoStatus();renderPhotoPreviews();
    await window.premierRuntime?.emitAsync('photo:changed',{unit:u,kind:'front',file});
  }catch(err){
    console.warn('Main photo processing failed',err);
    URL.revokeObjectURL(originalUrl);u.photos.front=false;save();renderPhotoStatus();
    toast('Background removal failed — try again while online');
  }
}
async function handleSimplePhoto(kind,file){
  const u=state.units[unitIndex];
  setPhoto(u.unitId,kind,{originalUrl:URL.createObjectURL(file)});
  u.photos[kind]=true;save({reason:'photo-change'});renderPhotoStatus();renderPhotoPreviews();
  await window.premierRuntime?.emitAsync('photo:changed',{unit:u,kind,file});
}
document.getElementById('frontPhoto').onchange=e=>{const f=e.target.files[0];if(f)handleFrontPhoto(f);};
document.getElementById('tagPhoto').onchange=e=>{const f=e.target.files[0];if(f)handleSimplePhoto('tag',f);};
document.getElementById('damagePhoto').onchange=e=>{const f=e.target.files[0];if(f)handleSimplePhoto('damage',f);};
document.getElementById('prevUnit').onclick=()=>{if(unitIndex>0){unitIndex--;renderUnit();}};
document.getElementById('nextUnit').onclick=()=>{
  const u=state.units[unitIndex];
  if(!u.photos.front||!u.photos.tag){toast('Add the main photo and model / serial tag first');return;}
  if(unitIndex<state.units.length-1){unitIndex++;renderUnit();toast('Saved. Next appliance.');}else toast('All appliances complete');
};

function renderCustomerPreview(onlyModel=null){
  const grid=document.getElementById('customerGrid');grid.innerHTML='';
  const gs=groups().filter(g=>!onlyModel||g.model===onlyModel);
  gs.forEach(g=>{
    const data=listingData(g),first=state.units[g.indexes[0]],photo=getPhoto(first.unitId,'front');
    const specs=Object.entries(data.specs).slice(0,5);
    const card=document.createElement('article');card.className='customer-card';
    card.innerHTML=`<div class="customer-image">${photo?.processedUrl?`<img src="${photo.processedUrl}" alt="">`:'Photo will appear here'}</div><div class="customer-body"><h3>${escapeHtml(data.title)}</h3><div class="catalog-model">${escapeHtml(g.model)}</div>${data.premier!=null?`<div><span class="customer-msrp">${money(data.retail)}</span><div class="customer-price">${money(data.premier)}</div></div>`:`<div class="customer-price">${money(data.retail)}</div>`}<div class="customer-specs">${specs.map(([k,v])=>`<div><strong>${escapeHtml(k)}:</strong> ${escapeHtml(String(v))}</div>`).join('')}</div><p class="catalog-desc">${escapeHtml(data.description)}</p></div>`;
    grid.appendChild(card);
  });
}

document.getElementById('newManifest').onclick=()=>{
  if(confirm('Clear this demo shipment and upload a different manifest?')){
    clearSessionPhotos();localStorage.removeItem(STORE_KEY);state=null;selectedManifest=null;
    manifestFile.value='';document.getElementById('fileName').textContent='';processManifest.style.display='none';
    priceIndex=0;unitIndex=0;updateStats();show('landing');toast('Ready for a new manifest');
  }
};

function escapeHtml(value){
  return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

updateStats();
show('landing');
// Do not auto-research restored browser state at startup. Shared persistence
// loads after this file and may replace the local snapshot with the server
// revision. New imports/manual items explicitly start research themselves.
