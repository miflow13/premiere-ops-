const liveStoreState={products:[],page:1,totalPages:0,total:0,configured:null,loading:false,query:'',status:'publish',loaded:false};
let liveStoreSearchTimer=null;

function ensureLiveStoreScreen(){
  const main=document.querySelector('main');if(!main)return;
  if(!document.getElementById('live-prices')){
    const section=document.createElement('section');section.id='live-prices';section.className='screen';section.innerHTML=`
      <div class="head"><button class="back" id="livePricesBack">‹</button><div><h2>Website Inventory</h2><p>Search a live product, make the change, then update the website.</p></div></div>
      <div class="card lsp-toolbar">
        <div class="lsp-toolbar-copy"><div class="eyebrow">WooCommerce inventory</div><strong id="livePriceStatus">Loading website inventory…</strong><span id="livePriceMeta"></span></div>
        <button class="btn secondary" id="refreshLivePrices">Refresh</button>
      </div>
      <div class="lsp-filters">
        <div class="field lsp-search-field"><label>Find an appliance</label><input id="livePriceSearch" type="search" placeholder="Search name or model / SKU"></div>
        <div class="field lsp-status-field"><label>Website status</label><select id="livePriceFilter"><option value="publish">Published</option><option value="draft">Draft</option><option value="pending">Pending</option><option value="private">Private</option><option value="any">All</option></select></div>
      </div>
      <div id="livePriceNotice"></div>
      <div id="livePriceList" class="lsp-list"></div>
      <button class="btn secondary wide" id="loadMoreLivePrices" style="display:none;margin-top:12px">Load More</button>`;
    main.appendChild(section);
    section.querySelector('#livePricesBack').onclick=()=>show(state?.units?.length?'home':'landing');
    section.querySelector('#refreshLivePrices').onclick=()=>loadLiveStorePrices(true);
    section.querySelector('#livePriceFilter').onchange=e=>{liveStoreState.status=e.target.value;loadLiveStorePrices(true);};
    section.querySelector('#livePriceSearch').oninput=e=>{clearTimeout(liveStoreSearchTimer);liveStoreState.query=e.target.value.trim();liveStoreSearchTimer=setTimeout(()=>loadLiveStorePrices(true),450);};
    section.querySelector('#loadMoreLivePrices').onclick=()=>loadLiveStorePrices(false);
  }
}

function ensureLiveStoreEntryPoints(){
  ensureLiveStoreScreen();
  const controls=document.getElementById('persistenceControls')||document.querySelector('.top');
  if(controls&&!document.getElementById('liveStorePricesButton')){
    const button=document.createElement('button');button.id='liveStorePricesButton';button.className='btn secondary compact';button.textContent='Website Inventory';button.onclick=()=>show('live-prices');controls.appendChild(button);
  }
  const tasks=document.querySelector('#home .tasks');
  if(tasks&&!document.getElementById('liveStorePricesTask')){
    const button=document.createElement('button');button.id='liveStorePricesTask';button.className='task';button.innerHTML='<div class="ico">🏷️</div><div><strong>Website Inventory</strong><span>Edit live prices, titles, descriptions, and photos.</span></div><div class="arrow">›</div>';button.onclick=()=>show('live-prices');tasks.appendChild(button);
  }
}

