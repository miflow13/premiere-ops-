const OPS_DASHBOARD_MAX_PAGES=10;
const opsDashboardState={products:[],configured:null,loading:false,total:0,totalPages:0,lastLoaded:null,error:''};

function opsWeekStart(){const d=new Date();d.setDate(d.getDate()-7);return d;}
function opsDate(value){const d=new Date(value||0);return Number.isNaN(d.getTime())?null:d;}
function opsQty(product){
  if(product.manage_stock&&product.stock_quantity!==null&&product.stock_quantity!==undefined){const q=Number(product.stock_quantity);return Number.isFinite(q)?Math.max(0,q):0;}
  return product.stock_status==='outofstock'?0:1;
}
function opsLowStock(product){
  if(product.stock_status==='outofstock')return true;
  if(product.manage_stock&&product.stock_quantity!==null&&product.stock_quantity!==undefined)return Number(product.stock_quantity)<=2;
  return false;
}
function opsHistoryRows(){return typeof loadManifestHistory==='function'?loadManifestHistory():[];}
function opsHistoryThisWeek(){const cutoff=opsWeekStart();return opsHistoryRows().filter(row=>{const d=opsDate(row.importedAt||row.savedAt);return d&&d>=cutoff;});}
function opsNeedsAttention(){
  if(!state?.units?.length)return 0;
  const gs=groups(),unresolved=gs.filter(g=>['not_found','error','review'].includes(state.enrichment?.[g.model]?.status)).length;
  const unpriced=gs.filter(g=>{const v=state.units[g.indexes[0]]?.premier;return v===null||v===undefined||v==='';}).length;
  return unresolved+unpriced;
}
function opsCategoryBreakdown(products){
  const map=new Map();
  products.forEach(product=>{
    const names=(product.categories||[]).map(x=>x.name).filter(Boolean);if(!names.length)names.push('Uncategorized');
    names.forEach(name=>{if(!map.has(name))map.set(name,{name,products:0,units:0});const row=map.get(name);row.products+=1;row.units+=opsQty(product);});
  });
  return [...map.values()].sort((a,b)=>b.units-a.units||b.products-a.products).slice(0,8);
}
function opsMetrics(){
  const products=opsDashboardState.products,history=opsHistoryThisWeek(),cutoff=opsWeekStart();
  const tracked=products.filter(p=>p.manage_stock&&p.stock_quantity!==null&&p.stock_quantity!==undefined);
  const trackedUnits=tracked.reduce((sum,p)=>sum+opsQty(p),0),low=products.filter(opsLowStock),onSale=products.filter(p=>String(p.sale_price||'').trim()!=='');
  const publishedThisWeek=products.filter(p=>{const d=opsDate(p.date_created);return d&&d>=cutoff;});
  const receivedThisWeek=history.reduce((sum,row)=>sum+(Number(row.units)||0),0);
  return {products,history,trackedUnits,untrackedProducts:products.length-tracked.length,low,onSale,publishedThisWeek,receivedThisWeek,categories:opsCategoryBreakdown(products)};
}

function ensureOperationsDashboard(){
  const main=document.querySelector('main');if(!main)return null;
  let screen=document.getElementById('dashboard');
  if(screen)return screen;
  screen=document.createElement('section');screen.id='dashboard';screen.className='screen';
  screen.innerHTML=`
    <div class="ops-head"><div><div class="eyebrow">Premier Appliance Solutions</div><h1>Inventory Dashboard</h1><p class="sub">See what came in, what is live online, and what needs attention.</p></div><button class="btn secondary" id="opsRefresh">Refresh Dashboard</button></div>
    <div class="ops-primary-actions">
      <button class="ops-primary-card ops-new" id="opsNewShipment"><span>📦</span><div><strong>New Shipment</strong><small>Start the same intake workflow you use now.</small></div><b>›</b></button>
      <button class="ops-primary-card" id="opsContinueShipment" style="display:none"><span>▶</span><div><strong>Continue Shipment</strong><small id="opsContinueMeta"></small></div><b>›</b></button>
      <button class="ops-primary-card" id="opsStorePrices"><span>🏷️</span><div><strong>Store Prices</strong><small>Check and change prices currently on WooCommerce.</small></div><b>›</b></button>
      <button class="ops-primary-card" id="opsHistory"><span>🗂️</span><div><strong>Manifest History</strong><small>Open saved and completed shipments.</small></div><b>›</b></button>
    </div>
    <div id="opsConnectionNotice"></div>
    <div class="ops-metrics" id="opsMetrics"></div>
    <div class="ops-grid">
      <section class="card ops-panel"><div class="ops-panel-head"><div><div class="eyebrow">Inventory mix</div><strong>Inventory breakdown</strong></div><span id="opsBreakdownMeta"></span></div><div id="opsBreakdown"></div></section>
      <section class="card ops-panel"><div class="ops-panel-head"><div><div class="eyebrow">Needs attention</div><strong>Low stock</strong></div><button class="ops-link" id="opsOpenPrices">Manage prices →</button></div><div id="opsLowStock"></div></section>
    </div>
    <div class="ops-grid ops-bottom-grid">
      <section class="card ops-panel"><div class="ops-panel-head"><div><div class="eyebrow">This week</div><strong>Recent inventory activity</strong></div></div><div id="opsWeeklyActivity"></div></section>
      <section class="card ops-panel"><div class="ops-panel-head"><div><div class="eyebrow">Recent work</div><strong>Manifest history</strong></div><button class="ops-link" id="opsAllHistory">View all →</button></div><div id="opsRecentManifests"></div></section>
    </div>`;
  main.prepend(screen);
  screen.querySelector('#opsRefresh').onclick=()=>loadOperationsDashboard(true);
  screen.querySelector('#opsNewShipment').onclick=()=>show('landing');
  screen.querySelector('#opsContinueShipment').onclick=()=>show('home');
  screen.querySelector('#opsStorePrices').onclick=()=>show('live-prices');
  screen.querySelector('#opsOpenPrices').onclick=()=>show('live-prices');
  screen.querySelector('#opsHistory').onclick=()=>show('history');
  screen.querySelector('#opsAllHistory').onclick=()=>show('history');
  return screen;
}

