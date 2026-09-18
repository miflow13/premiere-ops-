const DASHBOARD_PRICE_AUDIT_KEY='premier-price-change-audit-v1';

function diReadPriceAudit(){
  try{const rows=JSON.parse(localStorage.getItem(DASHBOARD_PRICE_AUDIT_KEY)||'[]');return Array.isArray(rows)?rows:[];}catch{return[];}
}
function diWritePriceAudit(rows){localStorage.setItem(DASHBOARD_PRICE_AUDIT_KEY,JSON.stringify(rows.slice(0,60)));}
function diLogPriceChange(entry){
  if(!entry)return;
  const beforeReg=String(entry.beforeRegular??''),beforeSale=String(entry.beforeSale??''),afterReg=String(entry.afterRegular??''),afterSale=String(entry.afterSale??'');
  if(beforeReg===afterReg&&beforeSale===afterSale)return;
  const rows=diReadPriceAudit();
  rows.unshift({at:new Date().toISOString(),name:entry.name||entry.model||'Website item',model:entry.model||'',beforeRegular:beforeReg,beforeSale:beforeSale,afterRegular:afterReg,afterSale:afterSale});
  diWritePriceAudit(rows);
}
function diCurrentPrice(product){
  const value=product?.sale_price||product?.price||product?.regular_price;
  const n=Number(value);return Number.isFinite(n)?n:0;
}
function diWebsiteValue(){
  const products=opsDashboardState?.products||[];
  return products.reduce((sum,p)=>sum+diCurrentPrice(p)*(p.manage_stock&&Number.isFinite(Number(p.stock_quantity))?Math.max(0,Number(p.stock_quantity)):1),0);
}
function diActiveManifestStats(){
  if(!state?.units?.length)return {active:false,unresolved:0,unpriced:0,missingPhoto:0,pricedUnits:0,potentialProfit:0,cost:0,premierValue:0};
  if((typeof shipmentIsComplete==='function'&&shipmentIsComplete())||state.workflow?.syncedAt||state.workflow?.completedAt)return {active:false,unresolved:0,unpriced:0,missingPhoto:0,pricedUnits:0,potentialProfit:0,cost:0,premierValue:0};
  const gs=groups();
  const unresolved=gs.filter(g=>['not_found','error'].includes(state.enrichment?.[g.model]?.status)).length;
  const unpriced=gs.filter(g=>{const v=state.units[g.indexes[0]]?.premier;return v===null||v===undefined||v==='';}).length;
  const missingPhoto=state.units.filter(u=>{
    const hasUploaded=typeof photoCount==='function'&&photoCount(u,'front')>0;
    const researched=typeof researchImageForUnit==='function'&&Boolean(researchImageForUnit(u));
    return !(hasUploaded||researched);
  }).length;
  let cost=0,premierValue=0,pricedUnits=0;
  state.units.forEach(u=>{
    const p=Number(u.premier),c=Number(u.cost)||0;
    if(u.premier!==null&&u.premier!==undefined&&u.premier!==''&&Number.isFinite(p)){pricedUnits++;premierValue+=p;cost+=c;}
  });
  return {active:true,unresolved,unpriced,missingPhoto,pricedUnits,potentialProfit:premierValue-cost,cost,premierValue};
}
function diIncompleteHistoryCount(){
  if(typeof loadManifestHistory!=='function')return 0;
  return loadManifestHistory().filter(row=>!row.snapshot?.workflow?.syncedAt&&!row.snapshot?.workflow?.completedAt).length;
}
function diGreeting(){const h=new Date().getHours();return h<12?'Good morning':h<17?'Good afternoon':'Good evening';}
function diAttentionItems(){
  const active=diActiveManifestStats(),items=[];
  if(active.unresolved)items.push({count:active.unresolved,label:`product lookup${active.unresolved===1?'':'s'} need attention`,go:'fixes'});
  if(active.unpriced)items.push({count:active.unpriced,label:`model${active.unpriced===1?'':'s'} need a Premier price`,go:'prices'});
  if(active.missingPhoto)items.push({count:active.missingPhoto,label:`unit${active.missingPhoto===1?'':'s'} missing a listing image`,go:'photos'});
  const low=(opsDashboardState?.source==='woocommerce-api'&&typeof opsLowStock==='function')?(opsDashboardState.products||[]).filter(opsLowStock).length:0;
  if(low)items.push({count:low,label:`website item${low===1?'':'s'} low or out of stock`,go:'live-prices'});
  const unfinished=diIncompleteHistoryCount();
  if(!active.active&&unfinished)items.push({count:unfinished,label:`saved shipment${unfinished===1?'':'s'} still in progress`,go:'history'});
  return items;
}
function diPrimaryAction(){
  const active=diActiveManifestStats();
  if(active.active){
    if(active.unresolved)return {label:'Review Product Matches',go:'fixes'};
    if(active.unpriced)return {label:'Continue Pricing',go:'prices'};
    if(active.missingPhoto)return {label:'Continue Photos',go:'photos'};
    return {label:'Continue Shipment',go:'home'};
  }
  return {label:'New Shipment',go:'landing'};
}
function diEnsureDashboardBlocks(){
  const screen=document.getElementById('dashboard');if(!screen)return;
  const head=screen.querySelector('.ops-head');
  if(head&&!document.getElementById('diToday')){
    const today=document.createElement('section');today.id='diToday';today.className='card di-today';head.insertAdjacentElement('afterend',today);
  }
  const metrics=document.getElementById('opsMetrics');
  if(metrics&&!document.getElementById('diSnapshot')){
    const snap=document.createElement('section');snap.id='diSnapshot';snap.className='di-snapshot';metrics.insertAdjacentElement('afterend',snap);
  }
  const bottom=screen.querySelector('.ops-bottom-grid');
  if(bottom&&!document.getElementById('diMore')){
    const more=document.createElement('div');more.id='diMore';more.className='ops-grid di-more';bottom.insertAdjacentElement('afterend',more);
  }
}
function diRenderToday(){
  const wrap=document.getElementById('diToday');if(!wrap)return;
  const items=diAttentionItems(),action=diPrimaryAction(),active=diActiveManifestStats();
  const total=items.reduce((sum,x)=>sum+x.count,0);
  const status=opsDashboardState?.source==='woocommerce-api'?'WooCommerce connected':opsDashboardState?.source==='public-site'?'Live website connected · read only':'Website connection loading';
  wrap.innerHTML=`<div class="di-today-copy"><div class="eyebrow">${diGreeting()} 👋</div><strong>${total?`${total} thing${total===1?'':'s'} need attention`:'Everything looks caught up'}</strong><p>${active.active?`${escapeHtml(state.shipmentName||'Current shipment')} is in progress.`:'No active shipment is blocking you right now.'} <span class="di-connection">${escapeHtml(status)}</span></p>${items.length?`<div class="di-attention-chips">${items.slice(0,4).map(x=>`<button data-di-go="${x.go}"><b>${x.count}</b> ${escapeHtml(x.label)}</button>`).join('')}</div>`:'<div class="di-all-good">✓ No shipment issues need attention</div>'}</div><button class="btn primary di-main-action" data-di-go="${action.go}">${escapeHtml(action.label)} →</button>`;
  wrap.querySelectorAll('[data-di-go]').forEach(btn=>btn.onclick=()=>show(btn.dataset.diGo));
}
function diRenderSnapshot(){
  const wrap=document.getElementById('diSnapshot');if(!wrap)return;
  const active=diActiveManifestStats(),websiteValue=diWebsiteValue(),products=opsDashboardState?.products||[],isApi=opsDashboardState?.source==='woocommerce-api';
  const newCount=products.filter(p=>(p.categories||[]).some(c=>/new appliance/i.test(c.name||''))).length;
  const scratchCount=products.filter(p=>(p.categories||[]).some(c=>/scratch|dent/i.test(c.name||''))).length;
  const usedCount=products.filter(p=>(p.categories||[]).some(c=>/used appliance/i.test(c.name||''))).length;
  wrap.innerHTML=`<div class="card di-value-card"><div class="eyebrow">Website value</div><strong>${websiteValue?money(websiteValue):'—'}</strong><span>${isApi?'Based on current prices and tracked quantities where available':'Sum of visible listing prices · exact unit value needs WooCommerce stock data'}</span></div><div class="card di-value-card"><div class="eyebrow">Current shipment</div><strong>${active.active&&active.pricedUnits?money(active.potentialProfit):'—'}</strong><span>${active.active?`Potential gross profit on ${active.pricedUnits} priced unit${active.pricedUnits===1?'':'s'} before labor, delivery, repairs, fees, and other expenses`:'Start a shipment to see pricing potential'}</span></div><div class="card di-value-card"><div class="eyebrow">Inventory by condition</div><div class="di-condition-row"><b>${newCount}</b><span>New</span><b>${scratchCount}</b><span>Scratch & Dent</span><b>${usedCount}</b><span>Used</span></div><small>${products.length} live listing${products.length===1?'':'s'} currently visible</small></div>`;
}
function diProductRow(p,label=''){
  return `<div class="di-product-row"><span class="di-product-img">${p.image?`<img src="${escAttr(p.image)}" alt="">`:'📦'}</span><div><strong>${escapeHtml(p.name||'Website item')}</strong><small>${escapeHtml(p.sku||label||'Live website listing')}</small></div><b>${diCurrentPrice(p)?money(diCurrentPrice(p)):'—'}</b></div>`;
}
function diRenderMore(){
  const wrap=document.getElementById('diMore');if(!wrap)return;
  const products=opsDashboardState?.products||[],active=diActiveManifestStats(),dated=products.filter(p=>p.date_created&&opsDate(p.date_created)).sort((a,b)=>opsDate(b.date_created)-opsDate(a.date_created));
  const recent=dated.length?dated.slice(0,6):products.slice(0,6);
  const now=Date.now(),aged=dated.filter(p=>(now-opsDate(p.date_created).getTime())/(86400000)>=30).sort((a,b)=>opsDate(a.date_created)-opsDate(b.date_created)).slice(0,6);
  const audit=diReadPriceAudit().slice(0,5);
  const missing=[];
  if(active.unresolved)missing.push([active.unresolved,'Product lookups need attention','fixes']);
  if(active.unpriced)missing.push([active.unpriced,'Models missing Premier price','prices']);
  if(active.missingPhoto)missing.push([active.missingPhoto,'Units missing listing image','photos']);
  wrap.innerHTML=`<section class="card ops-panel"><div class="ops-panel-head"><div><div class="eyebrow">Website inventory</div><strong>${dated.length?'Recently added':'Current listings'}</strong></div><button class="ops-link" data-di-go="live-prices">View store →</button></div><div class="di-product-list">${recent.length?recent.map(p=>diProductRow(p,dated.length?'':'Current')).join(''):'<div class="ops-empty">No website inventory loaded yet.</div>'}</div></section><section class="card ops-panel"><div class="ops-panel-head"><div><div class="eyebrow">Shipment quality</div><strong>Missing information</strong></div></div>${missing.length?`<div class="di-missing">${missing.map(([count,label,go])=>`<button data-di-go="${go}"><b>${count}</b><span>${escapeHtml(label)}</span><i>›</i></button>`).join('')}</div>`:'<div class="ops-good">✓ Current shipment information looks complete.</div>'}<div class="di-divider"></div><div class="ops-panel-head di-subhead"><div><div class="eyebrow">Inventory age</div><strong>30+ days online</strong></div></div>${opsDashboardState?.source==='woocommerce-api'?(aged.length?`<div class="di-product-list">${aged.map(p=>diProductRow(p,`${Math.floor((now-opsDate(p.date_created).getTime())/86400000)} days`)).join('')}</div>`:'<div class="ops-good">✓ No 30+ day listings found.</div>'):'<div class="ops-empty">Listing age becomes available when the WooCommerce API is connected.</div>'}</section><section class="card ops-panel di-price-audit"><div class="ops-panel-head"><div><div class="eyebrow">Pricing activity</div><strong>Recent price changes</strong></div><button class="ops-link" data-di-go="live-prices">Manage prices →</button></div>${audit.length?`<div class="di-audit-list">${audit.map(row=>{const before=row.beforeSale||row.beforeRegular,after=row.afterSale||row.afterRegular;return `<div><span>🏷️</span><div><strong>${escapeHtml(row.name)}</strong><small>${row.model?escapeHtml(row.model)+' · ':''}${new Date(row.at).toLocaleString()}</small></div><b>${before?money(before):'—'} → ${after?money(after):'—'}</b></div>`;}).join('')}</div>`:'<div class="ops-empty">Price changes made through Premier Intake will appear here.</div>'}</section><section class="card ops-panel"><div class="ops-panel-head"><div><div class="eyebrow">Quick actions</div><strong>Common tasks</strong></div></div><div class="di-quick-actions"><button data-di-go="landing">📦 <span><b>New Shipment</b><small>Import another manifest</small></span></button><button data-di-go="live-prices">🏷️ <span><b>Store Prices</b><small>Check current website prices</small></span></button><button data-di-go="history">🗂️ <span><b>History</b><small>Open saved shipments</small></span></button>${active.active?'<button data-di-go="home">▶ <span><b>Continue Shipment</b><small>Return to current work</small></span></button>':''}</div></section>`;
  wrap.querySelectorAll('[data-di-go]').forEach(btn=>btn.onclick=()=>show(btn.dataset.diGo));
}
function renderDashboardInsights(){diEnsureDashboardBlocks();diRenderToday();diRenderSnapshot();diRenderMore();}

