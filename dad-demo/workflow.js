const PREMIER_WORKFLOW_VERSION=1;

function ensureWorkflowState(){
  if(!state)return null;
  state.workflow=state.workflow||{};
  if(typeof state.workflow.reviewed!=='boolean')state.workflow.reviewed=false;
  return state.workflow;
}

function specEntries(specs){
  return Object.entries(specs||{}).filter(([k,v])=>String(k||'').trim()&&String(v??'').trim());
}
function isDimensionSpec(key){return /height|width|depth|dimension|clearance|door open|cutout|opening/i.test(String(key));}
function groupedSpecs(specs){
  const dimensions=[],details=[];
  for(const entry of specEntries(specs)){
    (isDimensionSpec(entry[0])?dimensions:details).push(entry);
  }
  return {dimensions,details};
}
function findSpec(specs,patterns){
  const entries=specEntries(specs);
  for(const pattern of patterns){
    const hit=entries.find(([k])=>pattern.test(String(k)));
    if(hit)return hit;
  }
  return null;
}
function highlightSpecs(data,g){
  const specs=data.specs||{},out=[],seen=new Set();
  const candidates=[
    ['Capacity',[/capacity.*freezer/i,/capacity/i,/cu\.?\s*ft/i]],
    ['Defrost Type',[/defrost type/i,/defrost/i]],
    ['Features',[/freezer features/i,/refrigerator features/i,/washer features/i,/dryer features/i,/features/i]],
    ['Width',[/^product width/i,/^width/i]],
    ['Appliance Type',[/appliance type/i,/product type/i]],
    ['Type',[/freezer type/i,/refrigerator type/i,/washer type/i,/dryer type/i]],
  ];
  for(const [label,patterns] of candidates){
    const hit=findSpec(specs,patterns);
    if(hit&&!seen.has(hit[0])){out.push([label,hit[1]]);seen.add(hit[0]);}
  }
  if(out.length<6){
    for(const [k,v] of specEntries(specs)){
      if(seen.has(k)||isDimensionSpec(k))continue;
      out.push([k,v]);seen.add(k);
      if(out.length>=6)break;
    }
  }
  return out;
}
function specTable(entries,empty='No verified details found yet.'){
  if(!entries.length)return `<div class="hint">${escapeHtml(empty)}</div>`;
  return `<div class="wf-spec-table">${entries.map(([k,v])=>`<div class="wf-spec-row"><b>${escapeHtml(k)}</b><span>${escapeHtml(String(v))}</span></div>`).join('')}</div>`;
}
function highlightMarkup(data,g){
  const items=highlightSpecs(data,g);
  if(!items.length)return '<div class="hint">General specs will appear here as they are verified.</div>';
  return `<div class="wf-highlights">${items.map(([k,v])=>`<div class="wf-highlight"><b>${escapeHtml(k)}</b><strong>${escapeHtml(String(v))}</strong></div>`).join('')}</div>`;
}

// Retail-style spec presentation used anywhere the existing UI calls specMarkup().
specMarkup=function(specs,limit=40){
  const grouped=groupedSpecs(specs);
  const dims=grouped.dimensions.slice(0,limit);
  const details=grouped.details.slice(0,Math.max(0,limit-dims.length));
  if(!dims.length&&!details.length)return '<div class="hint">No verified specs found yet.</div>';
  return `<div class="wf-spec-sections">${dims.length?`<section><h5>Dimensions</h5>${specTable(dims)}</section>`:''}${details.length?`<section><h5>Details</h5>${specTable(details)}</section>`:''}</div>`;
};

function renderReview(){
  const gs=groups();
  document.getElementById('reviewShipmentName').textContent=state.shipmentName;
  document.getElementById('unitTotal').textContent=state.units.length;
  document.getElementById('uniqueTotal').textContent=gs.length;
  document.getElementById('errorTotal').textContent=state.issues.length;
  document.getElementById('reviewMsrp').textContent=money(totalMsrp());
  const list=document.getElementById('itemList');list.innerHTML='';
  gs.forEach(g=>{
    const data=listingData(g),e=state.enrichment?.[g.model]||{},first=state.units[g.indexes[0]],main=getPhoto(first.unitId,'front'),image=main?.processedUrl||data.image_url||'';
    const card=document.createElement('div');card.className='wf-review-card';
    card.innerHTML=`<div class="wf-review-image">${image?`<img src="${escAttr(image)}" alt="${escAttr(data.title)}" onerror="this.remove()">`:'<span>No image yet</span>'}</div><div class="wf-review-copy"><div class="wf-review-head"><div><div class="eyebrow">${escapeHtml(data.brand||g.item)}</div><h3>${escapeHtml(data.title)}</h3><div class="catalog-model">Model # ${escapeHtml(g.model)} · ${g.qty} unit${g.qty===1?'':'s'}</div></div><span class="status-pill ${e.status==='found'?'good':e.status==='searching'?'work':e.status==='review'?'good':'bad'}">${e.status==='found'?'Matched':e.status==='searching'?'Researching…':e.status==='review'?'Verified · limited details':e.status==='not_found'?'Not found':e.status==='error'?'Lookup error':'Waiting'}</span></div><div class="money-meta"><span>MSRP ${money(g.msrp)}</span><span class="private">Internal cost ${money(g.cost)}</span><span>${g.sourceRows.length>1?'Rows '+g.sourceRows.join(', '):'Row '+g.sourceRows[0]}</span></div><div class="wf-review-specs">${highlightMarkup(data,g)}</div>${data.source_url?`<div class="source-line">Verified source: ${escapeHtml(data.source_url)}</div>`:''}</div>`;
    list.appendChild(card);
  });
  const workflow=ensureWorkflowState();
  const button=document.createElement('button');button.className='btn '+(workflow.reviewed?'secondary':'primary')+' wide wf-review-complete';button.textContent=workflow.reviewed?'✓ Shipment Reviewed':'Mark Shipment Reviewed';
  button.onclick=()=>{workflow.reviewed=true;save();renderReview();toast('Shipment review marked complete');};
  list.appendChild(button);
  window.premierRuntime?.emit('render:review:after',{groups:gs,workflow,button});
}