function opsMetricCard(icon,value,label,note,tone=''){
  return `<div class="card ops-metric ${tone}"><span class="ops-metric-icon">${icon}</span><div><strong>${escapeHtml(String(value))}</strong><b>${escapeHtml(label)}</b><small>${escapeHtml(note)}</small></div></div>`;
}
function renderOperationsDashboard(){
  ensureOperationsDashboard();
  const metrics=opsMetrics(),active=Boolean(state?.units?.length),continueBtn=document.getElementById('opsContinueShipment'),continueMeta=document.getElementById('opsContinueMeta');
  continueBtn.style.display=active?'grid':'none';if(active)continueMeta.textContent=`${state.shipmentName} · ${state.units.length} units · ${opsNeedsAttention()} items need attention`;
  const notice=document.getElementById('opsConnectionNotice');
  if(opsDashboardState.configured===false)notice.innerHTML='<div class="note"><strong>WooCommerce not connected yet:</strong> shipment history still works, but live inventory, stock, and website metrics will appear after the WooCommerce API variables are added in Vercel.</div>';
  else if(opsDashboardState.error)notice.innerHTML=`<div class="note bad-note"><strong>Website inventory could not load:</strong> ${escapeHtml(opsDashboardState.error)}</div>`;
  else notice.innerHTML='';

  const unitsValue=opsDashboardState.configured?metrics.trackedUnits:'—';
  const liveProducts=opsDashboardState.configured?opsDashboardState.total:'—';
  const lowCount=opsDashboardState.configured?metrics.low.length:'—';
  document.getElementById('opsMetrics').innerHTML=
    opsMetricCard('📥',metrics.receivedThisWeek,'Received this week',`${metrics.history.length} manifest${metrics.history.length===1?'':'s'} in the last 7 days`,'')+
    opsMetricCard('📦',unitsValue,'Tracked website units',opsDashboardState.configured?(metrics.untrackedProducts?`${metrics.untrackedProducts} products do not track quantity`:`Across ${liveProducts} live products`):'Connect WooCommerce to calculate','')+
    opsMetricCard('⚠️',lowCount,'Low / out of stock',opsDashboardState.configured?'2 units or fewer when WooCommerce tracks quantity':'Connect WooCommerce to monitor','warn')+
    opsMetricCard('🏷️',opsDashboardState.configured?metrics.onSale.length:'—','Premier sale prices',opsDashboardState.configured?`${metrics.publishedThisWeek.length} products added in the last 7 days`:'Connect WooCommerce to calculate','');

  const breakdown=document.getElementById('opsBreakdown'),breakdownMeta=document.getElementById('opsBreakdownMeta');
  breakdownMeta.textContent=opsDashboardState.configured?`${opsDashboardState.total} website products`:'Waiting for website connection';
  if(!opsDashboardState.configured)breakdown.innerHTML='<div class="ops-empty">Website categories will appear here.</div>';
  else if(!metrics.categories.length)breakdown.innerHTML='<div class="ops-empty">No published inventory found.</div>';
  else{
    const max=Math.max(...metrics.categories.map(x=>x.units),1);
    breakdown.innerHTML=`<div class="ops-bars">${metrics.categories.map(row=>`<div class="ops-bar-row"><div><strong>${escapeHtml(row.name)}</strong><span>${row.units} tracked unit${row.units===1?'':'s'} · ${row.products} listing${row.products===1?'':'s'}</span></div><div class="ops-bar"><i style="width:${Math.max(6,Math.round(row.units/max*100))}%"></i></div></div>`).join('')}</div>`;
  }

  const low=document.getElementById('opsLowStock');
  if(!opsDashboardState.configured)low.innerHTML='<div class="ops-empty">Low-stock alerts will appear once WooCommerce is connected.</div>';
  else if(!metrics.low.length)low.innerHTML='<div class="ops-good">✓ Nothing is currently low or out of stock.</div>';
  else low.innerHTML=`<div class="ops-list">${metrics.low.slice(0,8).map(p=>`<button class="ops-list-row" data-open-prices="1"><span>${p.image?`<img src="${escAttr(p.image)}" alt="">`:'📦'}</span><div><strong>${escapeHtml(p.name)}</strong><small>${escapeHtml(p.sku||'No SKU')}</small></div><b class="${p.stock_status==='outofstock'?'bad':''}">${p.stock_status==='outofstock'?'Out':`${opsQty(p)} left`}</b></button>`).join('')}</div>`;
  low.querySelectorAll('[data-open-prices]').forEach(btn=>btn.onclick=()=>show('live-prices'));

  const weekly=document.getElementById('opsWeeklyActivity');
  weekly.innerHTML=`<div class="ops-weekly"><div><strong>${metrics.receivedThisWeek}</strong><span>physical units imported</span></div><div><strong>${opsDashboardState.configured?metrics.publishedThisWeek.length:'—'}</strong><span>website products added</span></div><div><strong>${opsDashboardState.configured?metrics.onSale.length:'—'}</strong><span>items with a sale price</span></div></div>`;

  const recent=document.getElementById('opsRecentManifests'),history=opsHistoryRows().slice(0,5);
  if(!history.length)recent.innerHTML='<div class="ops-empty">No manifest history yet.</div>';
  else recent.innerHTML=`<div class="ops-list">${history.map(row=>`<button class="ops-list-row ops-manifest-row" data-manifest-id="${escAttr(row.id)}"><span>📄</span><div><strong>${escapeHtml(row.shipmentName||'Shipment')}</strong><small>${row.units||0} units · ${escapeHtml(row.progress?.label||'Saved')}</small></div><b>›</b></button>`).join('')}</div>`;
  recent.querySelectorAll('[data-manifest-id]').forEach(btn=>btn.onclick=()=>typeof resumeManifest==='function'?resumeManifest(btn.dataset.manifestId):show('history'));
  window.premierRuntime?.emit('render:operations-dashboard:after',{metrics});
}

