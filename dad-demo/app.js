const STORE_KEY='premier-dad-demo-v3';
const PLACEHOLDER_BLUE='#2F6FA6';

let state=loadState();
let screen='landing';
let priceIndex=0;
let unitIndex=0;
let selectedManifest=null;
const sessionPhotos=new Map();
let bgRemovalModulePromise=null;

function loadState(){
  try{
    const s=JSON.parse(localStorage.getItem(STORE_KEY));
    if(s?.units?.length&&s?.shipmentName)return s;
  }catch{}
  return null;
}
function save(){
  if(state)localStorage.setItem(STORE_KEY,JSON.stringify(state));
  updateStats();
}
function money(v){
  return v==null||v===''?'—':new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2}).format(Number(v));
}
function normalizeHeader(v){return String(v??'').trim().toLowerCase().replace(/\s+/g,' ');}
function normalizeModel(v){return String(v??'').trim().toUpperCase().replace(/\s+/g,'');}
function parseMoney(v){
  if(v==null||v==='')return null;
  if(typeof v==='number'&&Number.isFinite(v))return v;
  const n=Number(String(v).replace(/[$,\s]/g,''));
  return Number.isFinite(n)?n:null;
}
function headerIndex(headers,aliases){
  const h=headers.map(normalizeHeader);
  for(const alias of aliases){
    const i=h.indexOf(normalizeHeader(alias));
    if(i>=0)return i;
  }
  return -1;
}
function findHeaderRow(rows){
  const limit=Math.min(rows.length,12);
  for(let i=0;i<limit;i++){
    const normalized=(rows[i]||[]).map(normalizeHeader);
    if(normalized.some(v=>['model#','model','model number','model_number'].includes(v)))return i;
  }
  return 0;
}
function totalMsrp(){return state?.units?.reduce((s,u)=>s+(Number(u.msrp)||0),0)||0;}
function groups(){
  if(!state)return [];
  const map=new Map();
  state.units.forEach((u,i)=>{
    if(!map.has(u.model))map.set(u.model,{model:u.model,item:u.item,description:u.description,msrp:u.msrp,cost:u.cost,qty:0,indexes:[],sourceRows:[]});
    const g=map.get(u.model);
    g.qty++;g.indexes.push(i);g.sourceRows.push(u.sourceRow);
  });
  return [...map.values()];
}
function toast(msg){
  const t=document.getElementById('toast');
  t.textContent=msg;
  t.classList.add('show');
  setTimeout(()=>t.classList.remove('show'),1900);
}
function show(id){
  if(['home','review','prices','photos','mason'].includes(id)&&!state?.units?.length)id='upload';
  screen=id;
  document.querySelectorAll('.screen').forEach(x=>x.classList.toggle('active',x.id===id));
  window.scrollTo({top:0,behavior:'smooth'});
  if(id==='review')renderReview();
  if(id==='prices'){priceIndex=0;renderPrice();}
  if(id==='photos'){unitIndex=Math.min(unitIndex,Math.max(0,state.units.length-1));renderUnit();}
  if(id==='mason')renderMason();
  if(id==='landing')updateLanding();
}
document.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>show(b.dataset.go));

function updateLanding(){
  const card=document.getElementById('continueCard');
  if(!state?.units?.length){
    card.style.display='none';
    return;
  }
  card.style.display='block';
  document.getElementById('continueShipmentName').textContent=state.shipmentName;
  document.getElementById('continueMeta').textContent=`${state.units.length} appliances · ${groups().length} models · ${money(totalMsrp())} MSRP`;
}
document.getElementById('continueShipment').onclick=()=>show('home');

function updateStats(){
  const reset=document.getElementById('resetDemo');
  reset.style.display=state?.units?.length?'inline-flex':'none';
  updateLanding();
  if(!state?.units?.length)return;
  const gs=groups();
  const pricedUnits=state.units.filter(u=>u.premier!=null).length;
  const need=gs.filter(g=>state.units[g.indexes[0]].premier==null).length;
  document.getElementById('sIncoming').textContent=state.units.length;
  document.getElementById('sPrices').textContent=need;
  document.getElementById('sReady').textContent=pricedUnits;
  document.getElementById('homeMsrp').textContent=money(totalMsrp());
  document.getElementById('homeShipmentName').textContent=state.shipmentName;
  document.getElementById('homeMeta').textContent=`${state.units.length} appliances · ${gs.length} models · saved in this browser`;
}