function renderCustomerPreview(onlyModel=null){
  const grid=document.getElementById('customerGrid');grid.innerHTML='';
  groups().filter(g=>!onlyModel||g.model===onlyModel).forEach(g=>{
    const data=listingData(g),first=state.units[g.indexes[0]],main=getPhoto(first.unitId,'front'),gallery=asRecords(first.unitId,'gallery'),mainImage=main?.processedUrl||data.image_url||'',extras=[...gallery.map(x=>x.originalUrl),...(main?[]:(data.images||[]).filter(x=>x&&x!==data.image_url))].slice(0,5),grouped=groupedSpecs(data.specs),card=document.createElement('article');
    card.className='customer-card pi-product-card';
    card.innerHTML=`<div class="pi-product-media"><div class="customer-image">${mainImage?`<img src="${escAttr(mainImage)}" alt="${escAttr(data.title)}">`:'<span>No product photo yet</span>'}</div>${extras.length?`<div class="pi-product-thumbs">${extras.map(src=>`<img src="${escAttr(src)}" alt="Additional product view">`).join('')}</div>`:''}</div><div class="pi-product-copy"><div class="eyebrow">${escapeHtml(data.brand||g.item)}</div><h3>${escapeHtml(data.title)}</h3><div class="catalog-model">Model # ${escapeHtml(g.model)} · ${g.qty} in shipment</div><div class="pi-price">${data.premier!=null?`<span class="customer-msrp">${money(data.retail)}</span><strong>${money(data.premier)}</strong>`:`<strong>${money(data.retail)}</strong>`}</div><section class="pi-section wf-product-highlights"><h4>Specifications</h4>${highlightMarkup(data,g)}</section><section class="pi-section"><h4>About this product</h4><p>${escapeHtml(data.description)}</p></section><section class="pi-section"><h4>Key features</h4>${featureMarkup(data.features,10)}</section>${grouped.dimensions.length?`<section class="pi-section"><h4>Dimensions</h4>${specTable(grouped.dimensions)}</section>`:''}${grouped.details.length?`<section class="pi-section"><h4>Details</h4>${specTable(grouped.details)}</section>`:''}${data.source_url?`<div class="source-line">Verified details source: ${escapeHtml(data.source_url)}</div>`:''}</div>`;
    grid.appendChild(card);
  });
  window.premierRuntime?.emit('render:customer-preview:after',{onlyModel});
}

