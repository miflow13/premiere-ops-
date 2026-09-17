let activeShipmentId=null;
let inventory=[];
let serverUnits=[];
let prices={};
let priceIndex=0;
const unitRecords=[];
let currentUnitIndex=0;
let mason=false;

const f=document.getElementById('manifestFile');
const chip=document.getElementById('fileChip');
const processBtn=document.getElementById('processBtn');
const spinner=document.getElementById('spinner');

async function api(path,options={}){
  const response=await fetch(path,options);
  if(!response.ok){
    let message=`Request failed (${response.status})`;
    try{
      const body=await response.json();
      message=body.detail||message;
    }catch{}
    throw new Error(message);
  }
  return await response.json();
}

function toast(message){
  const t=document.getElementById('toast');
  t.textContent=message;
  t.classList.add('show');
  setTimeout(()=>t.classList.remove('show'),1900);
}

function money(value){
  return value===null||value===undefined||value===''?'—':
    new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2}).format(Number(value));
}

function hasShipment(){
  return Boolean(activeShipmentId && inventory.length && serverUnits.length);
}

function show(id){
  if(['photos','prices','mason','review'].includes(id) && !hasShipment()){
    toast('Import a shipment first');
    id='upload';
  }
  document.querySelectorAll('.screen').forEach(x=>x.classList.toggle('active',x.id===id));
  window.scrollTo({top:0,behavior:'smooth'});
  if(id==='review')renderItems();
  if(id==='prices'){priceIndex=0;renderPrice();}
  if(id==='photos'){rebuildUnits();renderActiveUnit();}
  if(id==='mason')renderMason();
}

document.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>show(b.dataset.go));

function updateHome(){
  const total=serverUnits.length;
  const modelsNeedPrice=inventory.filter(x=>x.premier===null||x.premier===undefined).length;
  const pricedUnits=serverUnits.filter(x=>x.premier!==null&&x.premier!==undefined).length;
  document.getElementById('sIncoming').textContent=total;
  document.getElementById('sPrices').textContent=modelsNeedPrice;
  document.getElementById('sReady').textContent=pricedUnits;

  const card=document.getElementById('activeShipmentCard');
  if(!activeShipmentId){
    card.style.display='none';
    return;
  }
  card.style.display='block';
  const currentName=document.getElementById('shipmentName').textContent||'Saved shipment';
  document.getElementById('activeShipmentName').textContent=currentName;
  document.getElementById('activeShipmentMeta').textContent=
    `${serverUnits.length} appliances · ${inventory.length} models · saved in database`;
}

document.getElementById('resumeShipment').onclick=()=>show('review');

function applyShipment(data){
  activeShipmentId=data.shipment.id;
  inventory=data.models.map(x=>({...x}));
  serverUnits=data.units.map(x=>({...x}));
  prices={};
  inventory.forEach(x=>{
    if(x.retail!==null||x.premier!==null){
      prices[x.model]={retail:x.retail??'',premier:x.premier??''};
    }
  });
  document.getElementById('shipmentName').textContent=data.shipment.shipment_code;
  rebuildUnits();
  renderItems();
  updateHome();
}

async function loadLatestShipment(){
  try{
    const shipments=await api('/api/shipments');
    if(shipments.length){
      const detail=await api(`/api/shipments/${shipments[0].id}`);
      applyShipment(detail);
    }else{
      updateHome();
    }
  }catch(err){
    console.error(err);
    toast('Premier Intake database is not available');
  }
}

f.onchange=()=>{
  if(!f.files[0])return;
  chip.textContent='Selected: '+f.files[0].name;
  chip.classList.add('show');
  processBtn.disabled=false;
};

function showImportError(message){
  const el=document.getElementById('importError');
  el.textContent=message;
  el.style.display='block';
}
function clearImportError(){
  document.getElementById('importError').style.display='none';
}

