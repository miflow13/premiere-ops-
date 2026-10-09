const PREMIER_DASHBOARD_V2_VERSION=1;

function dv2Time(value){
  const d=new Date(value||0);if(Number.isNaN(d.getTime()))return '';
  const ms=Date.now()-d.getTime(),m=Math.floor(ms/60000),h=Math.floor(ms/3600000),days=Math.floor(ms/86400000);
  if(m<1)return 'Just now';if(m<60)return m+'m ago';if(h<24)return h+'h ago';if(days<7)return days+'d ago';
  return d.toLocaleDateString(undefined,{month:'short',day:'numeric'});
}
function dv2Counts(){
  const p=inventoryProducts({status:'publish'}),has=(x,re)=>(x.categories||[]).some(c=>re.test(String(c.name||'')));
  return {newCount:p.filter(x=>has(x,/new appliance/i)).length,scratchCount:p.filter(x=>has(x,/scratch|dent/i)).length,usedCount:p.filter(x=>has(x,/used appliance/i)).length,total:p.length};
}
function dv2Activity(){
  const rows=[];
  inventoryProducts({status:'publish'}).forEach(p=>{const d=typeof opsDate==='function'?opsDate(p.date_created):null;if(!d)return;rows.push({at:d.getTime(),icon:'📦',title:p.name||'Website product',meta:(p.sku||'No model #')+' · Added to website',image:p.image||'',go:'inventory:all'});});
  if(typeof opsHistoryRows==='function')opsHistoryRows().forEach(r=>{
    const completed=typeof manifestRowComplete==='function'?manifestRowComplete(r):String(r?.status||'').toLowerCase()==='complete';
    const kind=typeof historyEntryKind==='function'?historyEntryKind(r):(r?.snapshot?.manualEntry||/^manual item$/i.test(String(r?.sourceFilename||''))?'item':'manifest');
    const completedAt=r?.snapshot?.workflow?.completedAt||r?.snapshot?.workflow?.syncedAt||r.savedAt||r.importedAt;
    const d=typeof opsDate==='function'?opsDate(completed?completedAt:(r.savedAt||r.importedAt)):null;if(!d)return;
    const isItem=kind==='item',count=Number(r.units)||0;
    rows.push({
      at:d.getTime(),
      icon:isItem?'＋':'📄',
      title:r.shipmentName||(isItem?'Individual Item':'Shipment'),
      meta:isItem?`Individual item · ${r.progress?.label||'Saved'}`:`${count} unit${count===1?'':'s'} · ${completed?'Completed shipment':(r.progress?.label||'Saved')}`,
      completedManifest:kind==='manifest'&&completed,
      manifestId:r.id
    });
  });
  if(typeof diReadPriceAudit==='function')diReadPriceAudit().forEach(r=>{const d=typeof opsDate==='function'?opsDate(r.at):null;if(!d)return;const before=r.beforeSale||r.beforeRegular,after=r.afterSale||r.afterRegular;rows.push({at:d.getTime(),icon:'🏷️',title:r.name||r.model||'Price changed',meta:(r.model?r.model+' · ':'')+(before?money(before):'—')+' → '+(after?money(after):'—'),go:'inventory:all'});});
  return rows.sort((a,b)=>b.at-a.at).slice(0,6);
}
function dv2Ensure(){
  const screen=document.getElementById('dashboard');if(!screen)return;
  if(!document.getElementById('dv2Dashboard')){
    const w=document.createElement('div');w.id='dv2Dashboard';w.className='dv2-dashboard';
    w.innerHTML='<div class="dv2-head"><div><div class="eyebrow">Premier Appliance Solutions</div><h1>Inventory Dashboard</h1><p>What needs attention and how inventory is doing.</p></div></div><section class="card dv2-today" id="dv2Today"></section><nav class="dv2-actions" id="dv2Actions"></nav><section class="card dv2-attention" id="dv2Attention" hidden></section><details class="dv2-numbers" id="dv2Numbers"><summary><span>Store numbers</span><small>Listings, value, and what is online</small></summary><section class="dv2-metrics" id="dv2Metrics"></section><section class="card dv2-overview" id="dv2Overview"></section></details><section class="card dv2-recent" id="dv2Recent"></section>';
    screen.appendChild(w);
    // Fewer things on a phone screen at once: the numbers start folded there.
    w.querySelector('#dv2Numbers').open=!window.matchMedia('(max-width:760px)').matches;
  }
  Array.from(screen.children).forEach(child=>{if(child.id!=='dv2Dashboard')child.classList.add('dv2-legacy');});
}
function dv2Today(){
  const w=document.getElementById('dv2Today');if(!w)return;
  const items=typeof diAttentionItems==='function'?diAttentionItems():[],complete=typeof shipmentIsComplete==='function'&&shipmentIsComplete(),active=Boolean(state?.units?.length)&&!complete,action=typeof diPrimaryAction==='function'?diPrimaryAction():{label:'New Shipment',go:'landing'};
  const total=items.reduce((s,x)=>s+(Number(x.count)||0),0),products=inventoryProducts({status:'publish'}).length,connected=inventoryStoreState?.source==='woocommerce-api';
  let title=complete?'Shipment complete':'Everything looks caught up',detail=complete?(state.shipmentName||'Shipment')+' is saved in History. Website changes can be made from Website Inventory.':active?(state.shipmentName||'Current shipment')+' is ready to continue.':'No active shipment needs your attention.';
  if(total){title=total===1?'1 thing needs attention':total+' things need attention';detail=active?(state.shipmentName||'Current shipment')+' has unfinished work.':'There is saved work to review.';}else if(active)title='Shipment is moving along';
  const status=connected?products+' live product'+(products===1?'':'s')+' · website connected':inventoryStoreState?.source==='public-site'?products+' live listings · website connected':'Website data loading';
  const duplicatesFirstTile=['landing','home'].includes(action.go);
  w.innerHTML='<div class="dv2-today-copy"><div class="eyebrow">'+(typeof diGreeting==='function'?diGreeting():'Today')+' 👋</div><strong>'+escapeHtml(title)+'</strong><p>'+escapeHtml(detail)+'</p><div class="dv2-status"><span class="'+(connected?'good':'')+'">'+(connected?'✓':'•')+'</span>'+escapeHtml(status)+'</div></div>'+(duplicatesFirstTile?'':'<button class="btn primary dv2-primary" data-go="'+action.go+'">'+escapeHtml(action.label)+' <span>→</span></button>');
  w.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>show(b.dataset.go));
}
function dv2Actions(){
  const w=document.getElementById('dv2Actions');if(!w)return;const complete=typeof shipmentIsComplete==='function'&&shipmentIsComplete(),active=Boolean(state?.units?.length)&&!complete;
  const historyRows=typeof loadManifestHistory==='function'?loadManifestHistory():[];
  const rowKind=row=>typeof historyEntryKind==='function'?historyEntryKind(row):(row?.snapshot?.manualEntry||/^manual item$/i.test(String(row?.sourceFilename||''))?'item':'manifest');
  const isComplete=row=>typeof manifestRowComplete==='function'?manifestRowComplete(row):Boolean(row?.snapshot?.workflow?.completedAt||row?.snapshot?.workflow?.syncedAt||String(row?.status||'').toLowerCase()==='complete'||String(row?.progress?.label||'').toLowerCase()==='complete');
  const manifests=historyRows.filter(row=>rowKind(row)==='manifest');
  const completedManifests=manifests.filter(isComplete).length;
  const inProgressManifests=manifests.length-completedManifests;
  const individualItems=historyRows.filter(row=>rowKind(row)==='item').length;
  const historyMeta=[
    inProgressManifests?`${inProgressManifests} in progress`:null,
    completedManifests?`${completedManifests} complete`:null,
    individualItems?`${individualItems} individual item${individualItems===1?'':'s'}`:null
  ].filter(Boolean).join(' · ')||'Saved shipments & single items';
  const historyBadge=inProgressManifests?String(inProgressManifests):(completedManifests?'✓':'');
  const items=[
    active?['▶','Continue Shipment','Return to current work','home',1,'go','','']:['📦','New Shipment','Upload the supplier spreadsheet','landing',1,'go','',''],
    ['＋','Add Individual Item','One appliance, no spreadsheet','manual-item',0,'action','',''],
    ['🏷️','Website Inventory','Edit listings, stock, prices & photos','inventory:all',0,'inventory','',''],
    ['🗂️','History',historyMeta,'history',0,'go',historyBadge,'history-action']
  ];
  w.innerHTML=items.map(x=>{
    const attr=x[5]==='action'?'data-action="'+x[3]+'"':x[5]==='inventory'?'data-inventory-view="all"':'data-go="'+x[3]+'"';
    const badge=x[6]?'<i class="dv2-action-check '+(x[6]==='✓'?'':'pending')+'" aria-label="'+(x[6]==='✓'?'Completed shipments':x[6]+' shipment'+(x[6]==='1'?'':'s')+' in progress')+'">'+x[6]+'</i>':'';
    return '<button class="dv2-action '+(x[4]?'primary-action ':'')+(x[7]||'')+'" '+attr+'><span class="dv2-action-icon">'+x[0]+badge+'</span><div><strong>'+x[1]+'</strong><small>'+x[2]+'</small></div><b>›</b></button>';
  }).join('');
  w.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>show(b.dataset.go));
  w.querySelectorAll('[data-inventory-view]').forEach(b=>b.onclick=()=>openInventoryBrowser(b.dataset.inventoryView));
  w.querySelector('[data-action="manual-item"]')?.addEventListener('click',()=>{
    if(typeof openIndividualItem==='function')openIndividualItem();
  });
}
function dv2Metric(icon,value,label,note,go){
  const attr=go?.startsWith('inventory:')?'data-inventory-view="'+go.split(':')[1]+'"':go?'data-go="'+go+'"':'';
  return '<button class="card dv2-metric" '+attr+'><span>'+icon+'</span><div><strong>'+escapeHtml(String(value))+'</strong><b>'+escapeHtml(label)+'</b><small>'+escapeHtml(note)+'</small></div></button>';
}
function dv2Metrics(){
  const w=document.getElementById('dv2Metrics');if(!w)return;const m=typeof opsMetrics==='function'?opsMetrics():{onSale:[],publishedThisWeek:[]};
  const products=inventoryProducts({status:'publish'}).length,connected=inventoryStoreState?.source==='woocommerce-api',value=typeof diWebsiteValue==='function'?diWebsiteValue():0;
  w.innerHTML=dv2Metric('📦',products,'Products','Live website listings','inventory:all')+dv2Metric('💵',value?money(value):'—','Website value',connected?'Current prices × tracked quantities':'Visible listing value','inventory:all')+dv2Metric('🏷️',connected?m.onSale.length:'—','On sale',connected?'Listings with a Premier sale price':'Needs the live website connection','inventory:all')+dv2Metric('✨',connected?m.publishedThisWeek.length:'—','Added this week',connected?'Published in the last 7 days':'Needs the live website connection','inventory:week');
  w.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>show(b.dataset.go));
  w.querySelectorAll('[data-inventory-view]').forEach(b=>b.onclick=()=>openInventoryBrowser(b.dataset.inventoryView));
}
function dv2Overview(){
  const w=document.getElementById('dv2Overview');if(!w)return;const c=dv2Counts(),total=Math.max(c.total,1);
  const seg=[['New',c.newCount,'new','new'],['Scratch & Dent',c.scratchCount,'scratch','scratch'],['Used',c.usedCount,'used','used']];
  w.innerHTML='<div class="dv2-section-head"><div><div class="eyebrow">Inventory overview</div><strong>What is currently online</strong></div><button class="dv2-link" data-inventory-view="all">View inventory →</button></div><div class="dv2-condition-grid">'+seg.map(x=>'<button type="button" data-inventory-view="'+x[3]+'"><span class="dv2-condition-dot '+x[2]+'"></span><strong>'+x[1]+'</strong><small>'+x[0]+'</small></button>').join('')+'</div><div class="dv2-condition-bar">'+seg.filter(x=>x[1]>0).map(x=>'<i class="'+x[2]+'" style="width:'+Math.max(2,x[1]/total*100)+'%" title="'+x[0]+': '+x[1]+'"></i>').join('')+'</div><p>'+c.total+' live listing'+(c.total===1?'':'s')+' currently visible.</p>';
  w.querySelectorAll('[data-inventory-view]').forEach(button=>button.onclick=()=>openInventoryBrowser(button.dataset.inventoryView));
}
function dv2Attention(){
  const w=document.getElementById('dv2Attention');if(!w)return;const items=typeof diAttentionItems==='function'?diAttentionItems():[];
  if(!items.length){w.hidden=true;w.innerHTML='';return;}w.hidden=false;
  w.innerHTML='<div class="dv2-section-head"><div><div class="eyebrow">Needs attention</div><strong>Things to take care of</strong></div></div><div class="dv2-attention-list">'+items.map(x=>'<button data-go="'+x.go+'"><b>'+x.count+'</b><span>'+escapeHtml(x.label)+'</span><i>›</i></button>').join('')+'</div>';
  w.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>show(b.dataset.go));
}
function dv2Recent(){
  const w=document.getElementById('dv2Recent');if(!w)return;const rows=dv2Activity();
  const body=rows.length?rows.map(r=>'<button '+(r.manifestId?'data-manifest="'+escAttr(r.manifestId)+'"':r.go?.startsWith('inventory:')?'data-inventory-view="'+r.go.split(':')[1]+'"':'data-go="'+r.go+'"')+'><span class="dv2-activity-icon">'+(r.image?'<img src="'+escAttr(r.image)+'" alt="" loading="lazy" decoding="async">':r.icon)+(r.completedManifest?'<i class="dv2-activity-check" aria-label="Completed manifest">✓</i>':'')+'</span><div><strong>'+escapeHtml(r.title)+'</strong><small>'+escapeHtml(r.meta)+'</small></div><time>'+dv2Time(r.at)+'</time></button>').join(''):'<div class="dv2-empty">Activity will appear here as inventory and history change.</div>';
  w.innerHTML='<div class="dv2-section-head"><div><div class="eyebrow">Recent activity</div><strong>Latest changes</strong></div></div><div class="dv2-activity">'+body+'</div>';
  w.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>show(b.dataset.go));w.querySelectorAll('[data-inventory-view]').forEach(b=>b.onclick=()=>openInventoryBrowser(b.dataset.inventoryView));w.querySelectorAll('[data-manifest]').forEach(b=>b.onclick=()=>typeof resumeManifest==='function'?resumeManifest(b.dataset.manifest):show('history'));
}
function dv2MobileNav(){
  if(document.getElementById('dv2MobileNav'))return;const n=document.createElement('nav');n.id='dv2MobileNav';n.className='dv2-mobile-nav';n.innerHTML='<button data-route="dashboard"><span>⌂</span><b>Home</b></button><button data-route="shipment"><span>📦</span><b>Shipment</b></button><button data-route="inventory-browser"><span>🏷</span><b>Inventory</b></button><button data-route="history"><span>🗂</span><b>History</b></button>';document.body.appendChild(n);
  n.querySelector('[data-route="dashboard"]').onclick=()=>show('dashboard');n.querySelector('[data-route="shipment"]').onclick=()=>show(state?.units?.length&&!(typeof shipmentIsComplete==='function'&&shipmentIsComplete())?'home':'landing');n.querySelector('[data-route="inventory-browser"]').onclick=()=>openInventoryBrowser('all');n.querySelector('[data-route="history"]').onclick=()=>show('history');
}
function dv2Chrome(){
  dv2MobileNav();const dash=currentScreen==='dashboard',controls=document.getElementById('persistenceControls'),newBtn=document.getElementById('newManifest');if(controls)controls.classList.toggle('dv2-hide-on-dashboard',dash);if(newBtn)newBtn.classList.toggle('dv2-hide-on-dashboard',dash);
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