function livePriceDisplay(product){
  const sale=String(product.sale_price??'').trim(),regular=String(product.regular_price??'').trim(),current=String(product.price??'').trim();
  if(sale)return `<span class="lsp-old">${money(regular)}</span><strong>${money(sale)}</strong>`;
  return `<strong>${money(current||regular)}</strong>`;
}
function liveStockText(product){
  if(product.manage_stock&&product.stock_quantity!==null&&product.stock_quantity!==undefined)return `${product.stock_quantity} in stock`;
  return String(product.stock_status||'').replace(/_/g,' ')||'Stock status unavailable';
}
function renderLiveStoreRows(){
  const list=document.getElementById('livePriceList');if(!list)return;
  if(liveStoreState.loading&&!liveStoreState.products.length){list.innerHTML='<div class="card lsp-empty"><strong>Loading website inventory…</strong><p>Reading current WooCommerce products and prices.</p></div>';window.premierRuntime?.emit('render:live-store:after',{products:[]});return;}
  if(!liveStoreState.configured){list.innerHTML='';window.premierRuntime?.emit('render:live-store:after',{products:[]});return;}
  if(!liveStoreState.products.length){list.innerHTML='<div class="card lsp-empty"><strong>No matching website items</strong><p>Try a different search or website status.</p></div>';window.premierRuntime?.emit('render:live-store:after',{products:[]});return;}
  list.innerHTML=liveStoreState.products.map(product=>`<article class="card lsp-row" data-product-id="${Number(product.id)||0}">
    <div class="lsp-image">${product.image?`<img src="${escAttr(product.image)}" alt="${escAttr(product.name)}" onerror="this.remove()">`:'<span>No image</span>'}</div>
    <div class="lsp-product"><div class="eyebrow">${escapeHtml((product.status||'').toUpperCase())}</div><strong>${escapeHtml(product.name)}</strong><span>Model / SKU: ${escapeHtml(product.sku||'No SKU')}</span><small>${escapeHtml(liveStockText(product))}</small>${product.permalink?`<a href="${escAttr(product.permalink)}" target="_blank" rel="noopener">View on website ↗</a>`:''}</div>
    <div class="lsp-current"><span>Customers currently see</span>${livePriceDisplay(product)}</div>
    <label><span>Retail / regular</span><div class="money"><i>$</i><input class="lsp-regular" inputmode="decimal" value="${escAttr(product.regular_price||'')}"></div></label>
    <label><span>Premier / sale</span><div class="money"><i>$</i><input class="lsp-sale" inputmode="decimal" value="${escAttr(product.sale_price||'')}"></div></label>
    <button class="btn primary lsp-update">Update Website</button>
  </article>`).join('');
  list.querySelectorAll('.lsp-update').forEach(button=>button.onclick=()=>updateLiveWebsiteProduct(button));
  window.premierRuntime?.emit('render:live-store:after',{products:liveStoreState.products});
}

async function loadLiveStorePrices(reset=true){
  ensureLiveStoreScreen();
  const loadContext={reset,handled:false,value:undefined};
  await window.premierRuntime?.emitAsync('website-inventory:load:before',loadContext);
  if(loadContext.handled)return loadContext.value;
  if(liveStoreState.loading)return;
  liveStoreState.source='woocommerce-api';
  liveStoreState.loading=true;
  if(reset){liveStoreState.page=1;liveStoreState.products=[];}
  else liveStoreState.page+=1;
  const status=document.getElementById('livePriceStatus'),meta=document.getElementById('livePriceMeta'),notice=document.getElementById('livePriceNotice'),more=document.getElementById('loadMoreLivePrices');
  status.textContent='Reading website inventory…';meta.textContent='';notice.innerHTML='';more.style.display='none';renderLiveStoreRows();
  try{
    const params=new URLSearchParams({page:String(liveStoreState.page),per_page:'50',status:liveStoreState.status});if(liveStoreState.query)params.set('search',liveStoreState.query);
    const response=await fetch('/api/products?'+params.toString()),result=await response.json();
    if(!response.ok||result.error)throw new Error(result.error||`Website request failed (${response.status})`);
    liveStoreState.configured=Boolean(result.configured);liveStoreState.total=Number(result.total)||0;liveStoreState.totalPages=Number(result.total_pages)||0;liveStoreState.loaded=true;
    if(!result.configured){
      liveStoreState.products=[];status.textContent='WooCommerce connection not configured';meta.textContent='';notice.innerHTML='<div class="note"><strong>Connection needed:</strong> add WC_BASE_URL, WC_CONSUMER_KEY, and WC_CONSUMER_SECRET to the Vercel project. Once connected, this tab will read and update the real website inventory.</div>';
    }else{
      liveStoreState.products=reset?(result.products||[]):[...liveStoreState.products,...(result.products||[])];
      status.textContent=`${liveStoreState.total} website item${liveStoreState.total===1?'':'s'} found`;
      meta.textContent=`Showing ${liveStoreState.products.length}${liveStoreState.status==='publish'?' published':''} item${liveStoreState.products.length===1?'':'s'}`;
      more.style.display=liveStoreState.page<liveStoreState.totalPages?'block':'none';
    }
  }catch(error){
    if(!reset)liveStoreState.page=Math.max(1,liveStoreState.page-1);status.textContent='Could not load website inventory';notice.innerHTML=`<div class="note bad-note"><strong>WooCommerce error:</strong> ${escapeHtml(error.message)}</div>`;
  }finally{liveStoreState.loading=false;renderLiveStoreRows();}
}