const diBaseRenderOperationsDashboard=renderOperationsDashboard;
renderOperationsDashboard=function(){diBaseRenderOperationsDashboard();renderDashboardInsights();};

// Record price changes made through Premier Intake so Dad can see a simple audit trail.
if(typeof updateLiveWebsiteProduct==='function'){
  const diBaseUpdateLiveWebsiteProduct=updateLiveWebsiteProduct;
  updateLiveWebsiteProduct=async function(button){
    const row=button?.closest?.('.lsp-row'),id=Number(row?.dataset?.productId),product=liveStoreState?.products?.find?.(p=>Number(p.id)===id);
    const before=product?{regular:product.regular_price,sale:product.sale_price,name:product.name,model:product.sku}:null;
    const result=await diBaseUpdateLiveWebsiteProduct(button);
    if(before&&product)diLogPriceChange({name:before.name,model:before.model,beforeRegular:before.regular,beforeSale:before.sale,afterRegular:product.regular_price,afterSale:product.sale_price});
    if(currentScreen==='dashboard')renderDashboardInsights();return result;
  };
}
if(typeof syncWebsitePrice==='function'){
  const diBaseSyncWebsitePrice=syncWebsitePrice;
  syncWebsitePrice=async function(model,regularPrice,salePrice,button=null){
    const g=groups().find(x=>x.model===model),u=g?state.units[g.indexes[0]]:null,before={regular:u?.retail,sale:u?.premier,name:g?listingData(g).title:model};
    const result=await diBaseSyncWebsitePrice(model,regularPrice,salePrice,button);
    diLogPriceChange({name:before.name,model,beforeRegular:before.regular,beforeSale:before.sale,afterRegular:regularPrice,afterSale:salePrice});
    return result;
  };
}