processBtn.onclick=async()=>{
  clearImportError();
  const file=f.files[0];
  if(!file)return;
  spinner.classList.add('show');
  processBtn.disabled=true;
  const data=new FormData();
  data.append('file',file);

  try{
    const result=await api('/api/shipments/import',{method:'POST',body:data});
    applyShipment(result);
    toast(result.duplicate
      ? 'This exact manifest was already imported — opening saved shipment'
      : `${result.report.rowCount} units · ${result.report.uniqueModels} models saved`);
    show('review');
  }catch(err){
    console.error(err);
    showImportError(err.message||'Could not import this manifest.');
  }finally{
    spinner.classList.remove('show');
    processBtn.disabled=false;
  }
};

function renderItems(){
  const list=document.getElementById('itemList');
  list.innerHTML='';
  let units=0,warn=0;

  inventory.forEach(x=>{
    units+=x.qty;
    if(x.status==='warn')warn++;
    const el=document.createElement('div');
    el.className='item';
    const conflict=x.conflicts?.length
      ? `<span class="tag warn">⚠ Conflicting ${[...new Set(x.conflicts)].join(', ')}</span>`
      : '';
    el.innerHTML=`<div>
      <div class="model">${x.model}</div>
      <div class="desc">${x.type}<br>${x.desc}</div>
      <div class="money-meta">
        <span>MSRP ${money(x.msrp)}</span>
        <span class="private">Internal cost ${money(x.cost)}</span>
      </div>
      <div class="tags">
        <span class="tag qty">${x.qty} unit${x.qty>1?'s':''}</span>
        <span class="tag ${x.status}">${x.status==='good'?'✓ Parsed':'⚠ Needs review'}</span>
        ${conflict}
      </div>
    </div><div class="badge">Rows ${x.sourceRows?.join(', ')||'—'}</div>`;
    list.appendChild(el);
  });

  document.getElementById('unitTotal').textContent=units;
  document.getElementById('uniqueTotal').textContent=inventory.length;
  document.getElementById('reviewTotal').textContent=warn;
  updateHome();
}

function renderPrice(){
  if(!inventory.length){
    document.getElementById('priceCard').style.display='none';
    return;
  }
  if(priceIndex>=inventory.length){
    document.getElementById('priceCard').style.display='none';
    document.getElementById('priceDone').style.display='block';
    updateHome();
    return;
  }

  document.getElementById('priceCard').style.display='block';
  document.getElementById('priceDone').style.display='none';
  const x=inventory[priceIndex];
  const pricedModels=inventory.filter(m=>m.premier!==null&&m.premier!==undefined).length;

  document.getElementById('priceCount').textContent=`${priceIndex+1} of ${inventory.length}`;
  document.getElementById('pricedCount').textContent=`${pricedModels} priced`;
  document.getElementById('priceProgress').style.width=`${(priceIndex/inventory.length)*100}%`;
  document.getElementById('priceTitle').textContent=x.desc.split(' - ').slice(0,2).join(' - ')||x.type;
  document.getElementById('priceModel').textContent=x.model;
  document.getElementById('sameNote').textContent=
    (x.qty>1
      ? `${x.qty} units share this model. These prices will be saved to all ${x.qty} units unless a unit is overridden later. `
      : '1 unit of this model. ')
    + `Manifest MSRP: ${money(x.msrp)} · Internal cost: ${money(x.cost)}`;

  const retailInput=document.getElementById('retail');
  const retailLabel=retailInput.closest('.field')?.querySelector('label');
  if(retailLabel)retailLabel.textContent='Retail / MSRP';

  let retailHint=document.getElementById('retailSourceHint');
  if(!retailHint){
    retailHint=document.createElement('div');
    retailHint.id='retailSourceHint';
    retailHint.style.cssText='margin-top:6px;font-size:11px;color:var(--muted);font-weight:700';
    retailInput.closest('.money')?.insertAdjacentElement('afterend',retailHint);
  }

  if(x.retail!==null&&x.retail!==undefined){
    retailInput.value=x.retail;
    retailHint.textContent='Saved retail price';
  }else if(x.msrp!==null&&x.msrp!==undefined){
    retailInput.value=x.msrp;
    retailHint.textContent='✓ Filled from manifest MSRP — edit if needed';
  }else{
    retailInput.value='';
    retailHint.textContent='No MSRP on manifest — enter retail price';
  }

  // Premier price is intentionally never inferred from cost or MSRP.
  document.getElementById('premier').value=x.premier??'';
  document.getElementById('prevPrice').disabled=priceIndex===0;
  document.getElementById('nextPrice').textContent=priceIndex===inventory.length-1?'Save & Finish':'Save & Next';
}