async function readManifest(file){
  const ext=file.name.toLowerCase().split('.').pop();
  if(!['xlsx','xls','csv'].includes(ext))throw new Error('Please choose an Excel or CSV manifest.');
  const buffer=await file.arrayBuffer();
  const workbook=XLSX.read(buffer,{type:'array',cellDates:false});
  if(!workbook.SheetNames.length)throw new Error('This workbook has no worksheets.');
  const sheet=workbook.Sheets[workbook.SheetNames[0]];
  const rows=XLSX.utils.sheet_to_json(sheet,{header:1,defval:'',raw:true});
  if(rows.length<2)throw new Error('I could not find inventory rows in this manifest.');

  const headerRow=findHeaderRow(rows);
  const headers=rows[headerRow].map(v=>String(v??'').trim());
  const modelI=headerIndex(headers,['Model#','Model','Model Number','model_number']);
  const itemI=headerIndex(headers,['Item','Category','Type']);
  const descI=headerIndex(headers,['Description','Desc']);
  const msrpI=headerIndex(headers,['MSRP','Retail','Retail Price']);
  const costI=headerIndex(headers,['YOUR COST','Your Cost','Cost','Unit Cost']);
  if(modelI<0)throw new Error('I could not find a Model# column.');

  const units=[];
  const issues=[];
  for(let r=headerRow+1;r<rows.length;r++){
    const row=rows[r]||[];
    const model=normalizeModel(row[modelI]);
    if(!model){
      if(row.some(v=>String(v??'').trim()))issues.push(`Row ${r+1}: missing model number`);
      continue;
    }
    const item=itemI>=0?String(row[itemI]??'').trim():'';
    const description=descI>=0?String(row[descI]??'').trim():'';
    const msrp=msrpI>=0?parseMoney(row[msrpI]):null;
    const cost=costI>=0?parseMoney(row[costI]):null;
    if(!item)issues.push(`Row ${r+1}: missing item/category`);
    if(!description)issues.push(`Row ${r+1}: missing description`);
    if(msrpI>=0&&msrp==null)issues.push(`Row ${r+1}: invalid MSRP`);
    if(costI>=0&&cost==null)issues.push(`Row ${r+1}: invalid cost`);
    units.push({
      unitId:`PRI-${String(units.length+1).padStart(6,'0')}`,
      sourceRow:r+1,
      model,
      item:item||'Unknown',
      description:description||item||'Unknown',
      msrp,cost,
      retail:null,premier:null,
      photos:{front:false,tag:false,damage:false}
    });
  }
  if(!units.length)throw new Error('No appliance rows with model numbers were found.');

  return {
    shipmentName:file.name.replace(/\.(xlsx|xls|csv)$/i,''),
    sourceFilename:file.name,
    importedAt:new Date().toISOString(),
    issues,
    units,
    drafts:{}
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
  processManifest.disabled=true;
  processManifest.textContent='Processing…';
  const message=document.getElementById('importMessage');
  try{
    const parsed=await readManifest(selectedManifest);
    clearSessionPhotos();
    state=parsed;
    localStorage.setItem(STORE_KEY,JSON.stringify(state));
    priceIndex=0;unitIndex=0;
    updateStats();
    toast(`${state.units.length} appliances imported`);
    show('home');
  }catch(err){
    message.textContent=err.message||'Could not read this manifest.';
    message.style.display='block';
  }finally{
    processManifest.disabled=false;
    processManifest.textContent='Process Shipment';
  }
};

function renderReview(){
  if(!state)return;
  const gs=groups();
  document.getElementById('reviewShipmentName').textContent=state.shipmentName;
  document.getElementById('unitTotal').textContent=state.units.length;
  document.getElementById('uniqueTotal').textContent=gs.length;
  document.getElementById('errorTotal').textContent=state.issues.length;
  document.getElementById('reviewMsrp').textContent=money(totalMsrp());
  const list=document.getElementById('itemList');
  list.innerHTML='';
  gs.forEach(g=>{
    const el=document.createElement('div');
    el.className='item';
    el.innerHTML=`<div><div class="model">${g.model}</div><div class="desc">${g.item}<br>${g.description}</div><div class="money-meta"><span>MSRP ${money(g.msrp)}</span><span class="private">Internal cost ${money(g.cost)}</span></div><div style="margin-top:9px"><span class="tag">${g.qty} unit${g.qty>1?'s':''}</span></div></div><div class="badge">Rows ${g.sourceRows.join(', ')}</div>`;
    list.appendChild(el);
  });
}

function renderPrice(){
  if(!state)return;
  const gs=groups(),card=document.getElementById('priceCard'),done=document.getElementById('priceDone');
  if(priceIndex>=gs.length){card.style.display='none';done.style.display='block';updateStats();return;}
  card.style.display='block';done.style.display='none';
  const g=gs[priceIndex],u=state.units[g.indexes[0]];
  document.getElementById('priceCount').textContent=`${priceIndex+1} of ${gs.length}`;
  document.getElementById('pricedCount').textContent=`${gs.filter(x=>state.units[x.indexes[0]].premier!=null).length} priced`;
  document.getElementById('priceProgress').style.width=`${(priceIndex/gs.length)*100}%`;
  document.getElementById('priceTitle').textContent=g.description;
  document.getElementById('priceModel').textContent=g.model;
  document.getElementById('sameNote').textContent=(g.qty>1?`${g.qty} physical units share this model. `:'1 physical unit. ')+`Manifest MSRP: ${money(g.msrp)} · Internal cost: ${money(g.cost)}`;
  document.getElementById('retail').value=u.retail??g.msrp??'';
  document.getElementById('retailHint').textContent=u.retail!=null?'Saved retail price':(g.msrp!=null?'✓ Filled from manifest MSRP — edit if needed':'No MSRP found — enter retail price');
  document.getElementById('premier').value=u.premier??'';
  document.getElementById('prevPrice').disabled=priceIndex===0;
  document.getElementById('nextPrice').textContent=priceIndex===gs.length-1?'Save & Finish':'Save & Next';
}
document.getElementById('nextPrice').onclick=()=>{
  const gs=groups(),g=gs[priceIndex];
  const r=document.getElementById('retail').value.trim(),p=document.getElementById('premier').value.trim();
  g.indexes.forEach(i=>{state.units[i].retail=r===''?null:Number(r);state.units[i].premier=p===''?null:Number(p);});
  save();priceIndex++;renderPrice();
};
document.getElementById('prevPrice').onclick=()=>{if(priceIndex>0){priceIndex--;renderPrice();}};

function photoKey(unitId,kind){return `${unitId}:${kind}`;}
function revokePhotoRecord(record){
  if(!record)return;
  ['originalUrl','processedUrl'].forEach(k=>{if(record[k])URL.revokeObjectURL(record[k]);});
}
function clearSessionPhotos(){
  for(const record of sessionPhotos.values())revokePhotoRecord(record);
  sessionPhotos.clear();
}
function getPhotoRecord(unitId,kind){return sessionPhotos.get(photoKey(unitId,kind));}
function setPhotoRecord(unitId,kind,record){
  const key=photoKey(unitId,kind);
  revokePhotoRecord(sessionPhotos.get(key));
  sessionPhotos.set(key,record);
}

function renderUnit(){
  if(!state?.units?.length)return;
  const u=state.units[unitIndex],same=state.units.filter(x=>x.model===u.model),idx=same.findIndex(x=>x.unitId===u.unitId)+1;
  document.getElementById('unitModel').textContent=u.model;
  document.getElementById('unitId').textContent=u.unitId;
  document.getElementById('unitCount').textContent=`Unit ${idx} of ${same.length}`;
  document.getElementById('unitDesc').textContent=`${u.item} · ${u.description}`;
  document.getElementById('prevUnit').disabled=unitIndex===0;
  renderPhotoStatus();
  renderAllPhotoPreviews();
}
function renderPhotoStatus(){
  const u=state.units[unitIndex];
  [['front','frontStatus'],['tag','tagStatus'],['damage','damageStatus']].forEach(([k,id])=>{
    const e=document.getElementById(id),yes=u.photos[k];
    e.textContent=yes?'✓ Added':(k==='damage'?'Optional':'Not added');
    e.className='photo-status'+(yes?' done':'');
  });
}
function renderAllPhotoPreviews(){
  const u=state.units[unitIndex];
  renderPhotoPreview('front','frontPreview',u);
  renderPhotoPreview('tag','tagPreview',u);
  renderPhotoPreview('damage','damagePreview',u);
}
function renderPhotoPreview(kind,previewId,u){
  const preview=document.getElementById(previewId);
  const record=getPhotoRecord(u.unitId,kind);
  if(record){
    if(kind==='front'){
      preview.innerHTML=`<div class="photo-compare">
        <div><span>Original</span><img src="${record.originalUrl}" alt="Original appliance photo"></div>
        <div><span>Listing preview</span><img src="${record.processedUrl}" alt="Appliance on blue background"></div>
      </div>
      <div class="photo-note">Background removed on this device · temporary blue ${PLACEHOLDER_BLUE}</div>
      <button class="btn remove-photo" data-kind="front">Remove Photo</button>`;
    }else{
      preview.innerHTML=`<img src="${record.originalUrl}" alt="Selected ${kind} photo">
      <button class="btn remove-photo" data-kind="${kind}">Remove Photo</button>`;
    }
  }else if(u.photos[kind]){
    preview.innerHTML=`<div class="photo-note">This photo was marked added before the page reloaded. The test does not permanently store image files yet.</div>
    <button class="btn remove-photo" data-kind="${kind}">Remove Photo</button>`;
  }else{
    preview.innerHTML='';
  }
}

async function loadBackgroundRemoval(){
  if(!bgRemovalModulePromise){
    bgRemovalModulePromise=import('https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.7.0/+esm');
  }
  return bgRemovalModulePromise;
}
async function blobToDrawable(blob){
  if('createImageBitmap' in window)return await createImageBitmap(blob);
  const url=URL.createObjectURL(blob);
  try{
    const img=await new Promise((resolve,reject)=>{
      const el=new Image();
      el.onload=()=>resolve(el);
      el.onerror=reject;
      el.src=url;
    });
    return img;
  }finally{
    URL.revokeObjectURL(url);
  }
}
async function addBlueBackground(foregroundBlob){
  const drawable=await blobToDrawable(foregroundBlob);
  const canvas=document.createElement('canvas');
  canvas.width=drawable.width||drawable.naturalWidth;
  canvas.height=drawable.height||drawable.naturalHeight;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle=PLACEHOLDER_BLUE;
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(drawable,0,0,canvas.width,canvas.height);
  if(drawable.close)drawable.close();
  return await new Promise((resolve,reject)=>{
    canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('Could not create blue-background image.')),'image/jpeg',0.94);
  });
}