const diCss=document.createElement('style');diCss.textContent=`
.di-today{margin:14px 0;padding:20px;display:flex;align-items:center;justify-content:space-between;gap:22px;background:linear-gradient(135deg,#fff,#f5f9fc);border-color:#cbdbe8}.di-today-copy>strong{display:block;font-size:25px;line-height:1.1;margin-top:4px}.di-today-copy>p{margin:7px 0 0;color:var(--muted);font-size:12px}.di-connection{font-weight:800;color:var(--navy)}.di-main-action{min-width:220px}.di-attention-chips{display:flex;flex-wrap:wrap;gap:7px;margin-top:13px}.di-attention-chips button{border:1px solid #d9e1e7;background:#fff;border-radius:999px;padding:7px 10px;font-size:10px;color:#46535f}.di-attention-chips button b{color:var(--navy);font-size:12px;margin-right:3px}.di-all-good{display:inline-block;margin-top:13px;padding:7px 10px;border-radius:999px;background:var(--goodbg);color:var(--good);font-size:10px;font-weight:900}.di-snapshot{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin:0 0 12px}.di-value-card{padding:15px}.di-value-card>strong{display:block;font-size:24px;margin-top:4px}.di-value-card>span,.di-value-card>small{display:block;color:var(--muted);font-size:9px;line-height:1.4;margin-top:5px}.di-condition-row{display:grid;grid-template-columns:auto 1fr auto 1fr auto 1fr;gap:5px 7px;align-items:baseline;margin-top:8px}.di-condition-row b{font-size:19px}.di-condition-row span{font-size:9px;color:var(--muted)}.di-more{grid-template-columns:repeat(2,minmax(0,1fr));margin-bottom:18px}.di-product-list{display:grid;gap:7px}.di-product-row{display:grid;grid-template-columns:42px 1fr auto;gap:9px;align-items:center;padding:7px 0;border-bottom:1px solid var(--line)}.di-product-row:last-child{border-bottom:0}.di-product-img{width:42px;height:42px;border-radius:9px;background:#f4f6f8;display:grid;place-items:center;overflow:hidden}.di-product-img img{width:100%;height:100%;object-fit:contain;padding:3px}.di-product-row strong{display:block;font-size:11px;line-height:1.25}.di-product-row small{display:block;color:var(--muted);font-size:8px;margin-top:2px}.di-product-row>b{font-size:11px}.di-missing{display:grid;gap:7px}.di-missing button{display:grid;grid-template-columns:34px 1fr auto;gap:9px;align-items:center;border:1px solid var(--line);background:#fff;border-radius:11px;padding:9px;text-align:left}.di-missing button>b{width:30px;height:30px;border-radius:999px;background:#fff4dc;color:#8b5c00;display:grid;place-items:center}.di-missing span{font-size:10px;font-weight:800}.di-missing i{font-style:normal;font-size:18px;color:#9aa5af}.di-divider{height:1px;background:var(--line);margin:15px 0}.di-subhead{margin-bottom:8px}.di-audit-list{display:grid;gap:7px}.di-audit-list>div{display:grid;grid-template-columns:28px 1fr auto;gap:8px;align-items:center;padding:7px 0;border-bottom:1px solid var(--line)}.di-audit-list>div:last-child{border-bottom:0}.di-audit-list strong{display:block;font-size:10px}.di-audit-list small{display:block;color:var(--muted);font-size:8px;margin-top:2px}.di-audit-list b{font-size:10px}.di-quick-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.di-quick-actions button{border:1px solid var(--line);background:#fff;border-radius:12px;padding:11px;display:flex;align-items:center;gap:9px;text-align:left;font-size:18px}.di-quick-actions span b{display:block;font-size:11px}.di-quick-actions span small{display:block;color:var(--muted);font-size:8px;margin-top:2px}@media(max-width:820px){.di-snapshot,.di-more{grid-template-columns:1fr}.di-today{flex-direction:column;align-items:stretch}.di-main-action{min-width:0}.di-condition-row{grid-template-columns:auto 1fr auto 1fr auto 1fr}}@media(max-width:480px){.di-today-copy>strong{font-size:21px}.di-quick-actions{grid-template-columns:1fr}.di-condition-row{grid-template-columns:auto 1fr}.di-snapshot{gap:8px}}
`;document.head.appendChild(diCss);

if(document.getElementById('dashboard'))renderDashboardInsights();