document.getElementById('nextPrice').onclick=async()=>{
  const x=inventory[priceIndex];
  const retailRaw=document.getElementById('retail').value.trim();
  const premierRaw=document.getElementById('premier').value.trim();
  const button=document.getElementById('nextPrice');
  button.disabled=true;

  try{
    const result=await api(`/api/shipments/${activeShipmentId}/models/${encodeURIComponent(x.model)}/pricing`,{
      method:'PATCH',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
        retail:retailRaw===''?null:Number(retailRaw),
        premier:premierRaw===''?null:Number(premierRaw)
      })
    });

    x.retail=result.retail;
    x.premier=result.premier;
    prices[x.model]={retail:result.retail??'',premier:result.premier??''};

    serverUnits.forEach(u=>{
      if(u.model===x.model){
        u.retail=result.retail;
        u.premier=result.premier;
      }
    });

    priceIndex++;
    renderPrice();
    updateHome();
  }catch(err){
    console.error(err);
    toast(err.message||'Could not save pricing');
  }finally{
    button.disabled=false;
  }
};

document.getElementById('prevPrice').onclick=()=>{
  if(priceIndex>0){
    priceIndex--;
    renderPrice();
  }
};

function rebuildUnits(){
  unitRecords.length=0;
  if(!serverUnits.length)return;

  const duplicateTotals={};
  serverUnits.forEach(u=>duplicateTotals[u.model]=(duplicateTotals[u.model]||0)+1);
  const duplicateSeen={};

  serverUnits.forEach(row=>{
    duplicateSeen[row.model]=(duplicateSeen[row.model]||0)+1;
    unitRecords.push({
      unitId:row.unit_id,
      model:row.model,
      type:row.type,
      desc:row.desc,
      msrp:row.msrp,
      cost:row.cost,
      retail:row.retail,
      premier:row.premier,
      sourceRow:row.source_row,
      status:row.status,
      condition:row.condition,
      serialNumber:row.serial_number,
      duplicateIndex:duplicateSeen[row.model],
      duplicateTotal:duplicateTotals[row.model],
      photos:{front:null,tag:null,damage:null}
    });
  });

  if(currentUnitIndex>=unitRecords.length)currentUnitIndex=0;
}

function currentUnit(){
  return unitRecords[currentUnitIndex];
}

function renderActiveUnit(){
  if(!unitRecords.length){
    document.getElementById('unitModel').textContent='No shipment loaded';
    document.getElementById('unitId').textContent='';
    document.getElementById('unitCount').textContent='';
    document.getElementById('unitDescription').textContent='Import a shipment first.';
    return;
  }
  const u=currentUnit();
  document.getElementById('unitModel').textContent=u.model;
  document.getElementById('unitId').textContent=u.unitId;
  document.getElementById('unitCount').textContent=`Unit ${u.duplicateIndex} of ${u.duplicateTotal}`;
  document.getElementById('unitDescription').textContent=`${u.type} · ${u.desc}`;
  renderUnitPhotoState();
}

function setPhotoStatus(kind,text,state){
  const el=document.getElementById(kind+'Status');
  el.textContent=text;
  el.className='photo-task-status'+(state?' '+state:'');
}