async function processFrontPhoto(file){
  const u=state.units[unitIndex];
  const preview=document.getElementById('frontPreview');
  const status=document.getElementById('frontStatus');
  const targetUnitId=u.unitId;
  const originalUrl=URL.createObjectURL(file);

  u.photos.front=false;
  save();
  status.textContent='Processing…';
  status.className='photo-status work';
  preview.innerHTML=`<div class="processing-card"><div class="spinner"></div><strong>Removing background…</strong><span>The first photo can take longer while the AI model downloads.</span><img src="${originalUrl}" alt="Original appliance photo"></div>`;

  try{
    const mod=await loadBackgroundRemoval();
    const removeBackground=mod.default||mod.removeBackground;
    if(typeof removeBackground!=='function')throw new Error('Background-removal module did not load.');

    const foregroundBlob=await removeBackground(file,{
      model:'isnet_fp16',
      output:{format:'image/png',quality:0.9,type:'foreground'},
      progress:(key,current,total)=>{
        if(state?.units?.[unitIndex]?.unitId!==targetUnitId)return;
        const pct=total?Math.round((current/total)*100):null;
        status.textContent=pct?`Processing ${pct}%`:'Processing…';
      }
    });
    const blueBlob=await addBlueBackground(foregroundBlob);
    const processedUrl=URL.createObjectURL(blueBlob);

    setPhotoRecord(targetUnitId,'front',{originalUrl,processedUrl});
    const current=state.units.find(x=>x.unitId===targetUnitId);
    if(current)current.photos.front=true;
    save();
    if(state.units[unitIndex].unitId===targetUnitId){
      renderPhotoStatus();
      renderPhotoPreview('front','frontPreview',state.units[unitIndex]);
    }
    toast('Main photo ready on blue background');
  }catch(err){
    console.error(err);
    URL.revokeObjectURL(originalUrl);
    const current=state.units.find(x=>x.unitId===targetUnitId);
    if(current)current.photos.front=false;
    save();
    if(state.units[unitIndex].unitId===targetUnitId){
      status.textContent='Try again';
      status.className='photo-status error';
      preview.innerHTML=`<div class="photo-error"><strong>Background removal did not finish.</strong><span>${err?.message||'Please try another photo or retry while online.'}</span></div>`;
    }
  }
}