async function loadOperationsDashboard(force=false){
  ensureOperationsDashboard();
  const loadContext={force,handled:false,value:undefined};
  await window.premierRuntime?.emitAsync('operations-dashboard:load:before',loadContext);
  if(loadContext.handled)return loadContext.value;
  if(opsDashboardState.loading)return;
  if(opsDashboardState.lastLoaded&&!force&&Date.now()-opsDashboardState.lastLoaded<60000){renderOperationsDashboard();return;}
  opsDashboardState.source='woocommerce-api';
  opsDashboardState.loading=true;opsDashboardState.error='';document.getElementById('opsRefresh').disabled=true;document.getElementById('opsRefresh').textContent='Refreshing…';
  try{
    let page=1,all=[],configured=true,total=0,totalPages=1;
    do{
      const response=await fetch(`/api/products?page=${page}&per_page=100&status=publish`),result=await response.json();
      if(!response.ok||result.error)throw new Error(result.error||`Website inventory request failed (${response.status})`);
      configured=Boolean(result.configured);if(!configured){all=[];total=0;totalPages=0;break;}
      all.push(...(result.products||[]));total=Number(result.total)||all.length;totalPages=Number(result.total_pages)||1;page+=1;
    }while(page<=totalPages&&page<=OPS_DASHBOARD_MAX_PAGES);
    opsDashboardState.products=all;opsDashboardState.configured=configured;opsDashboardState.total=total;opsDashboardState.totalPages=totalPages;opsDashboardState.lastLoaded=Date.now();
  }catch(error){opsDashboardState.error=error.message;opsDashboardState.configured=opsDashboardState.configured??false;}
  finally{opsDashboardState.loading=false;const btn=document.getElementById('opsRefresh');btn.disabled=false;btn.textContent='Refresh Dashboard';renderOperationsDashboard();}
}

