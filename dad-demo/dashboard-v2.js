const PREMIER_DASHBOARD_V2_VERSION=1;

function dv2Time(value){
  const d=new Date(value||0);if(Number.isNaN(d.getTime()))return '';
  const ms=Date.now()-d.getTime(),m=Math.floor(ms/60000),h=Math.floor(ms/3600000),days=Math.floor(ms/86400000);
  if(m<1)return 'Just now';if(m<60)return m+'m ago';if(h<24)return h+'h ago';if(days<7)return days+'d ago';
  return d.toLocaleDateString(undefined,{month:'short',day:'numeric'});
}
function dv2Counts(){
  const p=opsDashboardState?.products||[],has=(x,re)=>(x.categories||[]).some(c=>re.test(String(c.name||'')));
  return {newCount:p.filter(x=>has(x,/new appliance/i)).length,scratchCount:p.filter(x=>has(x,/scratch|dent/i)).length,usedCount:p.filter(x=>has(x,/used appliance/i)).length,total:p.length};
}
function dv2Activity(){
  const rows=[];
  (opsDashboardState?.products||[]).forEach(p=>{const d=typeof opsDate==='function'?opsDate(p.date_created):null;if(!d)return;rows.push({at:d.getTime(),icon:'📦',title:p.name||'Website product',meta:(p.sku||'No SKU')+' · Added to website',image:p.image||'',go:'live-prices'});});
  if(typeof opsHistoryRows==='function')opsHistoryRows().forEach(r=>{const d=typeof opsDate==='function'?opsDate(r.savedAt||r.importedAt):null;if(!d)return;rows.push({at:d.getTime(),icon:'📄',title:r.shipmentName||'Shipment',meta:(r.units||0)+' units · '+(r.progress?.label||'Saved'),manifestId:r.id});});
  if(typeof diReadPriceAudit==='function')diReadPriceAudit().forEach(r=>{const d=typeof opsDate==='function'?opsDate(r.at):null;if(!d)return;const before=r.beforeSale||r.beforeRegular,after=r.afterSale||r.afterRegular;rows.push({at:d.getTime(),icon:'🏷️',title:r.name||r.model||'Price changed',meta:(r.model?r.model+' · ':'')+(before?money(before):'—')+' → '+(after?money(after):'—'),go:'live-prices'});});
  return rows.sort((a,b)=>b.at-a.at).slice(0,6);
}
function dv2Ensure(){
  const screen=document.getElementById('dashboard');if(!screen)return;
  if(!document.getElementById('dv2Dashboard')){
    const w=document.createElement('div');w.id='dv2Dashboard';w.className='dv2-dashboard';
    w.innerHTML='<div class="dv2-head"><div><div class="eyebrow">Premier Appliance Solutions</div><h1>Inventory Dashboard</h1><p>What needs attention and how inventory is doing.</p></div><button class="dv2-refresh" id="dv2Refresh" type="button" title="Refresh dashboard">↻ <span>Refresh</span></button></div><section class="card dv2-today" id="dv2Today"></section><nav class="dv2-actions" id="dv2Actions"></nav><section class="dv2-metrics" id="dv2Metrics"></section><section class="card dv2-overview" id="dv2Overview"></section><section class="card dv2-attention" id="dv2Attention" hidden></section><section class="card dv2-recent" id="dv2Recent"></section>';
    screen.appendChild(w);w.querySelector('#dv2Refresh').onclick=()=>loadOperationsDashboard(true);
  }
  Array.from(screen.children).forEach(child=>{if(child.id!=='dv2Dashboard')child.classList.add('dv2-legacy');});
}
function dv2Today(){
  const w=document.getElementById('dv2Today');if(!w)return;
  const items=typeof diAttentionItems==='function'?diAttentionItems():[],complete=typeof shipmentIsComplete==='function'&&shipmentIsComplete(),active=Boolean(state?.units?.length)&&!complete,action=typeof diPrimaryAction==='function'?diPrimaryAction():{label:'New Shipment',go:'landing'};
  const total=items.reduce((s,x)=>s+(Number(x.count)||0),0),products=Number(opsDashboardState?.total)||opsDashboardState?.products?.length||0,connected=opsDashboardState?.source==='woocommerce-api';
  let title=complete?'Shipment complete':'Everything looks caught up',detail=complete?(state.shipmentName||'Shipment')+' is saved in History. Website changes can be made from Website Inventory.':active?(state.shipmentName||'Current shipment')+' is ready to continue.':'No active shipment needs your attention.';
  if(total){title=total+' thing'+(total===1?'':'s')+' need attention';detail=active?(state.shipmentName||'Current shipment')+' has unfinished work.':'There is saved work to review.';}else if(active)title='Shipment is moving along';
  const status=connected?products+' live product'+(products===1?'':'s')+' · WooCommerce connected':opsDashboardState?.source==='public-site'?products+' live listings · website connected':'Website data loading';
  const chips=items.length?'<div class="dv2-chips">'+items.slice(0,3).map(x=>'<button data-go="'+x.go+'"><b>'+x.count+'</b> '+escapeHtml(x.label)+'</button>').join('')+'</div>':'';
  w.innerHTML='<div class="dv2-today-copy"><div class="eyebrow">'+(typeof diGreeting==='function'?diGreeting():'Today')+' 👋</div><strong>'+escapeHtml(title)+'</strong><p>'+escapeHtml(detail)+'</p><div class="dv2-status"><span class="'+(connected?'good':'')+'">'+(connected?'✓':'•')+'</span>'+escapeHtml(status)+'</div>'+chips+'</div><button class="btn primary dv2-primary" data-go="'+action.go+'">'+escapeHtml(action.label)+' <span>→</span></button>';
  w.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>show(b.dataset.go));
}
function dv2Actions(){
  const w=document.getElementById('dv2Actions');if(!w)return;const complete=typeof shipmentIsComplete==='function'&&shipmentIsComplete(),active=Boolean(state?.units?.length)&&!complete;
  const items=[
    active?['▶','Continue Shipment','Return to current work','home',1,'go']:['📦','New Shipment','Import a manifest','landing',1,'go'],
    ['＋','Add Individual Item','One appliance · no manifest needed','manual-item',0,'action'],
    ['🏷️','Website Inventory','Edit listings, descriptions & photos','live-prices',0,'go'],
    ['🗂️','History','Saved & completed shipments','history',0,'go']
  ];
  w.innerHTML=items.map(x=>{
    const attr=x[5]==='action'?'data-action="'+x[3]+'"':'data-go="'+x[3]+'"';
    return '<button class="dv2-action '+(x[4]?'primary-action':'')+'" '+attr+'><span>'+x[0]+'</span><div><strong>'+x[1]+'</strong><small>'+x[2]+'</small></div><b>›</b></button>';
  }).join('');
  w.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>show(b.dataset.go));
  w.querySelector('[data-action="manual-item"]')?.addEventListener('click',()=>{
    if(typeof openIndividualItem==='function')openIndividualItem();
  });
}
function dv2Metric(icon,value,label,note,go){
  return '<button class="card dv2-metric" '+(go?'data-go="'+go+'"':'')+'><span>'+icon+'</span><div><strong>'+escapeHtml(String(value))+'</strong><b>'+escapeHtml(label)+'</b><small>'+escapeHtml(note)+'</small></div></button>';
}
function dv2Metrics(){
  const w=document.getElementById('dv2Metrics');if(!w)return;const m=typeof opsMetrics==='function'?opsMetrics():{low:[],publishedThisWeek:[]};
  const products=Number(opsDashboardState?.total)||opsDashboardState?.products?.length||0,connected=opsDashboardState?.source==='woocommerce-api',value=typeof diWebsiteValue==='function'?diWebsiteValue():0;
  w.innerHTML=dv2Metric('📦',products,'Products','Live website listings','live-prices')+dv2Metric('💵',value?money(value):'—','Website value',connected?'Current prices × tracked quantities':'Visible listing value','live-prices')+dv2Metric('⚠️',connected?m.low.length:'—','Low stock',connected?'2 or fewer tracked units':'WooCommerce stock required','live-prices')+dv2Metric('✨',connected?m.publishedThisWeek.length:'—','Added this week',connected?'Published in the last 7 days':'WooCommerce dates required','');
  w.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>show(b.dataset.go));
}
function dv2Overview(){
  const w=document.getElementById('dv2Overview');if(!w)return;const c=dv2Counts(),total=Math.max(c.total,1);
  const seg=[['New',c.newCount,'new'],['Scratch & Dent',c.scratchCount,'scratch'],['Used',c.usedCount,'used']];
  w.innerHTML='<div class="dv2-section-head"><div><div class="eyebrow">Inventory overview</div><strong>What is currently online</strong></div><button class="dv2-link" data-go="live-prices">View inventory →</button></div><div class="dv2-condition-grid">'+seg.map(x=>'<div><span class="dv2-condition-dot '+x[2]+'"></span><strong>'+x[1]+'</strong><small>'+x[0]+'</small></div>').join('')+'</div><div class="dv2-condition-bar">'+seg.filter(x=>x[1]>0).map(x=>'<i class="'+x[2]+'" style="width:'+Math.max(2,x[1]/total*100)+'%" title="'+x[0]+': '+x[1]+'"></i>').join('')+'</div><p>'+c.total+' live listing'+(c.total===1?'':'s')+' currently visible.</p>';
  w.querySelector('[data-go]').onclick=()=>show('live-prices');
}
function dv2Attention(){
  const w=document.getElementById('dv2Attention');if(!w)return;const items=typeof diAttentionItems==='function'?diAttentionItems():[];
  if(!items.length){w.hidden=true;w.innerHTML='';return;}w.hidden=false;
  w.innerHTML='<div class="dv2-section-head"><div><div class="eyebrow">Needs attention</div><strong>Things to take care of</strong></div></div><div class="dv2-attention-list">'+items.map(x=>'<button data-go="'+x.go+'"><b>'+x.count+'</b><span>'+escapeHtml(x.label)+'</span><i>›</i></button>').join('')+'</div>';
  w.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>show(b.dataset.go));
}
function dv2Recent(){
  const w=document.getElementById('dv2Recent');if(!w)return;const rows=dv2Activity();
  const body=rows.length?rows.map(r=>'<button '+(r.manifestId?'data-manifest="'+escAttr(r.manifestId)+'"':'data-go="'+r.go+'"')+'><span class="dv2-activity-icon">'+(r.image?'<img src="'+escAttr(r.image)+'" alt="">':r.icon)+'</span><div><strong>'+escapeHtml(r.title)+'</strong><small>'+escapeHtml(r.meta)+'</small></div><time>'+dv2Time(r.at)+'</time></button>').join(''):'<div class="dv2-empty">Activity will appear here as inventory and shipments change.</div>';
  w.innerHTML='<div class="dv2-section-head"><div><div class="eyebrow">Recent activity</div><strong>Latest changes</strong></div></div><div class="dv2-activity">'+body+'</div>';
  w.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>show(b.dataset.go));w.querySelectorAll('[data-manifest]').forEach(b=>b.onclick=()=>typeof resumeManifest==='function'?resumeManifest(b.dataset.manifest):show('history'));
}
function dv2MobileNav(){
  if(document.getElementById('dv2MobileNav'))return;const n=document.createElement('nav');n.id='dv2MobileNav';n.className='dv2-mobile-nav';n.innerHTML='<button data-route="dashboard"><span>⌂</span><b>Home</b></button><button data-route="shipment"><span>📦</span><b>Shipment</b></button><button data-route="live-prices"><span>🏷</span><b>Inventory</b></button><button data-route="history"><span>🗂</span><b>History</b></button>';document.body.appendChild(n);
  n.querySelector('[data-route="dashboard"]').onclick=()=>show('dashboard');n.querySelector('[data-route="shipment"]').onclick=()=>show(state?.units?.length&&!(typeof shipmentIsComplete==='function'&&shipmentIsComplete())?'home':'landing');n.querySelector('[data-route="live-prices"]').onclick=()=>show('live-prices');n.querySelector('[data-route="history"]').onclick=()=>show('history');
}
function dv2Chrome(){
  dv2MobileNav();const dash=currentScreen==='dashboard',controls=document.getElementById('persistenceControls'),newBtn=document.getElementById('newManifest');if(controls)controls.classList.toggle('dv2-hide-on-dashboard',dash);if(newBtn)newBtn.classList.toggle('dv2-hide-on-dashboard',dash);
  const workflow=['home','catalog','fixes','review','prices','photos','customer','upload','landing'],completed=typeof shipmentIsComplete==='function'&&shipmentIsComplete(),route=currentScreen==='dashboard'?'dashboard':currentScreen==='live-prices'?'live-prices':currentScreen==='history'?'history':workflow.includes(currentScreen)&&!completed?'shipment':'dashboard';
  document.querySelectorAll('#dv2MobileNav button').forEach(b=>b.classList.toggle('active',b.dataset.route===route));
}
function dv2Render(){dv2Ensure();dv2Today();dv2Actions();dv2Metrics();dv2Overview();dv2Attention();dv2Recent();dv2Chrome();}