function basicPhotoHandler(kind,inputId,previewId){
  document.getElementById(inputId).onchange=e=>{
    const file=e.target.files[0];
    if(!file)return;
    const u=state.units[unitIndex];
    const url=URL.createObjectURL(file);
    setPhotoRecord(u.unitId,kind,{originalUrl:url});
    u.photos[kind]=true;
    save();
    renderPhotoStatus();
    renderPhotoPreview(kind,previewId,u);
  };
}
document.getElementById('frontPhoto').onchange=e=>{
  const file=e.target.files[0];
  if(file)processFrontPhoto(file);
};
basicPhotoHandler('tag','tagPhoto','tagPreview');
basicPhotoHandler('damage','damagePhoto','damagePreview');

document.getElementById('photos').addEventListener('click',e=>{
  const button=e.target.closest('.remove-photo');
  if(!button||!state?.units?.length)return;
  const kind=button.dataset.kind;
  const u=state.units[unitIndex];
  const key=photoKey(u.unitId,kind);
  revokePhotoRecord(sessionPhotos.get(key));
  sessionPhotos.delete(key);
  u.photos[kind]=false;
  const input=document.getElementById(`${kind}Photo`);
  if(input)input.value='';
  save();
  renderPhotoStatus();
  renderPhotoPreview(kind,`${kind}Preview`,u);
  toast('Photo removed');
});

