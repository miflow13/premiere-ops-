const PREMIER_INVENTORY_BROWSER_VERSION=2;

const INVENTORY_BROWSER_VIEWS={
  all:{title:'Inventory',eyebrow:'All inventory',description:'Browse and update website inventory in one place.'},
  new:{title:'New Inventory',eyebrow:'New appliances',description:'Browse appliances listed as new.'},
  used:{title:'Used Inventory',eyebrow:'Used appliances',description:'Browse appliances listed as used.'},
  scratch:{title:'Scratch & Dent',eyebrow:'Scratch & dent',description:'Browse scratch-and-dent inventory currently online.'},
  week:{title:'Added This Week',eyebrow:'Recent inventory',description:'Browse products published during the last 7 days.'}
};
let inventoryBrowserView='all';
let inventoryBrowserQuery='';
let inventoryBrowserSearchTimer=null;
let inventoryBrowserStatus='publish';
let inventoryBrowserOrigin='dashboard';

function inventoryCategoryNames(product){
  return (product?.categories||[]).map(category=>String(category?.name||'').trim()).filter(Boolean);
}
function inventoryHasCategory(product,matcher){return inventoryCategoryNames(product).some(name=>matcher.test(name));}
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
  return inventoryProducts({status:inventoryBrowserStatus})
    .filter(product=>inventoryMatchesView(product))
    .filter(product=>!query||[product.name,product.sku,...inventoryCategoryNames(product)].filter(Boolean).join(' ').toLowerCase().includes(query))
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
  return !date||Number.isNaN(date.getTime())?'':date.toLocaleDateString(undefined,{month:'short',day:'numeric'});
}
const INVENTORY_STOCK_LABELS={instock:'In stock',outofstock:'Out of stock',onbackorder:'On backorder'};
const INVENTORY_STATUS_LABELS={publish:'Live',draft:'Draft',pending:'Pending',private:'Private'};
function inventoryBrowserStock(product){
  if(product?.manage_stock&&product.stock_quantity!==null&&product.stock_quantity!==undefined)return `${product.stock_quantity} in stock`;
  const status=String(product?.stock_status||'');
  return INVENTORY_STOCK_LABELS[status]||status.replace(/_/g,' ')||'Stock status unavailable';
}

function ensureInventoryBrowser(){
  const main=document.querySelector('main');if(!main)return null;
  let screen=document.getElementById('inventory-browser');
  if(screen)return screen;
  screen=document.createElement('section');
  screen.id='inventory-browser';screen.className='screen';
  screen.innerHTML=`
    <div class="ib-head">
      <button class="back" id="inventoryBrowserBack">‹</button>
      <div class="ib-head-copy"><div class="eyebrow" id="inventoryBrowserEyebrow">Inventory</div><h2 id="inventoryBrowserTitle">Inventory</h2><p id="inventoryBrowserDescription"></p></div>
      <button class="btn secondary compact" id="inventoryBrowserRefresh">↻ Refresh</button>
    </div>
    <div class="ib-tabs" id="inventoryBrowserTabs">
      <button data-view="all">All Inventory</button><button data-view="new">New</button><button data-view="used">Used</button><button data-view="scratch">Scratch & Dent</button><button data-view="week">Added This Week</button>
    </div>
    <div class="card ib-toolbar">
      <div class="field"><label>Search this inventory</label><input id="inventoryBrowserSearch" type="search" placeholder="Search by name, model #, or category"></div>
      <div class="field ib-status-field"><label>Website status</label><select id="inventoryBrowserStatus"><option value="publish">Published</option><option value="draft">Draft</option><option value="pending">Pending</option><option value="private">Private</option><option value="any">All</option></select></div>
      <div class="ib-summary"><strong id="inventoryBrowserCount">0</strong><span id="inventoryBrowserCountLabel">products</span></div>
    </div>
    <div id="inventoryAccess"></div><div id="inventoryBrowserNotice"></div>
    <details class="card ib-tools"><summary>Inventory tools</summary><div><button class="btn secondary compact" id="lpeFillDescriptions">✨ Fill Missing Descriptions</button><button class="btn secondary compact" id="lpeCleanTitles">🧹 Clean Retailer Names</button><button class="btn secondary compact" id="lpeRepairCategories">🗂 Repair Website Categories</button></div></details>
    <div id="inventoryBrowserGrid" class="ib-grid"></div>`;
  main.appendChild(screen);
  screen.querySelector('#inventoryBrowserBack').onclick=()=>show(inventoryBrowserOrigin||'dashboard');
  screen.querySelector('#inventoryBrowserRefresh').onclick=()=>loadInventoryProducts({status:inventoryBrowserStatus,force:true}).catch(()=>{}).finally(renderInventoryBrowser);
  // Re-rendering every card on each keystroke is slow on a phone with a large
  // catalogue; wait for a short pause in typing.
  screen.querySelector('#inventoryBrowserSearch').oninput=event=>{
    inventoryBrowserQuery=event.target.value;
    clearTimeout(inventoryBrowserSearchTimer);
    inventoryBrowserSearchTimer=setTimeout(renderInventoryBrowser,150);
  };
  screen.querySelector('#inventoryBrowserStatus').onchange=async event=>{
    inventoryBrowserStatus=event.target.value;renderInventoryBrowser();
    try{await loadInventoryProducts({status:inventoryBrowserStatus});}catch{}
    renderInventoryBrowser();
  };
  screen.querySelectorAll('[data-view]').forEach(button=>button.onclick=()=>{inventoryBrowserView=button.dataset.view;renderInventoryBrowser();});
  return screen;
}