const dv2BaseRender=renderOperationsDashboard;renderOperationsDashboard=function(){dv2BaseRender();dv2Render();};
window.premierRuntime?.on('route:after',({to})=>{
  dv2Chrome();
  if(to==='dashboard')setTimeout(dv2Render,0);
});

const dv2Css=document.createElement('style');dv2Css.textContent='.banner{display:none!important}#dashboard>.dv2-legacy{display:none!important}.dv2-dashboard{display:grid;gap:12px}.dv2-head{display:flex;align-items:flex-start;justify-content:space-between;gap:18px;margin-bottom:2px}.dv2-head h1{font-size:30px;margin:4px 0 3px}.dv2-head p{margin:0;color:var(--muted);font-size:12px}.dv2-refresh{border:1px solid var(--line);background:#fff;color:var(--navy);border-radius:12px;min-height:38px;padding:7px 11px;font-size:10px;font-weight:900;display:flex;align-items:center;gap:5px}.dv2-today{padding:20px 22px;display:flex;align-items:center;justify-content:space-between;gap:20px;background:linear-gradient(135deg,#fff,#f4f9fc);border-color:#cbdce9}.dv2-today-copy>strong{display:block;font-size:25px;line-height:1.1;margin-top:4px}.dv2-today-copy>p{margin:6px 0 0;color:var(--muted);font-size:11px}.dv2-status{display:flex;align-items:center;gap:5px;margin-top:10px;font-size:9px;color:#52616e;font-weight:800}.dv2-status span{width:18px;height:18px;border-radius:999px;background:#eef2f5;display:grid;place-items:center}.dv2-status span.good{background:var(--goodbg);color:var(--good)}.dv2-primary{min-width:205px;display:flex;align-items:center;justify-content:center;gap:8px}.dv2-chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px}.dv2-chips button{border:1px solid #dbe4ea;background:#fff;border-radius:999px;padding:6px 9px;color:#4c5965;font-size:9px}.dv2-chips b{color:var(--navy);font-size:11px}.dv2-actions{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:9px}.dv2-action{border:1px solid var(--line);background:#fff;color:var(--ink);border-radius:16px;padding:12px;display:grid;grid-template-columns:38px 1fr auto;align-items:center;gap:9px;text-align:left;box-shadow:0 5px 16px rgba(23,50,77,.045)}.dv2-action>span{width:38px;height:38px;border-radius:11px;background:#edf3f8;display:grid;place-items:center;font-size:18px}.dv2-action strong{display:block;font-size:12px}.dv2-action small{display:block;color:var(--muted);font-size:8px;margin-top:2px}.dv2-action>b{font-size:18px;color:#9aa6b1}.dv2-action.primary-action{background:var(--navy);border-color:var(--navy);color:#fff}.dv2-action.primary-action>span{background:rgba(255,255,255,.12)}.dv2-action.primary-action small,.dv2-action.primary-action>b{color:#d7e1ea}.dv2-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:9px}.dv2-metric{border:1px solid var(--line);width:100%;text-align:left;color:var(--ink);display:grid;grid-template-columns:34px 1fr;gap:9px;align-items:start;padding:13px;box-shadow:0 5px 16px rgba(23,50,77,.04)}.dv2-metric>span{width:34px;height:34px;border-radius:10px;background:#edf3f8;display:grid;place-items:center;font-size:16px}.dv2-metric strong{display:block;font-size:21px;line-height:1}.dv2-metric b{display:block;font-size:10px;margin-top:4px}.dv2-metric small{display:block;color:var(--muted);font-size:8px;line-height:1.3;margin-top:2px}.dv2-section-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}.dv2-section-head strong{display:block;font-size:16px;margin-top:2px}.dv2-link{border:0;background:transparent;color:var(--blue);font-size:9px;font-weight:900;padding:4px}.dv2-overview,.dv2-attention,.dv2-recent{padding:16px 18px}.dv2-condition-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:15px}.dv2-condition-grid>div{display:grid;grid-template-columns:8px auto 1fr;align-items:baseline;gap:7px;background:#f7f9fb;border-radius:11px;padding:11px}.dv2-condition-grid strong{font-size:20px}.dv2-condition-grid small{font-size:9px;color:var(--muted)}.dv2-condition-dot{width:7px;height:7px;border-radius:99px;background:#2f6fa6}.dv2-condition-dot.scratch{background:#9f6d2c}.dv2-condition-dot.used{background:#75808b}.dv2-condition-bar{height:7px;background:#edf1f4;border-radius:999px;overflow:hidden;display:flex;margin-top:10px}.dv2-condition-bar i{display:block;height:100%;background:#2f6fa6}.dv2-condition-bar i.scratch{background:#9f6d2c}.dv2-condition-bar i.used{background:#75808b}.dv2-overview>p{margin:8px 0 0;color:var(--muted);font-size:9px}.dv2-attention-list{display:grid;gap:7px;margin-top:12px}.dv2-attention-list button{border:1px solid var(--line);background:#fff;border-radius:11px;padding:9px;display:grid;grid-template-columns:30px 1fr auto;gap:9px;align-items:center;text-align:left}.dv2-attention-list button>b{width:30px;height:30px;border-radius:999px;background:#fff4dc;color:#8b5c00;display:grid;place-items:center}.dv2-attention-list span{font-size:10px;font-weight:800}.dv2-attention-list i{font-style:normal;font-size:18px;color:#9aa6b1}.dv2-activity{display:grid;margin-top:10px}.dv2-activity>button{width:100%;border:0;border-top:1px solid var(--line);background:transparent;padding:9px 0;display:grid;grid-template-columns:38px 1fr auto;gap:9px;align-items:center;text-align:left;color:var(--ink)}.dv2-activity>button:first-child{border-top:0}.dv2-activity-icon{width:38px;height:38px;border-radius:10px;background:#f3f6f8;display:grid;place-items:center;overflow:hidden}.dv2-activity-icon img{width:100%;height:100%;object-fit:contain;padding:3px}.dv2-activity strong{display:block;font-size:10px;line-height:1.25}.dv2-activity small{display:block;color:var(--muted);font-size:8px;margin-top:2px}.dv2-activity time{font-size:8px;color:var(--muted);white-space:nowrap}.dv2-empty{padding:20px;text-align:center;color:var(--muted);font-size:10px}.dv2-mobile-nav{display:none}.dv2-hide-on-dashboard{display:none!important}@media(max-width:820px){.dv2-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:760px){body{padding-bottom:72px}.app{padding-bottom:76px}.top.np-header{grid-template-rows:auto!important}.top.np-header #persistenceControls{display:none!important}.top.np-header #newManifest{display:none!important}.top.np-header .brand small{display:none}.top.np-header .brand strong{font-size:16px}.top.np-header .logo{width:36px;height:36px;flex-basis:36px}main{padding:12px}.dv2-dashboard{gap:9px}.dv2-head{align-items:center;margin-bottom:0}.dv2-head h1{font-size:23px}.dv2-head p{display:none}.dv2-head .eyebrow{font-size:9px}.dv2-refresh{width:36px;height:36px;min-height:36px;padding:0;justify-content:center;font-size:17px}.dv2-refresh span{display:none}.dv2-today{padding:16px;flex-direction:column;align-items:stretch;gap:13px}.dv2-today-copy>strong{font-size:21px}.dv2-today-copy>p{font-size:10px}.dv2-primary{width:100%;min-width:0;min-height:46px}.dv2-actions{grid-template-columns:repeat(3,minmax(0,1fr));gap:7px}.dv2-action{display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;gap:5px;padding:10px 5px;min-height:84px}.dv2-action>span{width:34px;height:34px}.dv2-action small,.dv2-action>b{display:none}.dv2-action strong{font-size:9px;line-height:1.15}.dv2-metrics{grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}.dv2-metric{grid-template-columns:30px 1fr;padding:11px;gap:7px;min-height:82px}.dv2-metric>span{width:30px;height:30px}.dv2-metric strong{font-size:18px}.dv2-metric b{font-size:9px}.dv2-metric small{font-size:7px}.dv2-overview,.dv2-attention,.dv2-recent{padding:14px}.dv2-condition-grid{gap:5px;margin-top:11px}.dv2-condition-grid>div{grid-template-columns:1fr;text-align:center;gap:2px;padding:9px 5px}.dv2-condition-dot{display:none}.dv2-condition-grid strong{font-size:18px}.dv2-condition-grid small{font-size:8px}.dv2-section-head strong{font-size:14px}.dv2-mobile-nav{position:fixed;left:0;right:0;bottom:0;z-index:90;height:64px;padding:5px max(8px,env(safe-area-inset-right)) calc(5px + env(safe-area-inset-bottom)) max(8px,env(safe-area-inset-left));background:rgba(255,255,255,.96);border-top:1px solid var(--line);backdrop-filter:blur(12px);display:grid;grid-template-columns:repeat(4,1fr);gap:2px}.dv2-mobile-nav button{border:0;background:transparent;color:#7b8793;border-radius:10px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;font-size:15px}.dv2-mobile-nav button b{font-size:8px}.dv2-mobile-nav button.active{color:var(--navy);background:#edf3f8}}@media(max-width:380px){.dv2-today-copy>strong{font-size:19px}.dv2-metric small{display:none}}';
document.head.appendChild(dv2Css);

dv2Ensure();dv2MobileNav();dv2Render();
