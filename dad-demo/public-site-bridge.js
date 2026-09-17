const PUBLIC_SITE_CACHE_MS=5*60*1000;
let publicSiteCache={loadedAt:0,data:null};
let wooApiCapabilities={configured:false,writable:false};

async function fetchPublicSiteInventory(force=false){
  if(!force&&publicSiteCache.data&&Date.now()-publicSiteCache.loadedAt<PUBLIC_SITE_CACHE_MS)return publicSiteCache.data;
  const response=await fetch('/api/public_inventory');
  const result=await response.json();
  if(!response.ok||result.error)throw new Error(result.error||`Public website request failed (${response.status})`);
  publicSiteCache={loadedAt:Date.now(),data:result};
  return result;
}
async function wooBackendAvailable(){
  try{
    const response=await fetch('/api/products?page=1&per_page=1&status=publish');
    const result=await response.json();
    wooApiCapabilities={configured:Boolean(response.ok&&result.configured),writable:Boolean(response.ok&&result.configured&&result.writable)};
    return wooApiCapabilities.configured;
  }catch{return false;}
}

// ---- Live Store Prices: Woo API when connected, otherwise read the real public website. ----
const psbBaseLoadLiveStorePrices=loadLiveStorePrices;
loadLiveStorePrices=async function(reset=true){
  ensureLiveStoreScreen();
  const connected=await wooBackendAvailable();
  if(connected){liveStoreState.writable=wooApiCapabilities.writable;liveStoreState.source='woocommerce-api';return psbBaseLoadLiveStorePrices(reset);}
  if(liveStoreState.loading)return;
  liveStoreState.loading=true;liveStoreState.writable=false;liveStoreState.source='public-site';
  const status=document.getElementById('livePriceStatus'),meta=document.getElementById('livePriceMeta'),notice=document.getElementById('livePriceNotice'),more=document.getElementById('loadMoreLivePrices');
  status.textContent='Reading Premier website inventory…';meta.textContent='';notice.innerHTML='';more.style.display='none';
  try{
    const result=await fetchPublicSiteInventory(reset);
    let rows=result.products||[];
    if(liveStoreState.status!=='publish'&&liveStoreState.status!=='any')rows=[];
    if(liveStoreState.query){
      const q=liveStoreState.query.toLowerCase();
      rows=rows.filter(p=>[p.name,p.sku,...(p.categories||[]).map(c=>c.name)].join(' ').toLowerCase().includes(q));
    }
    liveStoreState.configured=true;liveStoreState.loaded=true;liveStoreState.page=1;liveStoreState.totalPages=1;liveStoreState.total=rows.length;liveStoreState.products=rows;
    status.textContent=`${rows.length} live website listing${rows.length===1?'':'s'}`;
    meta.textContent='Read directly from premierappliancesolution.com';
    notice.innerHTML='<div class="note"><strong>Live website connection:</strong> current inventory and prices are being read directly from the public Premier website. Price editing is read-only until the WooCommerce API credentials are connected.</div>';
  }catch(error){
    liveStoreState.products=[];liveStoreState.total=0;liveStoreState.configured=true;status.textContent='Could not read Premier website';notice.innerHTML=`<div class="note bad-note"><strong>Website scrape failed:</strong> ${escapeHtml(error.message)}</div>`;
  }finally{liveStoreState.loading=false;renderLiveStoreRows();}
};

const psbBaseRenderLiveStoreRows=renderLiveStoreRows;
renderLiveStoreRows=function(){
  psbBaseRenderLiveStoreRows();
  if(liveStoreState.source!=='public-site'&&liveStoreState.writable!==false)return;
  document.querySelectorAll('#livePriceList .lsp-row').forEach(row=>{
    const readOnlyMessage=liveStoreState.source==='public-site'?'Connect the WooCommerce API to edit live prices':'Read-only WooCommerce connection. Live writes are intentionally locked.';
    row.querySelectorAll('input').forEach(input=>{input.readOnly=true;input.title=readOnlyMessage;});
    const button=row.querySelector('.lsp-update');if(button){button.disabled=true;button.textContent=liveStoreState.source==='public-site'?'Connect WooCommerce to Edit':'Read Only';}
  });
};
const psbBaseUpdateLiveWebsiteProduct=updateLiveWebsiteProduct;
updateLiveWebsiteProduct=async function(button){
  if(liveStoreState.source==='public-site'){toast('Live price editing will turn on when the WooCommerce API is connected');return;}
  if(liveStoreState.writable===false){toast('WooCommerce is connected read-only. Live writes are still locked.');return;}
  return psbBaseUpdateLiveWebsiteProduct(button);
};