async function updateLiveWebsiteProduct(button){
  const row=button.closest('.lsp-row'),productId=Number(row.dataset.productId),product=liveStoreState.products.find(p=>Number(p.id)===productId);if(!product)return;
  const context={button,row,product,productId};
  if(window.premierRuntime?.check('website:product-write:guard',context)===false)return;
  const before={regular:product.regular_price,sale:product.sale_price,name:product.name,model:product.sku};
  const regular=row.querySelector('.lsp-regular').value.trim(),sale=row.querySelector('.lsp-sale').value.trim();
  const regularNum=regular===''?null:Number(regular),saleNum=sale===''?null:Number(sale);
  if(regularNum!==null&&(!Number.isFinite(regularNum)||regularNum<0)){toast('Enter a valid retail price');return;}
  if(saleNum!==null&&(!Number.isFinite(saleNum)||saleNum<0)){toast('Enter a valid Premier price');return;}
  button.disabled=true;button.textContent='Updating…';
  try{
    const response=await fetch('/api/price',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({product_id:productId,model:product.sku||'',regular_price:regularNum,sale_price:saleNum})}),result=await response.json();
    if(!response.ok||result.error)throw new Error(result.error||`Update failed (${response.status})`);
    product.regular_price=result.regular_price??regular;product.sale_price=result.sale_price??sale;product.price=(product.sale_price||product.regular_price||'');product.permalink=result.permalink||product.permalink;product.status=result.status||product.status;
    window.premierRuntime?.emit('website:product-write:after',{product,before,result});
    renderLiveStoreRows();toast(result.live?'Website price updated ✓':'Demo price update saved');
    return result;
  }catch(error){
    window.premierRuntime?.emit('website:product-write:error',{product,before,error});
    toast(error.message);button.disabled=false;button.textContent='Update Website';
  }
}

window.premierRuntime?.on('route:after',({to})=>{
  ensureLiveStoreEntryPoints();
  if(to==='live-prices'&&!liveStoreState.loaded)loadLiveStorePrices(true);
});
window.premierRuntime?.on('persistence:controls:after',()=>ensureLiveStoreEntryPoints());

const lspCss=document.createElement('style');lspCss.textContent=`
.lsp-toolbar{display:flex;align-items:center;justify-content:space-between;gap:16px}.lsp-toolbar-copy strong{display:block;font-size:18px;margin-top:3px}.lsp-toolbar-copy span{display:block;color:var(--muted);font-size:11px;margin-top:4px}.lsp-filters{display:grid;grid-template-columns:1fr 210px;gap:10px;margin:12px 0}.lsp-filters .field{margin:0}.lsp-filters input,.lsp-filters select{width:100%;height:48px;border:1px solid #cfd6dd;border-radius:13px;background:#fff;padding:0 13px}.lsp-list{display:grid;gap:10px}.lsp-row{display:grid;grid-template-columns:76px minmax(240px,1fr) 160px 170px 170px auto;gap:12px;align-items:center}.lsp-image{width:76px;height:76px;border-radius:12px;background:#f4f6f8;border:1px solid var(--line);display:grid;place-items:center;overflow:hidden;color:var(--muted);font-size:10px}.lsp-image img{width:100%;height:100%;object-fit:contain;padding:5px}.lsp-product strong{display:block;font-size:14px;line-height:1.3}.lsp-product span,.lsp-product small{display:block;color:var(--muted);font-size:10px;margin-top:3px}.lsp-product a{display:inline-block;margin-top:5px;color:var(--navy);font-size:10px;font-weight:850;text-decoration:none}.lsp-current>span,.lsp-row label>span{display:block;font-size:9px;text-transform:uppercase;letter-spacing:.05em;font-weight:900;color:#667085;margin-bottom:5px}.lsp-current strong{display:block;font-size:20px}.lsp-old{text-decoration:line-through;color:var(--muted);font-size:11px;display:block}.lsp-row .money input{height:44px;font-size:16px}.lsp-update{min-width:135px}.lsp-empty{text-align:center}.lsp-empty p{color:var(--muted);margin-bottom:0}.task#liveStorePricesTask{border-color:#bdd1e2}@media(max-width:1100px){.lsp-row{grid-template-columns:76px 1fr 150px 150px}.lsp-current{grid-column:3/5}.lsp-update{grid-column:4}}@media(max-width:760px){.lsp-toolbar{flex-direction:column;align-items:stretch}.lsp-filters{grid-template-columns:1fr}.lsp-row{grid-template-columns:64px 1fr}.lsp-image{width:64px;height:64px}.lsp-current,.lsp-row label,.lsp-update{grid-column:1/-1}.lsp-current{padding-top:6px}.lsp-update{width:100%}}`;
document.head.appendChild(lspCss);

ensureLiveStoreEntryPoints();