document.getElementById('prevUnit').onclick=()=>{
  if(unitIndex>0){unitIndex--;renderUnit();}
};
document.getElementById('nextUnit').onclick=()=>{
  const u=state.units[unitIndex];
  if(!u.photos.front||!u.photos.tag){
    toast('Add the main photo and model / serial tag first');
    return;
  }
  if(unitIndex<state.units.length-1){
    unitIndex++;
    renderUnit();
    toast('Saved. Next appliance.');
  }else toast('All appliances complete');
};

function renderMason(){
  const wrap=document.getElementById('masonList');
  wrap.innerHTML='';
  groups().forEach(g=>{
    const us=g.indexes.map(i=>state.units[i]);
    const priced=us[0].premier!=null;
    const photoCount=us.filter(u=>u.photos.front&&u.photos.tag).length;
    const drafted=state.drafts[g.model];
    const el=document.createElement('div');
    el.className='reviewcard';
    el.innerHTML=`<div class="model">${g.model}</div><div class="desc">${g.item} · ${g.qty} unit${g.qty>1?'s':''}</div><div class="checks"><div class="check good">✓ Manifest data</div><div class="check ${priced?'good':'warn'}">${priced?'✓ Premier price saved':'⚠ Premier price needed'}</div><div class="check ${photoCount===g.qty?'good':'warn'}">${photoCount} of ${g.qty} units have required photos</div></div><button class="btn secondary wide draft" data-model="${g.model}" style="margin-top:12px" ${!priced?'disabled':''}>${drafted?'Draft created ✓':'Create WooCommerce Draft'}</button>`;
    wrap.appendChild(el);
  });
  wrap.querySelectorAll('.draft').forEach(b=>b.onclick=()=>{
    state.drafts[b.dataset.model]=true;
    save();
    b.textContent='Draft created ✓';
    toast('Demo only — nothing was sent to WooCommerce');
  });
}

document.getElementById('resetDemo').onclick=()=>{
  if(confirm('Clear this test shipment and upload a different manifest?')){
    clearSessionPhotos();
    state=null;
    selectedManifest=null;
    localStorage.removeItem(STORE_KEY);
    manifestFile.value='';
    document.getElementById('fileName').textContent='';
    processManifest.style.display='none';
    priceIndex=0;
    unitIndex=0;
    document.getElementById('resetDemo').style.display='none';
    toast('Ready for a new manifest');
    show('landing');
  }
};

updateStats();
show('landing');