function renderUnitPhotoState(){
  if(!unitRecords.length)return;
  const p=currentUnit().photos;
  setPhotoStatus('front',p.front?'✓ Ready':'Not added',p.front?'done':'');
  setPhotoStatus('tag',p.tag?'✓ Ready':'Not added',p.tag?'done':'');
  setPhotoStatus('damage',p.damage?'✓ Added':'Optional',p.damage?'done':'');
}

function jumpToUnit(index){
  if(index<0||index>=unitRecords.length)return;
  currentUnitIndex=index;
  renderActiveUnit();
  window.scrollTo({top:0,behavior:'smooth'});
}

function findUnitIndex(query){
  const q=(query||'').trim().toLowerCase();
  return unitRecords.findIndex(u=>u.unitId.toLowerCase()===q||u.model.toLowerCase()===q);
}

document.querySelectorAll('[data-unit-mode]').forEach(btn=>{
  btn.onclick=()=>{
    document.querySelectorAll('[data-unit-mode]').forEach(x=>x.classList.remove('active'));
    btn.classList.add('active');
    const mode=btn.dataset.unitMode;
    document.getElementById('scanBox').classList.toggle('show',mode==='scan');
    document.getElementById('findBox').classList.toggle('show',mode==='find');
    if(mode==='continue')renderActiveUnit();
  };
});

document.getElementById('matchScan').onclick=()=>{
  const i=findUnitIndex(document.getElementById('scanCode').value);
  if(i<0){toast('Unit not found');return;}
  jumpToUnit(i);
  toast(`Matched ${unitRecords[i].unitId}`);
};

const findInput=document.getElementById('findUnitInput');
findInput.oninput=()=>{
  const q=findInput.value.trim().toLowerCase();
  const wrap=document.getElementById('unitSearchResults');
  if(!q){wrap.innerHTML='';return;}

  const matches=unitRecords
    .filter(u=>u.model.toLowerCase().includes(q)||u.unitId.toLowerCase().includes(q))
    .slice(0,8);

  wrap.innerHTML=matches.map(u=>`
    <button data-pick-unit="${u.unitId}">
      <strong>${u.model}</strong>
      <span>${u.unitId} · Unit ${u.duplicateIndex} of ${u.duplicateTotal}</span>
    </button>`).join('');

  wrap.querySelectorAll('[data-pick-unit]').forEach(b=>{
    b.onclick=()=>{
      const i=unitRecords.findIndex(u=>u.unitId===b.dataset.pickUnit);
      jumpToUnit(i);
      document.querySelectorAll('[data-unit-mode]').forEach(x=>x.classList.remove('active'));
      document.querySelector('[data-unit-mode="continue"]').classList.add('active');
      document.getElementById('findBox').classList.remove('show');
    };
  });
};

async function createWhiteBackgroundBlob(transparentBlob){
  const bitmap=await createImageBitmap(transparentBlob);
  const canvas=document.createElement('canvas');
  canvas.width=bitmap.width;
  canvas.height=bitmap.height;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#fff';
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(bitmap,0,0);
  return await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.94));
}

let bgRemovalModulePromise=null;
function loadBgRemoval(){
  if(!bgRemovalModulePromise){
    bgRemovalModulePromise=import('https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.7.0/+esm');
  }
  return bgRemovalModulePromise;
}

