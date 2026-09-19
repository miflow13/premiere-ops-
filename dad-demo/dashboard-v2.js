const PREMIER_DASHBOARD_V2_VERSION=2;

function dv2Time(value){
  const d=new Date(value||0);if(Number.isNaN(d.getTime()))return '';
  const ms=Date.now()-d.getTime(),m=Math.floor(ms/60000),h=Math.floor(ms/3600000),days=Math.floor(ms/86400000);
  if(m<1)return 'Just now';if(m<60)return m+'m ago';if(h<24)return h+'h ago';if(days<7)return days+'d ago';
  return d.toLocaleDateString(undefined,{month:'short',day:'numeric'});
}
function dv2Glyph(name){
  const icons={
    shipment:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7.5 12 3l8 4.5v9L12 21l-8-4.5v-9Z"/><path d="m4.5 7.7 7.5 4.2 7.5-4.2M12 12v9"/></svg>',
    inventory:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.5h17v12h-17z"/><path d="M2.5 4h19v3.5h-19zM8 11h8"/></svg>',
    history:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.35-5.65L4 8.7"/><path d="M4 4v4.7h4.7M12 7.5V12l3 2"/></svg>',
    plus:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    products:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h14v14H5z"/><path d="M9 5v14M5 10h14"/></svg>',
    sale:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5V11l8.5 8.5L20 12l-8.5-8.5H6a2 2 0 0 0-2 2Z"/><path d="M8 7.5h.01"/></svg>',
    trend:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 17 10 11l4 4 6-8"/><path d="M15 7h5v5"/></svg>',
    value:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v18M16 7.2c-.8-.8-2-1.2-3.6-1.2-2.2 0-3.9 1.1-3.9 2.8 0 4.4 7.5 1.8 7.5 6 0 1.9-1.7 3.2-4.2 3.2-1.8 0-3.3-.5-4.3-1.5"/></svg>',
    arrow:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M14 7l5 5-5 5"/></svg>'
  };
  return icons[name]||'';
}
function dv2Counts(){
  const p=inventoryProducts({status:'publish'}),has=(x,re)=>(x.categories||[]).some(c=>re.test(String(c.name||'')));
  return {newCount:p.filter(x=>has(x,/new appliance/i)).length,scratchCount:p.filter(x=>has(x,/scratch|dent/i)).length,usedCount:p.filter(x=>has(x,/used appliance/i)).length,total:p.length};
}
function dv2Activity(){
  const rows=[];
  inventoryProducts({status:'publish'}).forEach(p=>{const d=typeof opsDate==='function'?opsDate(p.date_created):null;if(!d)return;rows.push({at:d.getTime(),icon:'inventory',title:p.name||'Website product',meta:(p.sku||'No SKU')+' · Added to website',image:p.image||'',go:'inventory:all'});});
  if(typeof opsHistoryRows==='function')opsHistoryRows().forEach(r=>{
    const completed=typeof manifestRowComplete==='function'?manifestRowComplete(r):String(r?.status||'').toLowerCase()==='complete';
    const kind=typeof historyEntryKind==='function'?historyEntryKind(r):(r?.snapshot?.manualEntry||/^manual item$/i.test(String(r?.sourceFilename||''))?'item':'manifest');
    const completedAt=r?.snapshot?.workflow?.completedAt||r?.snapshot?.workflow?.syncedAt||r.savedAt||r.importedAt;
    const d=typeof opsDate==='function'?opsDate(completed?completedAt:(r.savedAt||r.importedAt)):null;if(!d)return;
    const isItem=kind==='item',count=Number(r.units)||0;
    rows.push({
      at:d.getTime(),
      icon:isItem?'plus':'history',
      title:r.shipmentName||(isItem?'Individual Item':'Shipment'),
      meta:isItem?`Individual item · ${r.progress?.label||'Saved'}`:`${count} unit${count===1?'':'s'} · ${completed?'Completed manifest':(r.progress?.label||'Saved')}`,
      completedManifest:kind==='manifest'&&completed,
      manifestId:r.id
    });
  });
  if(typeof diReadPriceAudit==='function')diReadPriceAudit().forEach(r=>{const d=typeof opsDate==='function'?opsDate(r.at):null;if(!d)return;const before=r.beforeSale||r.beforeRegular,after=r.afterSale||r.afterRegular;rows.push({at:d.getTime(),icon:'sale',title:r.name||r.model||'Price changed',meta:(r.model?r.model+' · ':'')+(before?money(before):'—')+' → '+(after?money(after):'—'),go:'inventory:all'});});
  return rows.sort((a,b)=>b.at-a.at).slice(0,6);
}
function dv2Ensure(){
  const screen=document.getElementById('dashboard');if(!screen)return;
  if(!document.getElementById('dv2Dashboard')){
    const w=document.createElement('div');w.id='dv2Dashboard';w.className='dv2-dashboard';
    w.innerHTML=`
      <header class="dv2-head">
        <div>
          <div class="eyebrow">Premier Appliance Solutions</div>
          <h1>Inventory</h1>
          <p>One place to receive appliances, manage listings, and check recent work.</p>
        </div>
        <div class="dv2-head-status" id="dv2HeadStatus"></div>
      </header>
      <section class="dv2-today" id="dv2Today"></section>
      <nav class="dv2-actions" id="dv2Actions" aria-label="Main workflow"></nav>
      <section class="dv2-metrics" id="dv2Metrics"></section>
      <section class="dv2-attention" id="dv2Attention" hidden></section>
      <div class="dv2-lower-grid">
        <section class="dv2-overview" id="dv2Overview"></section>
        <section class="dv2-recent" id="dv2Recent"></section>
      </div>`;
    screen.appendChild(w);
  }
  Array.from(screen.children).forEach(child=>{if(child.id!=='dv2Dashboard')child.classList.add('dv2-legacy');});
}
function dv2Today(){
  const w=document.getElementById('dv2Today');if(!w)return;
  const items=typeof diAttentionItems==='function'?diAttentionItems():[],complete=typeof shipmentIsComplete==='function'&&shipmentIsComplete(),active=Boolean(state?.units?.length)&&!complete,action=typeof diPrimaryAction==='function'?diPrimaryAction():{label:'New Shipment',go:'landing'};
  const total=items.reduce((s,x)=>s+(Number(x.count)||0),0),products=inventoryProducts({status:'publish'}).length,connected=inventoryStoreState?.source==='woocommerce-api';
  let kicker='Ready when you are',title='Start the next shipment',detail='Import the manifest, review the appliances, price them, then publish when everything looks right.';
  if(active){kicker='Current shipment';title=state.shipmentName||'Shipment in progress';detail=total?`${total} thing${total===1?'':'s'} still need attention before this shipment is finished.`:'Everything required so far looks good. Continue where you left off.';}
  else if(complete){kicker='Shipment complete';title=state.shipmentName||'Shipment complete';detail='This shipment is safely in History. Website edits now happen from Website Inventory.';}
  const status=connected?`${products} live product${products===1?'':'s'} · WooCommerce connected`:inventoryStoreState?.source==='public-site'?`${products} live listings · website connected`:'Website data loading';
  w.innerHTML=`
    <div class="dv2-today-copy">
      <div class="dv2-kicker">${escapeHtml(kicker)}</div>
      <strong>${escapeHtml(title)}</strong>
      <p>${escapeHtml(detail)}</p>
      <div class="dv2-status"><span class="${connected?'good':''}">${connected?'✓':'•'}</span>${escapeHtml(status)}</div>
    </div>
    <button class="dv2-primary" data-go="${action.go}"><span>${escapeHtml(action.label)}</span>${dv2Glyph('arrow')}</button>`;
  w.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>show(b.dataset.go));
  const headStatus=document.getElementById('dv2HeadStatus');
  if(headStatus)headStatus.innerHTML='<span class="'+(connected?'online':'')+'"></span>'+(connected?'Connected':'Connecting');
}
function dv2Actions(){
  const w=document.getElementById('dv2Actions');if(!w)return;
  const complete=typeof shipmentIsComplete==='function'&&shipmentIsComplete(),active=Boolean(state?.units?.length)&&!complete;
  const historyRows=typeof loadManifestHistory==='function'?loadManifestHistory():[];
  const rowKind=row=>typeof historyEntryKind==='function'?historyEntryKind(row):(row?.snapshot?.manualEntry||/^manual item$/i.test(String(row?.sourceFilename||''))?'item':'manifest');
  const isComplete=row=>typeof manifestRowComplete==='function'?manifestRowComplete(row):String(row?.status||'').toLowerCase()==='complete';
  const completedManifests=historyRows.filter(row=>rowKind(row)==='manifest'&&isComplete(row)).length;
  const individualItems=historyRows.filter(row=>rowKind(row)==='item').length;
  const historyMeta=completedManifests||individualItems?[completedManifests?`${completedManifests} completed manifest${completedManifests===1?'':'s'}`:null,individualItems?`${individualItems} individual item${individualItems===1?'':'s'}`:null].filter(Boolean).join(' · '):'Saved manifests & individual items';
  const shipmentLabel=active?'Continue Shipment':'New Shipment';
  const shipmentMeta=active?'Pick up where you left off':'Import a manifest and process a delivery';
  w.innerHTML=`
    <div class="dv2-action-stack">
      <button class="dv2-action primary-action" data-go="${active?'home':'landing'}">
        <span class="dv2-action-icon">${dv2Glyph('shipment')}</span>
        <div><strong>${shipmentLabel}</strong><small>${escapeHtml(shipmentMeta)}</small></div>
        <b>${dv2Glyph('arrow')}</b>
      </button>
      <button class="dv2-one-item" data-action="manual-item">${dv2Glyph('plus')}<span>Add one item instead</span></button>
    </div>
    <button class="dv2-action" data-inventory-view="all">
      <span class="dv2-action-icon">${dv2Glyph('inventory')}</span>
      <div><strong>Website Inventory</strong><small>Edit listings, prices, stock, and photos</small></div>
      <b>${dv2Glyph('arrow')}</b>
    </button>
    <button class="dv2-action" data-go="history">
      <span class="dv2-action-icon">${dv2Glyph('history')}${completedManifests?'<i class="dv2-action-check" aria-label="Completed manifests">✓</i>':''}</span>
      <div><strong>History</strong><small>${escapeHtml(historyMeta)}</small></div>
      <b>${dv2Glyph('arrow')}</b>
    </button>`;
  w.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>show(b.dataset.go));
  w.querySelectorAll('[data-inventory-view]').forEach(b=>b.onclick=()=>openInventoryBrowser(b.dataset.inventoryView));
  w.querySelector('[data-action="manual-item"]')?.addEventListener('click',()=>{if(typeof openIndividualItem==='function')openIndividualItem();});
}
function dv2Metric(icon,value,label,note,go,tone=''){
  const attr=go?.startsWith('inventory:')?'data-inventory-view="'+go.split(':')[1]+'"':go?'data-go="'+go+'"':'';
  return '<button class="dv2-metric '+tone+'" '+attr+'><span class="dv2-metric-icon">'+dv2Glyph(icon)+'</span><div><b>'+escapeHtml(label)+'</b><strong>'+escapeHtml(String(value))+'</strong><small>'+escapeHtml(note)+'</small></div></button>';
}
function dv2Metrics(){
  const w=document.getElementById('dv2Metrics');if(!w)return;const m=typeof opsMetrics==='function'?opsMetrics():{onSale:[],publishedThisWeek:[]};
  const products=inventoryProducts({status:'publish'}).length,connected=inventoryStoreState?.source==='woocommerce-api',value=typeof diWebsiteValue==='function'?diWebsiteValue():0;
  w.innerHTML=
    dv2Metric('products',products,'Website products','Current live listings','inventory:all','green')+
    dv2Metric('trend',connected?m.publishedThisWeek.length:'—','Added this week',connected?'Published in the last 7 days':'WooCommerce dates required','inventory:week','blue')+
    dv2Metric('sale',connected?m.onSale.length:'—','On sale',connected?'Listings using a Premier sale price':'WooCommerce pricing required','inventory:all','orange')+
    dv2Metric('value',value?money(value):'—','Website value',connected?'Current prices × tracked quantity':'Visible listing value','inventory:all','violet');
  w.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>show(b.dataset.go));
  w.querySelectorAll('[data-inventory-view]').forEach(b=>b.onclick=()=>openInventoryBrowser(b.dataset.inventoryView));
}
function dv2Overview(){
  const w=document.getElementById('dv2Overview');if(!w)return;const c=dv2Counts(),total=Math.max(c.total,1);
  const seg=[['New',c.newCount,'new','new'],['Scratch & Dent',c.scratchCount,'scratch','scratch'],['Used',c.usedCount,'used','used']];
  w.innerHTML=`
    <div class="dv2-section-head"><div><div class="dv2-kicker">Inventory mix</div><strong>What is online now</strong></div><button class="dv2-link" data-inventory-view="all">View all ${dv2Glyph('arrow')}</button></div>
    <div class="dv2-condition-grid">${seg.map(x=>`<button type="button" data-inventory-view="${x[3]}"><span class="dv2-condition-dot ${x[2]}"></span><strong>${x[1]}</strong><small>${x[0]}</small></button>`).join('')}</div>
    <div class="dv2-condition-bar">${seg.filter(x=>x[1]>0).map(x=>`<i class="${x[2]}" style="width:${Math.max(2,x[1]/total*100)}%" title="${x[0]}: ${x[1]}"></i>`).join('')}</div>
    <p>${c.total} live listing${c.total===1?'':'s'} currently visible.</p>`;
  w.querySelectorAll('[data-inventory-view]').forEach(button=>button.onclick=()=>openInventoryBrowser(button.dataset.inventoryView));
}
function dv2Attention(){
  const w=document.getElementById('dv2Attention');if(!w)return;const items=typeof diAttentionItems==='function'?diAttentionItems():[];
  if(!items.length){w.hidden=true;w.innerHTML='';return;}w.hidden=false;
  w.innerHTML='<div class="dv2-attention-copy"><span>!</span><div><div class="dv2-kicker">Needs attention</div><strong>Finish these before moving on</strong></div></div><div class="dv2-attention-list">'+items.map(x=>'<button data-go="'+x.go+'"><b>'+x.count+'</b><span>'+escapeHtml(x.label)+'</span><i>'+dv2Glyph('arrow')+'</i></button>').join('')+'</div>';
  w.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>show(b.dataset.go));
}
function dv2Recent(){
  const w=document.getElementById('dv2Recent');if(!w)return;const rows=dv2Activity();
  const body=rows.length?rows.map(r=>'<button '+(r.manifestId?'data-manifest="'+escAttr(r.manifestId)+'"':r.go?.startsWith('inventory:')?'data-inventory-view="'+r.go.split(':')[1]+'"':'data-go="'+r.go+'"')+'><span class="dv2-activity-icon">'+(r.image?'<img src="'+escAttr(r.image)+'" alt="">':dv2Glyph(r.icon))+(r.completedManifest?'<i class="dv2-activity-check" aria-label="Completed manifest">✓</i>':'')+'</span><div><strong>'+escapeHtml(r.title)+'</strong><small>'+escapeHtml(r.meta)+'</small></div><time>'+dv2Time(r.at)+'</time></button>').join(''):'<div class="dv2-empty">Activity will appear here as inventory and history change.</div>';
  w.innerHTML='<div class="dv2-section-head"><div><div class="dv2-kicker">Recent activity</div><strong>Latest changes</strong></div><button class="dv2-link" data-go="history">History '+dv2Glyph('arrow')+'</button></div><div class="dv2-activity">'+body+'</div>';
  w.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>show(b.dataset.go));
  w.querySelectorAll('[data-inventory-view]').forEach(b=>b.onclick=()=>openInventoryBrowser(b.dataset.inventoryView));
  w.querySelectorAll('[data-manifest]').forEach(b=>b.onclick=()=>typeof resumeManifest==='function'?resumeManifest(b.dataset.manifest):show('history'));
}
function dv2MobileNav(){
  if(document.getElementById('dv2MobileNav'))return;
  const n=document.createElement('nav');n.id='dv2MobileNav';n.className='dv2-mobile-nav';
  n.innerHTML='<button data-route="dashboard">'+dv2Glyph('products')+'<b>Home</b></button><button data-route="shipment">'+dv2Glyph('shipment')+'<b>Shipment</b></button><button data-route="inventory-browser">'+dv2Glyph('inventory')+'<b>Inventory</b></button><button data-route="history">'+dv2Glyph('history')+'<b>History</b></button>';
  document.body.appendChild(n);
  n.querySelector('[data-route="dashboard"]').onclick=()=>show('dashboard');
  n.querySelector('[data-route="shipment"]').onclick=()=>show(state?.units?.length&&!(typeof shipmentIsComplete==='function'&&shipmentIsComplete())?'home':'landing');
  n.querySelector('[data-route="inventory-browser"]').onclick=()=>openInventoryBrowser('all');
  n.querySelector('[data-route="history"]').onclick=()=>show('history');
}
function dv2Chrome(){
  dv2MobileNav();
  const dash=currentScreen==='dashboard',controls=document.getElementById('persistenceControls'),newBtn=document.getElementById('newManifest');
  document.body.classList.toggle('dv2-dark-dashboard',dash);
  if(controls)controls.classList.toggle('dv2-hide-on-dashboard',dash);
  if(newBtn)newBtn.classList.toggle('dv2-hide-on-dashboard',dash);
  const workflow=['home','catalog','fixes','review','prices','photos','customer','upload','landing'],completed=typeof shipmentIsComplete==='function'&&shipmentIsComplete(),route=currentScreen==='dashboard'?'dashboard':currentScreen==='inventory-browser'?'inventory-browser':currentScreen==='history'?'history':workflow.includes(currentScreen)&&!completed?'shipment':'dashboard';
  document.querySelectorAll('#dv2MobileNav button').forEach(b=>b.classList.toggle('active',b.dataset.route===route));
}
function dv2Render(){dv2Ensure();dv2Today();dv2Actions();dv2Metrics();dv2Overview();dv2Attention();dv2Recent();dv2Chrome();}

window.premierRuntime?.on('render:operations-dashboard:after',()=>dv2Render());
window.premierRuntime?.on('route:after',({to})=>{
  dv2Chrome();
  if(to==='dashboard')setTimeout(dv2Render,0);
});

dv2Ensure();dv2MobileNav();dv2Render();