function inventoryBrowserCard(product){
  const categories=inventoryCategoryNames(product),image=String(product?.image||product?.images?.[0]?.src||'').trim(),date=inventoryBrowserDate(product);
  const canRemove=typeof lpeWriteReady==='function'&&lpeWriteReady();
  const productId=Number(product?.id)||0;
  return `<article class="card ib-card" data-product-id="${productId}">
    <button type="button" class="ib-remove" data-id="${productId}" aria-label="Remove ${escAttr(product?.name||'listing')}" title="${canRemove?'Remove listing':'Live editing required to remove listing'}" ${canRemove?'':'disabled'}>×</button>
    <div class="ib-image">${image?`<img src="${escAttr(image)}" alt="${escAttr(product.name||'Appliance')}" loading="lazy" decoding="async" onerror="this.closest('.ib-image').classList.add('missing');this.remove()">`:'<span>📦</span>'}</div>
    <div class="ib-copy"><div class="ib-tags"><span class="ib-status">${escapeHtml(INVENTORY_STATUS_LABELS[product.status]||product.status||'')}</span>${categories.slice(0,2).map(category=>`<span>${escapeHtml(category)}</span>`).join('')}${date?`<time>Added ${escapeHtml(date)}</time>`:''}</div><strong>${escapeHtml(product?.name||'Untitled product')}</strong><small>Model # ${escapeHtml(product?.sku||'not set')}</small><small>${escapeHtml(inventoryBrowserStock(product))}</small></div>
    <div class="ib-price">${inventoryBrowserPrice(product)}</div>
    <div class="ib-actions">${product?.permalink?`<a href="${escAttr(product.permalink)}" target="_blank" rel="noopener">View site ↗</a>`:''}<button class="btn secondary compact ib-edit" data-id="${Number(product?.id)||0}">Edit Listing</button></div>
    ${typeof lpeEditorMarkup==='function'?lpeEditorMarkup(product):''}
  </article>`;
}

async function removeInventoryListing(product,button){
  const productId=Number(product?.id)||0;
  if(!productId)return;
  if(typeof lpeWriteReady!=='function'||!lpeWriteReady()){
    toast('Website editing is off, so listings can’t be removed right now.');
    return;
  }
  const name=String(product?.name||product?.sku||'this listing').trim();
  const confirmed=confirm(`Remove "${name}" from the website?\n\nIt goes to the website’s trash and can be restored later.`);
  if(!confirmed)return;
  if(window.premierRuntime?.check('website:product-write:guard',{button,product,productId,action:'trash'})===false)return;

  const previousLabel=button?.textContent||'×';
  if(button){
    button.disabled=true;
    button.textContent='…';
    button.setAttribute('aria-busy','true');
  }
  try{
    const response=await fetch('/api/product',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action:'trash',product_id:productId,model:product?.sku||''})
    });
    const result=await response.json();
    if(!response.ok||result.error)throw new Error(result.error||`Remove failed (${response.status})`);
    if(typeof inventoryRemoveProduct==='function')inventoryRemoveProduct(productId);
    if(typeof lpeDrafts!=='undefined')lpeDrafts.delete(productId);
    if(typeof lpeOpenEditors!=='undefined')lpeOpenEditors.delete(productId);
    window.premierRuntime?.emit('website:product-remove:after',{product,productId,result});
    renderInventoryBrowser();
    toast('Listing moved to Trash');
  }catch(error){
    if(button){
      button.disabled=false;
      button.textContent=previousLabel;
      button.removeAttribute('aria-busy');
    }
    toast(error.message||'Could not remove listing');
  }
}

function inventoryBrowserWireCard(card,product){
  const productId=Number(product.id)||0;
  const edit=card.querySelector('.ib-edit');
  if(edit)edit.onclick=()=>{
    lpeOpenEditors.clear();lpeOpenEditors.add(productId);renderInventoryBrowser();
    document.querySelector(`#inventoryBrowserGrid .ib-card[data-product-id="${productId}"] .lpe-editor`)?.scrollIntoView({block:'nearest'});
  };
  const remove=card.querySelector('.ib-remove');
  if(remove)remove.onclick=()=>{
    const current=inventoryProductById(productId);
    if(current)removeInventoryListing(current,remove);
  };
  if(typeof lpeWireEditor==='function')lpeWireEditor(card,product);
}
// Rebuilds one card in place (e.g. when its folded editor opens) instead of
// the whole grid. Returns the new card, or null after a full re-render.
function renderInventoryCard(productId){
  const id=Number(productId)||0;
  const old=document.querySelector(`#inventoryBrowserGrid .ib-card[data-product-id="${id}"]`);
  const product=inventoryProductById(id);
  if(!old||!product){renderInventoryBrowser();return null;}
  const holder=document.createElement('div');
  holder.innerHTML=inventoryBrowserCard(product);
  const card=holder.firstElementChild;
  old.replaceWith(card);
  inventoryBrowserWireCard(card,product);
  return card;
}
window.renderInventoryCard=renderInventoryCard;