function workflowProgress(){
  if(!state?.units?.length)return {review:false,research:false,photos:false,prices:false,done:0,total:4,all:false};
  const gs=groups(),workflow=ensureWorkflowState();
  const review=Boolean(workflow.reviewed);
  const research=gs.length>0&&gs.every(g=>['found','review'].includes(state.enrichment?.[g.model]?.status));
  const prices=gs.length>0&&gs.every(g=>state.units[g.indexes[0]].premier!=null&&state.units[g.indexes[0]].premier!=='');
  const photos=state.units.length>0&&state.units.every(u=>{
    const hasMain=photoCount(u,'front')>0||Boolean(researchImageForUnit(u));
    return hasMain;
  });
  const done=[review,research,photos,prices].filter(Boolean).length;
  return {review,research,photos,prices,done,total:4,all:done===4};
}
function decorateTask(go,done){
  const task=document.querySelector(`#home .task[data-go="${go}"]`);if(!task)return;
  task.classList.toggle('wf-step-done',done);
  const arrow=task.querySelector('.arrow');if(arrow)arrow.textContent=done?'✓':'›';
  let badge=task.querySelector('.wf-step-label');
  if(done&&!badge){badge=document.createElement('span');badge.className='wf-step-label';badge.textContent='Complete';task.querySelector('div:nth-child(2)')?.appendChild(badge);}
  if(!done&&badge)badge.remove();
}
function ensureFinishCard(){
  const home=document.getElementById('home');if(!home)return null;
  let card=document.getElementById('workflowFinishCard');
  if(!card){
    card=document.createElement('div');card.id='workflowFinishCard';card.className='card wf-finish-card';
    const tasks=home.querySelector('.tasks');tasks?.insertAdjacentElement('afterend',card);
  }
  return card;
}
function updateWorkflowUI(){
  if(!state?.units?.length)return;
  const p=workflowProgress(),workflow=ensureWorkflowState();
  decorateTask('review',p.review);decorateTask('catalog',p.research);decorateTask('photos',p.photos);decorateTask('prices',p.prices);
  const card=ensureFinishCard();if(!card)return;
  if(workflow.completedAt){
    card.className='card wf-finish-card wf-finished';
    card.innerHTML=`<div><div class="eyebrow">Processing complete</div><strong>✓ Shipment ready for the next step</strong><p>All intake steps were completed ${new Date(workflow.completedAt).toLocaleString()}.</p></div><button class="btn secondary" id="reopenProcessing">Reopen</button>`;
    card.querySelector('#reopenProcessing').onclick=()=>{workflow.completedAt=null;save();toast('Shipment reopened');};
    return;
  }
  card.className='card wf-finish-card'+(p.all?' wf-ready':'');
  card.innerHTML=`<div><div class="eyebrow">Shipment progress</div><strong>${p.done} of ${p.total} steps complete</strong><p>${p.all?'Everything is ready. Finish processing this manifest.':'Complete Review Shipment, Website Inventory, Add Photos, and Add Prices first.'}</p></div><button class="btn primary" id="finishManifest" ${p.all?'':'disabled'}>Finish Processing Manifest</button>`;
  const btn=card.querySelector('#finishManifest');if(btn)btn.onclick=()=>{if(!workflowProgress().all)return;workflow.completedAt=new Date().toISOString();state.status='Ready for Review';save();toast('Manifest processing complete');};
}

window.premierRuntime?.on('stats:after',()=>updateWorkflowUI());

const workflowCss=document.createElement('style');workflowCss.textContent=`
.wf-review-card{display:grid;grid-template-columns:170px 1fr;gap:16px;background:#fff;border:1px solid var(--line);border-radius:18px;padding:14px;box-shadow:var(--shadow)}.wf-review-image{min-height:150px;border-radius:13px;background:#f6f8fa;border:1px solid var(--line);display:grid;place-items:center;overflow:hidden;color:var(--muted);font-size:11px}.wf-review-image img{width:100%;height:100%;max-height:190px;object-fit:contain;padding:8px}.wf-review-head{display:flex;justify-content:space-between;gap:12px}.wf-review-head h3{font-size:18px;line-height:1.3;margin:3px 0 4px}.wf-review-specs{margin-top:12px}.wf-highlights{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.wf-highlight{background:#f6f8fa;border-radius:11px;padding:10px}.wf-highlight b{display:block;font-size:10px;color:#566371;margin-bottom:3px}.wf-highlight strong{font-size:13px;line-height:1.3}.wf-spec-sections{display:grid;gap:15px}.wf-spec-sections h5{font-size:13px;margin:0 0 7px}.wf-spec-table{border-top:1px solid var(--line)}.wf-spec-row{display:grid;grid-template-columns:minmax(160px,42%) 1fr;gap:12px;padding:8px 7px;border-bottom:1px solid var(--line);font-size:12px}.wf-spec-row b{color:#333}.wf-spec-row span{color:#4c5966}.wf-step-done{border-color:#b9dfc8!important;background:#fbfffc!important}.wf-step-done .arrow{width:31px;height:31px;border-radius:999px;background:var(--goodbg);color:var(--good);display:grid;place-items:center;font-size:17px;font-weight:950}.wf-step-label{display:inline-block!important;width:max-content;margin-top:6px!important;padding:4px 7px;border-radius:999px;background:var(--goodbg);color:var(--good)!important;font-size:9px!important;font-weight:900}.wf-finish-card{margin-top:14px;display:flex;align-items:center;justify-content:space-between;gap:16px}.wf-finish-card strong{display:block;font-size:18px;margin-top:3px}.wf-finish-card p{margin:5px 0 0;color:var(--muted);font-size:12px;line-height:1.4}.wf-finish-card .btn{min-width:220px}.wf-finish-card.wf-ready{border-color:#b9dfc8}.wf-finish-card.wf-finished{background:var(--goodbg);border-color:#a9d8bd}.wf-review-complete{margin-top:5px}.wf-product-highlights .wf-highlights{grid-template-columns:repeat(3,minmax(0,1fr))}@media(max-width:760px){.wf-review-card{grid-template-columns:1fr}.wf-review-image{min-height:210px}.wf-review-head,.wf-finish-card{flex-direction:column;align-items:stretch}.wf-highlights,.wf-product-highlights .wf-highlights{grid-template-columns:repeat(2,minmax(0,1fr))}.wf-finish-card .btn{min-width:0}.wf-spec-row{grid-template-columns:1fr}.wf-spec-row span{padding-top:2px}}`;
document.head.appendChild(workflowCss);

ensureWorkflowState();
updateWorkflowUI();