async function processUnitPhoto(kind,file){
  const u=currentUnit();
  const preview=document.getElementById(kind+'Preview');
  preview.innerHTML='';
  setPhotoStatus(kind,'Processing…','work');

  const originalUrl=URL.createObjectURL(file);
  const card=document.createElement('div');
  card.className='photo-card';
  card.innerHTML=`<div class="photo-card-top">
    <div class="photo-name">${file.name}</div>
    <span class="photo-status work">${kind==='tag'?'Saving label…':'Removing background…'}</span>
  </div>
  <div class="photo-compare">
    <div class="photo-pane"><div class="photo-label">Original</div><div class="photo-preview"><img src="${originalUrl}" alt="Original"></div></div>
    <div class="photo-pane"><div class="photo-label">${kind==='tag'?'Stored tag':'Processed'}</div><div class="photo-preview ${kind==='tag'?'':'checker'} processed-pane"><div class="photo-placeholder"><div class="processing-dot"></div><div style="margin-top:8px">Working…</div></div></div></div>
  </div>`;
  preview.appendChild(card);

  try{
    let result;
    if(kind==='tag'){
      result={unit_id:u.unitId,model:u.model,photo_type:'serial_tag',original_url:originalUrl,transparent_url:null,white_url:null};
    }else{
      const mod=await loadBgRemoval();
      const removeBackground=mod.default||mod.removeBackground;
      if(typeof removeBackground!=='function')throw new Error('Background-removal module did not load.');
      const transparentBlob=await removeBackground(file);
      const whiteBlob=await createWhiteBackgroundBlob(transparentBlob);
      result={
        unit_id:u.unitId,
        model:u.model,
        photo_type:kind,
        original_url:originalUrl,
        transparent_url:URL.createObjectURL(transparentBlob),
        white_url:URL.createObjectURL(whiteBlob)
      };
    }

    u.photos[kind]=result;
    const pane=card.querySelector('.processed-pane');
    pane.innerHTML='';
    const img=document.createElement('img');
    img.src=kind==='tag'?result.original_url:result.transparent_url;
    img.alt='Processed';
    pane.appendChild(img);

    const st=card.querySelector('.photo-status');
    st.textContent=kind==='tag'?'✓ Tag saved':'✓ Background removed';
    st.className='photo-status good';
    setPhotoStatus(kind,'✓ Ready','done');
  }catch(err){
    console.error(err);
    card.querySelector('.photo-status').textContent='Could not process';
    card.querySelector('.photo-status').className='photo-status bad';
    card.querySelector('.processed-pane').innerHTML='<div class="photo-placeholder">Background removal could not load on this device. The original photo is still safe. Try again while online.</div>';
    setPhotoStatus(kind,'Try again','');
  }
}

document.getElementById('frontPhoto').onchange=e=>{const file=e.target.files[0];if(file)processUnitPhoto('front',file);};
document.getElementById('tagPhoto').onchange=e=>{const file=e.target.files[0];if(file)processUnitPhoto('tag',file);};
document.getElementById('damagePhoto').onchange=e=>{const file=e.target.files[0];if(file)processUnitPhoto('damage',file);};

document.getElementById('previousUnit').onclick=()=>{if(currentUnitIndex>0)jumpToUnit(currentUnitIndex-1);};
document.getElementById('nextUnit').onclick=()=>{
  const u=currentUnit();
  if(!u)return;
  if(!u.photos.front||!u.photos.tag){
    toast('Add the front photo and model/serial tag first');
    return;
  }
  if(currentUnitIndex<unitRecords.length-1){
    jumpToUnit(currentUnitIndex+1);
    toast('Saved. Moving to next unit.');
  }else{
    toast('All units complete');
  }
};

document.getElementById('copyUnitId').onclick=async()=>{
  const u=currentUnit();
  if(!u)return;
  try{await navigator.clipboard.writeText(u.unitId);toast('Unit ID copied');}
  catch{toast(u.unitId);}
};

async function makeQrDataUrl(text){
  const mod=await import('https://cdn.jsdelivr.net/npm/qrcode@1.5.4/+esm');
  const toDataURL=mod.toDataURL||mod.default?.toDataURL;
  return await toDataURL(text,{width:360,margin:2,errorCorrectionLevel:'M'});
}

document.getElementById('showLabel').onclick=async()=>{
  const u=currentUnit();
  if(!u)return;
  const modal=document.getElementById('labelModal');
  document.getElementById('labelTitle').textContent=u.unitId;
  document.getElementById('labelSubtitle').textContent=`${u.model} · Unit ${u.duplicateIndex} of ${u.duplicateTotal}`;
  modal.classList.add('show');

  const img=document.getElementById('labelImage');
  img.removeAttribute('src');

  try{
    const dataUrl=await makeQrDataUrl(u.unitId);
    img.src=dataUrl;
    const open=document.getElementById('openLabel');
    open.href=dataUrl;
    open.download=`${u.unitId}-${u.model}-label.png`;
    open.textContent='Download Label';
  }catch(err){
    console.error(err);
    toast('Could not create QR label while offline.');
  }
};

