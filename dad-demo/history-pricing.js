const MANIFEST_HISTORY_KEY='premier-manifest-history-v1';

function manifestHistory(){
  try{return JSON.parse(localStorage.getItem(MANIFEST_HISTORY_KEY))||[];}catch{return[];}
}
function writeManifestHistory(items){localStorage.setItem(MANIFEST_HISTORY_KEY,JSON.stringify(items.slice(0,50)));}
function ensureManifestId(){
  if(!state)return null;
  if(!state.manifestId)state.manifestId=(crypto.randomUUID?crypto.randomUUID():`manifest-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  return state.manifestId;
}
function stateSnapshot(statusOverride=null){
  if(!state)return null;
  ensureManifestId();
  const snap=JSON.parse(JSON.stringify(state));
  snap.savedAt=new Date().toISOString();
  snap.historyStatus=statusOverride||snap.historyStatus||(snap.workflow?.completedAt?'Completed':'In Progress');
  return snap;
}
function saveToHistory(statusOverride=null){
  if(!state?.units?.length)return;
  const snap=stateSnapshot(statusOverride);
  const items=manifestHistory();
  const idx=items.findIndex(x=>x.manifestId===snap.manifestId);
  if(idx>=0)items.splice(idx,1);
  items.unshift(snap);
  writeManifestHistory(items);
}
function restoreFromHistory(id){
  const snap=manifestHistory().find(x=>x.manifestId===id);
  if(!snap)return;
  state=JSON.parse(JSON.stringify(snap));
  state.historyStatus='In Progress';
  localStorage.setItem(STORE_KEY,JSON.stringify(state));
  priceIndex=0;unitIndex=0;
  show('home');
  toast('Manifest restored');
}
function archiveBeforeNewManifest(){
  if(state?.units?.length)saveToHistory(state.workflow?.completedAt?'Completed':'In Progress');
}

const originalSave=save;
save=function(){
  if(state?.units?.length)ensureManifestId();
  originalSave();
  if(state?.workflow?.completedAt)saveToHistory('Completed');
};

function createExtraScreens(){
  const main=document.querySelector('main');if(!main)return;
  if(!document.getElementById('history')){
    const s=document.createElement('section');s.className='screen';s.id='history';s.innerHTML=`<div class="head"><button class="back" data-extra-go="landing">‹</button><div><h2>Manifest History</h2><p>Resume previously saved or completed shipments from this browser.</p></div></div><div id="historyList" class="history-list"></div>`;main.appendChild(s);
  }
  if(!document.getElementById('websitePricing')){
    const s=document.createElement('section');s.className='screen';s.id='websitePricing';s.innerHTML=`<div class="head"><button class="back" data-extra-go="home">‹</button><div><h2>Website Prices</h2><p>Update WooCommerce pricing by model number / SKU from Premier Intake.</p></div></div><div class="note"><strong>Safety:</strong> without WooCommerce credentials this remains a simulation. Once credentials are configured, pressing Update Website Price changes that SKU on WooCommerce.</div><div id="websitePriceList" class="website-price-list"></div>`;main.appendChild(s);
  }
  document.querySelectorAll('[data-extra-go]').forEach(b=>b.onclick=()=>showExtra(b.dataset.extraGo));
}
function showExtra(id){
  if(id==='history'||id==='websitePricing'){
    currentScreen=id;
    document.querySelectorAll('.screen').forEach(el=>el.classList.toggle('active',el.id===id));
    window.scrollTo({top:0,behavior:'smooth'});
    if(id==='history')renderHistory();
    if(id==='websitePricing')renderWebsitePricing();
    return;
  }
  show(id);
}

function addNavigationButtons(){
  const landing=document.getElementById('landing');
  if(landing&&!document.getElementById('manifestHistoryBtn')){
    const btn=document.createElement('button');btn.id='manifestHistoryBtn';btn.className='btn secondary wide';btn.style.marginTop='12px';btn.textContent='🗂 Manifest History';btn.onclick=()=>showExtra('history');landing.appendChild(btn);
  }
  const home=document.getElementById('home');
  const tasks=home?.querySelector('.tasks');
  if(tasks&&!document.getElementById('websitePricingTask')){
    const btn=document.createElement('button');btn.className='task';btn.id='websitePricingTask';btn.innerHTML=`<div class="ico">🏷️</div><div><strong>Website Prices</strong><span>Change live WooCommerce pricing by model / SKU.</span></div><div class="arrow">›</div>`;btn.onclick=()=>showExtra('websitePricing');tasks.appendChild(btn);
  }
  if(home&&!document.getElementById('saveForLaterBtn')){
    const finish=document.getElementById('workflowFinishCard');
    const btn=document.createElement('button');btn.id='saveForLaterBtn';btn.className='btn secondary wide';btn.style.marginTop='12px';btn.textContent='💾 Save & Finish Later';btn.onclick=()=>{saveToHistory('In Progress');localStorage.setItem(STORE_KEY,JSON.stringify(state));toast('Progress saved');setTimeout(()=>show('landing'),250);};
    if(finish)finish.insertAdjacentElement('afterend',btn);else home.appendChild(btn);
  }
}

function renderHistory(){
  const wrap=document.getElementById('historyList');if(!wrap)return;
  const items=manifestHistory();
  if(!items.length){wrap.innerHTML='<div class="card"><strong>No saved manifests yet.</strong><p class="sub" style="margin-top:6px">Use Save & Finish Later, Finish Processing Manifest, or start a new shipment after working on one.</p></div>';return;}
  wrap.innerHTML=items.map(item=>{
    const units=item.units?.length||0;
    const models=new Set((item.units||[]).map(u=>u.model)).size;
    const msrp=(item.units||[]).reduce((sum,u)=>sum+(Number(u.msrp)||0),0);
    const completed=Boolean(item.workflow?.completedAt)||item.historyStatus==='Completed';
    return `<div class="card history-card"><div><div class="eyebrow">${completed?'Completed':'Saved for later'}</div><strong>${escapeHtml(item.shipmentName||item.sourceFilename||'Manifest')}</strong><span>${units} appliances · ${models} models · ${money(msrp)} MSRP</span><small>Saved ${item.savedAt?new Date(item.savedAt).toLocaleString():'previously'}</small></div><button class="btn ${completed?'secondary':'primary'} history-resume" data-id="${escAttr(item.manifestId)}">${completed?'Open':'Resume'}</button></div>`;
  }).join('');
  wrap.querySelectorAll('.history-resume').forEach(b=>b.onclick=()=>restoreFromHistory(b.dataset.id));
}

function websitePriceRow(g){
  const first=state.units[g.indexes[0]],data=listingData(g);
  return `<div class="card website-price-card" data-model="${escAttr(g.model)}"><div class="website-price-head"><div><div class="eyebrow">${escapeHtml(data.brand||g.item)}</div><strong>${escapeHtml(data.title)}</strong><span>Model / SKU ${escapeHtml(g.model)} · ${g.qty} unit${g.qty===1?'':'s'}</span></div><div class="website-sync-status">Not synced this session</div></div><div class="website-price-fields"><label><span>Retail / MSRP</span><div class="money"><i>$</i><input class="wc-regular" inputmode="decimal" value="${first.retail??g.msrp??''}"></div></label><label><span>Premier price</span><div class="money"><i>$</i><input class="wc-sale" inputmode="decimal" value="${first.premier??''}"></div></label></div><button class="btn primary update-website-price">Update Website Price</button></div>`;
}
function renderWebsitePricing(){
  const wrap=document.getElementById('websitePriceList');if(!wrap)return;
  if(!state?.units?.length){wrap.innerHTML='<div class="card">Upload or resume a manifest first.</div>';return;}
  wrap.innerHTML=groups().map(websitePriceRow).join('');
  wrap.querySelectorAll('.update-website-price').forEach(btn=>btn.onclick=async()=>{
    const card=btn.closest('.website-price-card'),model=card.dataset.model,g=groups().find(x=>x.model===model);if(!g)return;
    const regular=card.querySelector('.wc-regular').value.trim(),sale=card.querySelector('.wc-sale').value.trim(),status=card.querySelector('.website-sync-status');
    if(!confirm(`Update website pricing for ${model}?\n\nRetail: ${regular||'blank'}\nPremier: ${sale||'blank'}`))return;
    btn.disabled=true;btn.textContent='Updating…';status.textContent='Contacting WooCommerce…';
    try{
      const response=await fetch('/api/woo_price',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model,regular_price:regular,sale_price:sale})});
      const result=await response.json();
      if(!response.ok)throw new Error(result.error||`Request failed (${response.status})`);
      g.indexes.forEach(i=>{state.units[i].retail=regular===''?null:Number(regular);state.units[i].premier=sale===''?null:Number(sale);});
      state.websitePriceSync=state.websitePriceSync||{};state.websitePriceSync[model]={...result,updatedAt:new Date().toISOString()};save();
      status.textContent=result.live?'✓ WooCommerce updated':'✓ Demo update saved';status.classList.add('ok');toast(result.live?'Website price updated':'Demo price update saved');
    }catch(err){status.textContent=`Error: ${err.message}`;status.classList.remove('ok');toast('Price update failed');}
    finally{btn.disabled=false;btn.textContent='Update Website Price';}
  });
}

const previousNewManifest=document.getElementById('newManifest')?.onclick;
const newManifestBtn=document.getElementById('newManifest');
if(newManifestBtn)newManifestBtn.onclick=()=>{
  if(confirm('Save the current shipment to history and start a new manifest?')){
    archiveBeforeNewManifest();
    clearSessionPhotos();localStorage.removeItem(STORE_KEY);state=null;selectedManifest=null;
    manifestFile.value='';document.getElementById('fileName').textContent='';processManifest.style.display='none';
    priceIndex=0;unitIndex=0;updateStats();show('landing');toast('Current manifest saved to history');
  }
};

const historyCss=document.createElement('style');historyCss.textContent=`
.history-list,.website-price-list{display:grid;gap:12px}.history-card{display:flex;justify-content:space-between;align-items:center;gap:18px}.history-card strong{display:block;font-size:18px;margin:3px 0}.history-card span,.history-card small{display:block;color:var(--muted);font-size:12px;margin-top:3px}.website-price-card{display:grid;gap:14px}.website-price-head{display:flex;justify-content:space-between;gap:14px}.website-price-head strong{display:block;font-size:17px;line-height:1.3;margin:3px 0}.website-price-head span{color:var(--muted);font-size:12px}.website-sync-status{font-size:11px;font-weight:850;color:var(--muted);text-align:right}.website-sync-status.ok{color:var(--good)}.website-price-fields{display:grid;grid-template-columns:1fr 1fr;gap:12px}.website-price-fields label>span{display:block;font-size:11px;font-weight:900;color:#4b5563;margin-bottom:6px}@media(max-width:700px){.history-card,.website-price-head{align-items:stretch;flex-direction:column}.website-price-fields{grid-template-columns:1fr}.website-sync-status{text-align:left}}`;
document.head.appendChild(historyCss);

createExtraScreens();
addNavigationButtons();
if(state?.units?.length)ensureManifestId();
