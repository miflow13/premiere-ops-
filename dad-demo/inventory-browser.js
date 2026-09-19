const PREMIER_INVENTORY_BROWSER_VERSION=1;

const INVENTORY_BROWSER_VIEWS={
  all:{title:'Inventory',eyebrow:'All inventory',description:'Browse every published appliance currently on the website.'},
  new:{title:'New Inventory',eyebrow:'New appliances',description:'Browse appliances listed as new.'},
  used:{title:'Used Inventory',eyebrow:'Used appliances',description:'Browse appliances listed as used.'},
  scratch:{title:'Scratch & Dent',eyebrow:'Scratch & dent',description:'Browse scratch-and-dent inventory currently online.'},
  week:{title:'Added This Week',eyebrow:'Recent inventory',description:'Browse products published during the last 7 days.'}
};
let inventoryBrowserView='all';
let inventoryBrowserQuery='';

function inventoryCategoryNames(product){
  return (product?.categories||[]).map(category=>String(category?.name||'').trim()).filter(Boolean);
}
function inventoryHasCategory(product,matcher){
  return inventoryCategoryNames(product).some(name=>matcher.test(name));
}
function inventoryMatchesView(product,view=inventoryBrowserView){
  if(view==='new')return inventoryHasCategory(product,/^new(?:\s+appliances?)?$|new appliance/i);
  if(view==='used')return inventoryHasCategory(product,/^used(?:\s+appliances?)?$|used appliance/i);
  if(view==='scratch')return inventoryHasCategory(product,/scratch|dent/i);
  if(view==='week'){
    const date=typeof opsDate==='function'?opsDate(product?.date_created):new Date(product?.date_created||0);
    const cutoff=typeof opsWeekStart==='function'?opsWeekStart():(()=>{const d=new Date();d.setDate(d.getDate()-7);return d;})();
    return date&&!Number.isNaN(date.getTime())&&date>=cutoff;
  }
  return true;
}
function inventoryBrowserProducts(){
  const query=inventoryBrowserQuery.toLowerCase().trim();
  return [...(opsDashboardState?.products||[])]
    .filter(product=>inventoryMatchesView(product))
    .filter(product=>{
      if(!query)return true;
      const haystack=[
        product.name,
        product.sku,
        ...inventoryCategoryNames(product)
      ].filter(Boolean).join(' ').toLowerCase();
      return haystack.includes(query);
    })
    .sort((a,b)=>{
      const ad=typeof opsDate==='function'?opsDate(a.date_created):new Date(a.date_created||0);
      const bd=typeof opsDate==='function'?opsDate(b.date_created):new Date(b.date_created||0);
      return (bd?.getTime?.()||0)-(ad?.getTime?.()||0);
    });
}
function inventoryBrowserPrice(product){
  const sale=String(product?.sale_price||'').trim(),regular=String(product?.regular_price||'').trim(),current=String(product?.price||'').trim();
  if(sale&&regular)return `<span class="ib-old-price">${money(regular)}</span><strong>${money(sale)}</strong>`;
  return `<strong>${money(current||regular)}</strong>`;
}
function inventoryBrowserDate(product){
  const date=typeof opsDate==='function'?opsDate(product?.date_created):new Date(product?.date_created||0);
  if(!date||Number.isNaN(date.getTime()))return '';
  return date.toLocaleDateString(undefined,{month:'short',day:'numeric'});
}
function ensureInventoryBrowser(){
  const main=document.querySelector('main');if(!main)return null;
  let screen=document.getElementById('inventory-browser');
  if(screen)return screen;
  screen=document.createElement('section');
  screen.id='inventory-browser';
  screen.className='screen';
  screen.innerHTML=`
    <div class="ib-head">
      <button class="back" id="inventoryBrowserBack">‹</button>
      <div class="ib-head-copy"><div class="eyebrow" id="inventoryBrowserEyebrow">Inventory</div><h2 id="inventoryBrowserTitle">Inventory</h2><p id="inventoryBrowserDescription"></p></div>
      <button class="btn secondary compact" id="inventoryBrowserRefresh">↻ Refresh</button>
    </div>
    <div class="ib-tabs" id="inventoryBrowserTabs">
      <button data-view="all">All Inventory</button>
      <button data-view="new">New</button>
      <button data-view="used">Used</button>
      <button data-view="scratch">Scratch & Dent</button>
      <button data-view="week">Added This Week</button>
    </div>
    <div class="card ib-toolbar">
      <div class="field"><label>Search this inventory</label><input id="inventoryBrowserSearch" type="search" placeholder="Search name, model / SKU, or category"></div>
      <div class="ib-summary"><strong id="inventoryBrowserCount">0</strong><span id="inventoryBrowserCountLabel">products</span></div>
    </div>
    <div id="inventoryBrowserNotice"></div>
    <div id="inventoryBrowserGrid" class="ib-grid"></div>`;
  main.appendChild(screen);
  screen.querySelector('#inventoryBrowserBack').onclick=()=>show('dashboard');
  screen.querySelector('#inventoryBrowserRefresh').onclick=()=>openInventoryBrowser(inventoryBrowserView,{refresh:true});
  screen.querySelector('#inventoryBrowserSearch').oninput=event=>{inventoryBrowserQuery=event.target.value;renderInventoryBrowser();};
  screen.querySelectorAll('[data-view]').forEach(button=>button.onclick=()=>openInventoryBrowser(button.dataset.view));
  return screen;
}
function inventoryBrowserCard(product){
  const categories=inventoryCategoryNames(product);
  const image=String(product?.image||product?.images?.[0]?.src||'').trim();
  const date=inventoryBrowserDate(product);
  return `<article class="card ib-card" data-product-id="${Number(product?.id)||0}">
    <div class="ib-image">${image?`<img src="${escAttr(image)}" alt="${escAttr(product.name||'Appliance')}" onerror="this.closest('.ib-image').classList.add('missing');this.remove()">`:'<span>📦</span>'}</div>
    <div class="ib-copy">
      <div class="ib-tags">${categories.slice(0,2).map(category=>`<span>${escapeHtml(category)}</span>`).join('')}${date?`<time>Added ${escapeHtml(date)}</time>`:''}</div>
      <strong>${escapeHtml(product?.name||'Untitled product')}</strong>
      <small>Model / SKU: ${escapeHtml(product?.sku||'No SKU')}</small>
    </div>
    <div class="ib-price">${inventoryBrowserPrice(product)}</div>
    <div class="ib-actions">
      ${product?.permalink?`<a href="${escAttr(product.permalink)}" target="_blank" rel="noopener">View site ↗</a>`:''}
      <button class="btn secondary compact ib-edit" data-id="${Number(product?.id)||0}">Edit Listing</button>
    </div>
  </article>`;
}
function renderInventoryBrowser(){
  const screen=ensureInventoryBrowser();if(!screen)return;
  const view=INVENTORY_BROWSER_VIEWS[inventoryBrowserView]||INVENTORY_BROWSER_VIEWS.all;
  screen.querySelector('#inventoryBrowserEyebrow').textContent=view.eyebrow;
  screen.querySelector('#inventoryBrowserTitle').textContent=view.title;
  screen.querySelector('#inventoryBrowserDescription').textContent=view.description;
  screen.querySelectorAll('#inventoryBrowserTabs [data-view]').forEach(button=>button.classList.toggle('active',button.dataset.view===inventoryBrowserView));

  const products=inventoryBrowserProducts(),grid=screen.querySelector('#inventoryBrowserGrid'),notice=screen.querySelector('#inventoryBrowserNotice');
  screen.querySelector('#inventoryBrowserCount').textContent=products.length;
  screen.querySelector('#inventoryBrowserCountLabel').textContent=products.length===1?'product':'products';

  if(opsDashboardState?.loading&&!opsDashboardState?.products?.length){
    notice.innerHTML='';grid.innerHTML='<div class="card ib-empty"><strong>Loading inventory…</strong><p>Reading current website products.</p></div>';return;
  }
  if(opsDashboardState?.error&&!opsDashboardState?.products?.length){
    notice.innerHTML=`<div class="note bad-note"><strong>Inventory could not load:</strong> ${escapeHtml(opsDashboardState.error)}</div>`;grid.innerHTML='';return;
  }
  notice.innerHTML='';
  if(!products.length){
    grid.innerHTML=`<div class="card ib-empty"><strong>No matching products</strong><p>${inventoryBrowserQuery?'Try a different search.':'There are no products in this inventory view right now.'}</p></div>`;
    return;
  }
  grid.innerHTML=products.map(inventoryBrowserCard).join('');
  grid.querySelectorAll('.ib-edit').forEach(button=>button.onclick=()=>inventoryBrowserEditListing(products.find(product=>Number(product.id)===Number(button.dataset.id))));
}
async function inventoryBrowserEditListing(product){
  if(!product)return;
  if(typeof ensureLiveStoreScreen==='function')ensureLiveStoreScreen();
  const query=String(product.sku||product.name||'').trim();
  if(typeof liveStoreState!=='undefined'){
    liveStoreState.query=query;
    liveStoreState.status='publish';
  }
  const search=document.getElementById('livePriceSearch'),filter=document.getElementById('livePriceFilter');
  if(search)search.value=query;
  if(filter)filter.value='publish';
  show('live-prices');
  if(typeof loadLiveStorePrices==='function')await loadLiveStorePrices(true);
}
async function openInventoryBrowser(view='all',{refresh=false}={}){
  inventoryBrowserView=INVENTORY_BROWSER_VIEWS[view]?view:'all';
  inventoryBrowserQuery='';
  const screen=ensureInventoryBrowser();
  if(screen){
    const search=screen.querySelector('#inventoryBrowserSearch');if(search)search.value='';
  }
  show('inventory-browser');
  renderInventoryBrowser();
  if(typeof loadOperationsDashboard==='function'){
    const stale=!opsDashboardState?.lastLoaded||Date.now()-opsDashboardState.lastLoaded>60000;
    if(refresh||stale||!opsDashboardState?.products?.length)await loadOperationsDashboard(Boolean(refresh));
  }
  renderInventoryBrowser();
}
window.openInventoryBrowser=openInventoryBrowser;

window.premierRuntime?.on('render:operations-dashboard:after',()=>{
  if(currentScreen==='inventory-browser')renderInventoryBrowser();
});
window.premierRuntime?.on('route:after',({to})=>{
  if(to==='inventory-browser')renderInventoryBrowser();
});

ensureInventoryBrowser();