// ---- Operations dashboard: use scraped website listings now, richer Woo data later. ----
const psbBaseLoadOperationsDashboard=loadOperationsDashboard;
loadOperationsDashboard=async function(force=false){
  ensureOperationsDashboard();
  const connected=await wooBackendAvailable();
  if(connected){opsDashboardState.source='woocommerce-api';opsDashboardState.writable=wooApiCapabilities.writable;return psbBaseLoadOperationsDashboard(force);}
  if(opsDashboardState.loading)return;
  if(opsDashboardState.lastLoaded&&!force&&Date.now()-opsDashboardState.lastLoaded<60000){renderOperationsDashboard();return;}
  opsDashboardState.loading=true;opsDashboardState.error='';opsDashboardState.source='public-site';opsDashboardState.writable=false;
  const refresh=document.getElementById('opsRefresh');if(refresh){refresh.disabled=true;refresh.textContent='Refreshing…';}
  try{
    const result=await fetchPublicSiteInventory(force);
    opsDashboardState.products=result.products||[];
    // Treat public listings as connected/readable data; write access is tracked separately.
    opsDashboardState.configured=true;
    opsDashboardState.total=Number(result.total)||opsDashboardState.products.length;
    opsDashboardState.totalPages=1;
    opsDashboardState.lastLoaded=Date.now();
    opsDashboardState.publicCategoryCounts=result.category_counts||{};
    opsDashboardState.publicErrors=result.errors||[];
  }catch(error){opsDashboardState.error=error.message;opsDashboardState.products=[];opsDashboardState.total=0;opsDashboardState.configured=false;}
  finally{opsDashboardState.loading=false;if(refresh){refresh.disabled=false;refresh.textContent='Refresh Dashboard';}renderOperationsDashboard();}
};

const psbBaseRenderOperationsDashboard=renderOperationsDashboard;
renderOperationsDashboard=function(){
  psbBaseRenderOperationsDashboard();
  if(opsDashboardState.source!=='public-site')return;
  const notice=document.getElementById('opsConnectionNotice');
  if(notice&&!opsDashboardState.error)notice.innerHTML='<div class="note"><strong>Live public website data:</strong> dashboard inventory and prices are being read from premierappliancesolution.com now. Exact physical stock quantities and write actions will become available when the WooCommerce API is connected.</div>';
  const cards=[...document.querySelectorAll('#opsMetrics .ops-metric')];
  if(cards[1]){
    const value=cards[1].querySelector('strong'),label=cards[1].querySelector('b'),note=cards[1].querySelector('small');
    if(value)value.textContent=String(opsDashboardState.total||0);
    if(label)label.textContent='Website inventory listings';
    if(note)note.textContent='Current listings scraped from the live Premier website';
  }
  if(cards[2]){
    const value=cards[2].querySelector('strong'),label=cards[2].querySelector('b'),note=cards[2].querySelector('small');
    if(value)value.textContent='—';if(label)label.textContent='Low stock';if(note)note.textContent='Exact quantities are not exposed on the public website';
  }
  const meta=document.getElementById('opsBreakdownMeta');if(meta)meta.textContent=`${opsDashboardState.total||0} live website listings`;
  document.querySelectorAll('#opsBreakdown .ops-bar-row span').forEach(span=>{span.textContent=span.textContent.replace(/tracked units?/gi,'listings');});
  const low=document.getElementById('opsLowStock');if(low)low.innerHTML='<div class="ops-empty">The public store shows what is listed, but not exact quantity-on-hand. Low-stock alerts will become exact when WooCommerce stock data is connected.</div>';
  const weekly=document.querySelectorAll('#opsWeeklyActivity .ops-weekly > div');if(weekly[1]){const value=weekly[1].querySelector('strong');if(value)value.textContent='—';const label=weekly[1].querySelector('span');if(label)label.textContent='website additions (API needed for dates)';}
};

// Refresh the two website-backed areas if this script loads while either is visible.
if(currentScreen==='dashboard')loadOperationsDashboard(true);
if(currentScreen==='live-prices')loadLiveStorePrices(true);