function renderInventoryBrowser(){
  const screen=ensureInventoryBrowser();if(!screen)return;
  const view=INVENTORY_BROWSER_VIEWS[inventoryBrowserView]||INVENTORY_BROWSER_VIEWS.all;
  screen.querySelector('#inventoryBrowserEyebrow').textContent=view.eyebrow;
  screen.querySelector('#inventoryBrowserTitle').textContent=view.title;
  screen.querySelector('#inventoryBrowserDescription').textContent=view.description;
  screen.querySelector('#inventoryBrowserStatus').value=inventoryBrowserStatus;
  screen.querySelectorAll('#inventoryBrowserStatus option:not([value="publish"])').forEach(option=>option.disabled=!inventoryStoreState.supportsStatuses);
  screen.querySelectorAll('#inventoryBrowserTabs [data-view]').forEach(button=>button.classList.toggle('active',button.dataset.view===inventoryBrowserView));

  const products=inventoryBrowserProducts(),grid=screen.querySelector('#inventoryBrowserGrid'),notice=screen.querySelector('#inventoryBrowserNotice');
  screen.querySelector('#inventoryBrowserCount').textContent=products.length;
  screen.querySelector('#inventoryBrowserCountLabel').textContent=products.length===1?'product':'products';
  if(inventoryStoreState.loading&&inventoryStoreState.loadingStatus===inventoryBrowserStatus&&!inventoryProducts({status:inventoryBrowserStatus}).length){notice.innerHTML='';grid.innerHTML='<div class="card ib-empty"><strong>Loading inventory…</strong><p>Reading current website products.</p></div>';return;}
  if(inventoryStoreState.error&&!inventoryProducts({status:inventoryBrowserStatus}).length){notice.innerHTML=`<div class="note bad-note"><strong>Inventory could not load:</strong> ${escapeHtml(inventoryStoreState.error)}</div>`;grid.innerHTML='';return;}
  notice.innerHTML=inventoryStoreState.source==='public-site'?'<div class="note"><strong>Read-only:</strong> only live listings can be shown, and changes are off until the website is connected.</div>':'';
  if(!products.length){grid.innerHTML=`<div class="card ib-empty"><strong>No matching products</strong><p>${inventoryBrowserQuery?'Try a different search.':'There are no products in this inventory view right now.'}</p></div>`;if(typeof lpeWireInventoryTools==='function')lpeWireInventoryTools();return;}
  grid.innerHTML=products.map(inventoryBrowserCard).join('');
  grid.querySelectorAll('.ib-card').forEach(card=>{
    const product=inventoryProductById(card.dataset.productId);
    if(product)inventoryBrowserWireCard(card,product);
  });
  if(typeof lpeWireInventoryTools==='function')lpeWireInventoryTools();
  window.premierRuntime?.emit('render:inventory-browser:after',{products,view:inventoryBrowserView,status:inventoryBrowserStatus});
}

async function openInventoryBrowser(view='all',{refresh=false,status='publish',origin=currentScreen}={}){
  if(origin&&origin!=='inventory-browser')inventoryBrowserOrigin=origin;
  inventoryBrowserView=INVENTORY_BROWSER_VIEWS[view]?view:'all';
  inventoryBrowserStatus=inventoryStatus(status);
  inventoryBrowserQuery='';
  const screen=ensureInventoryBrowser();
  if(screen)screen.querySelector('#inventoryBrowserSearch').value='';
  show('inventory-browser');renderInventoryBrowser();
  try{await loadInventoryProducts({status:inventoryBrowserStatus,force:Boolean(refresh)});}catch{}
  renderInventoryBrowser();
}
window.openInventoryBrowser=openInventoryBrowser;

window.premierRuntime?.aliasRoute('live-prices','inventory-browser');
window.premierRuntime?.on('inventory:load:after',()=>{if(currentScreen==='inventory-browser')renderInventoryBrowser();});
window.premierRuntime?.on('inventory:product:updated',()=>{if(currentScreen==='inventory-browser')renderInventoryBrowser();});
window.premierRuntime?.on('route:after',({to,requested})=>{
  if(to!=='inventory-browser')return;
  if(requested==='live-prices'||requested==='price-manager'){inventoryBrowserView='all';inventoryBrowserStatus='publish';inventoryBrowserQuery='';inventoryBrowserOrigin='dashboard';}
  renderInventoryBrowser();
  loadInventoryProducts({status:inventoryBrowserStatus}).catch(()=>{}).finally(renderInventoryBrowser);
});

ensureInventoryBrowser();