window.premierRuntime?.on('route:after',({to})=>{
  ensureOperationsDashboard();
  if(to==='dashboard')loadOperationsDashboard(false);
});

const opsBrand=document.getElementById('brandHome');if(opsBrand)opsBrand.onclick=()=>show('dashboard');
const opsTopNew=document.getElementById('newManifest');if(opsTopNew)opsTopNew.onclick=()=>show('landing');

const opsCss=document.createElement('style');opsCss.textContent=`
.ops-head{display:flex;align-items:flex-start;justify-content:space-between;gap:18px}.ops-head h1{margin-bottom:5px}.ops-primary-actions{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:14px 0}.ops-primary-card{border:1px solid var(--line);background:#fff;border-radius:18px;padding:15px;display:grid;grid-template-columns:42px 1fr auto;gap:11px;align-items:center;text-align:left;box-shadow:var(--shadow);color:var(--ink)}.ops-primary-card>span{width:42px;height:42px;border-radius:12px;background:#edf3f8;display:grid;place-items:center;font-size:21px}.ops-primary-card strong{display:block;font-size:14px}.ops-primary-card small{display:block;color:var(--muted);font-size:10px;line-height:1.35;margin-top:2px}.ops-primary-card>b{font-size:20px;color:#9ba6b1}.ops-primary-card.ops-new{background:var(--navy);color:#fff;border-color:var(--navy)}.ops-primary-card.ops-new>span{background:rgba(255,255,255,.12)}.ops-primary-card.ops-new small,.ops-primary-card.ops-new>b{color:#d8e3ec}.ops-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:13px 0}.ops-metric{display:flex;gap:11px;align-items:flex-start;padding:15px}.ops-metric.warn{border-color:#edd6a0}.ops-metric-icon{width:37px;height:37px;border-radius:11px;background:#edf3f8;display:grid;place-items:center}.ops-metric strong{display:block;font-size:25px;line-height:1}.ops-metric b{display:block;font-size:11px;margin-top:5px}.ops-metric small{display:block;color:var(--muted);font-size:9px;line-height:1.35;margin-top:3px}.ops-grid{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,.85fr);gap:12px;margin-top:12px}.ops-panel{padding:16px}.ops-panel-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;margin-bottom:13px}.ops-panel-head strong{display:block;font-size:17px;margin-top:2px}.ops-panel-head>span{color:var(--muted);font-size:10px}.ops-link{border:0;background:transparent;color:var(--blue);font-size:10px;font-weight:900;padding:4px}.ops-bars{display:grid;gap:10px}.ops-bar-row>div:first-child{display:flex;justify-content:space-between;gap:8px}.ops-bar-row strong{font-size:11px}.ops-bar-row span{color:var(--muted);font-size:9px}.ops-bar{height:7px;background:#eef1f4;border-radius:999px;overflow:hidden;margin-top:5px}.ops-bar i{display:block;height:100%;background:var(--navy);border-radius:999px}.ops-list{display:grid;gap:7px}.ops-list-row{width:100%;display:grid;grid-template-columns:42px 1fr auto;gap:9px;align-items:center;border:1px solid var(--line);background:#fff;border-radius:12px;padding:9px;text-align:left;color:var(--ink)}.ops-list-row>span{width:42px;height:42px;display:grid;place-items:center;background:#f5f7f9;border-radius:9px;overflow:hidden}.ops-list-row img{width:100%;height:100%;object-fit:contain}.ops-list-row strong{display:block;font-size:11px}.ops-list-row small{display:block;color:var(--muted);font-size:9px;margin-top:2px}.ops-list-row>b{font-size:10px;color:var(--warn)}.ops-list-row>b.bad{color:var(--bad)}.ops-manifest-row>b{font-size:17px;color:#9ba6b1}.ops-weekly{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.ops-weekly>div{background:#f6f8fa;border-radius:12px;padding:13px}.ops-weekly strong{display:block;font-size:22px}.ops-weekly span{display:block;color:var(--muted);font-size:9px;margin-top:3px}.ops-empty,.ops-good{padding:22px 8px;text-align:center;color:var(--muted);font-size:11px}.ops-good{color:var(--good)}@media(max-width:900px){.ops-primary-actions,.ops-metrics{grid-template-columns:repeat(2,1fr)}.ops-grid{grid-template-columns:1fr}}@media(max-width:600px){.ops-head{flex-direction:column}.ops-head .btn{width:100%}.ops-primary-actions,.ops-metrics{grid-template-columns:1fr}.ops-weekly{grid-template-columns:1fr}}
`;document.head.appendChild(opsCss);

ensureOperationsDashboard();renderOperationsDashboard();show('dashboard');