document.getElementById('closeLabel').onclick=()=>document.getElementById('labelModal').classList.remove('show');
document.getElementById('labelModal').onclick=e=>{
  if(e.target.id==='labelModal')e.currentTarget.classList.remove('show');
};

let qrStream=null;
let qrScanTimer=null;

async function stopQrCamera(){
  if(qrScanTimer){clearInterval(qrScanTimer);qrScanTimer=null;}
  if(qrStream){qrStream.getTracks().forEach(t=>t.stop());qrStream=null;}
  const video=document.getElementById('qrVideo');
  video.pause();
  video.srcObject=null;
  video.style.display='none';
  document.getElementById('startQrCamera').textContent='📷 Scan with Camera';
}

document.getElementById('startQrCamera').onclick=async()=>{
  if(qrStream){await stopQrCamera();return;}
  if(!('BarcodeDetector' in window)){
    toast('Camera QR scan is not supported here — enter the unit ID instead.');
    return;
  }

  try{
    const detector=new BarcodeDetector({formats:['qr_code']});
    qrStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}}});
    const video=document.getElementById('qrVideo');
    video.srcObject=qrStream;
    video.style.display='block';
    await video.play();
    document.getElementById('startQrCamera').textContent='Stop Camera';

    qrScanTimer=setInterval(async()=>{
      try{
        const codes=await detector.detect(video);
        if(codes.length){
          const value=codes[0].rawValue.trim();
          document.getElementById('scanCode').value=value;
          const i=findUnitIndex(value);
          if(i>=0){
            jumpToUnit(i);
            toast(`Matched ${value}`);
            await stopQrCamera();
          }
        }
      }catch{}
    },500);
  }catch(err){
    console.error(err);
    toast('Camera permission was not available.');
    await stopQrCamera();
  }
};

function renderMason(){
  const wrap=document.getElementById('masonList');
  wrap.innerHTML='';

  inventory.slice(0,8).forEach(x=>{
    const p=x.premier!==null&&x.premier!==undefined;
    const units=unitRecords.filter(u=>u.model===x.model);
    const photoReady=units.some(u=>u.photos.front&&u.photos.tag);
    const el=document.createElement('div');
    el.className='reviewcard';
    el.innerHTML=`<div class="model">${x.model}</div>
      <div class="desc">${x.type}</div>
      <div class="checks">
        <div class="check good">✓ Manifest data saved</div>
        <div class="check ${p?'good':'warn'}">${p?'✓ Pricing saved':'⚠ Pricing needed'}</div>
        <div class="check ${photoReady?'good':'warn'}">${photoReady?'✓ Unit photos attached':'⚠ Unit photos needed'}</div>
        <div class="check good">✓ Draft-only safety rule</div>
      </div>
      <button class="btn secondary wide draftBtn" style="margin-top:12px" ${p?'':'disabled'}>Create WooCommerce Draft</button>`;
    wrap.appendChild(el);
  });

  document.querySelectorAll('.draftBtn').forEach(b=>b.onclick=()=>{
    b.textContent='Draft created ✓';
    b.disabled=true;
    toast('Prototype draft created — nothing was sent to the live store.');
  });
}

document.getElementById('roleBtn').onclick=()=>{
  mason=!mason;
  document.getElementById('roleBtn').textContent=mason?'Mason view':'Dad view';
  toast(mason?'Mason review mode':'Dad intake mode');
};

window.addEventListener('DOMContentLoaded',async()=>{
  await loadLatestShipment();
  renderItems();
  renderActiveUnit();
});