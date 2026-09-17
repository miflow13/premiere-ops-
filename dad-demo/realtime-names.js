function resolvedGroupName(g){
  if(!g)return '';
  const e=state?.enrichment?.[g.model]||{},data=typeof listingData==='function'?listingData(g):null;
  if(!['found','review'].includes(e.status))return '';
  return String(data?.title||e.title||'').trim();
}
function persistResolvedUnitNames(g){
  if(!state?.units?.length||!g)return;
  const e=state.enrichment?.[g.model]||{},data=typeof listingData==='function'?listingData(g):null,title=resolvedGroupName(g),brand=String(data?.brand||e.brand||'').trim();
  if(!title)return;
  g.indexes.forEach(index=>{const unit=state.units[index];if(!unit)return;unit.resolvedTitle=title;unit.resolvedBrand=brand;unit.displayName=title;});
}
function refreshResolvedModelText(model){
  const g=groups().find(x=>x.model===model),title=resolvedGroupName(g);if(!g||!title)return;
  const candidates=document.querySelectorAll('.model,.unit-model,.processing-model,.research-model,[data-live-model],h2,h3,strong');
  candidates.forEach(el=>{
    if(el.dataset.keepModel==='1')return;
    if(el.textContent.trim()!==model)return;
    el.textContent=title;el.dataset.resolvedModel=model;
    const parent=el.parentElement;if(parent&&!parent.querySelector(`.rn-model-ref[data-model="${CSS.escape(model)}"]`)){
      const ref=document.createElement('div');ref.className='rn-model-ref';ref.dataset.model=model;ref.textContent=`Model # ${model}`;el.insertAdjacentElement('afterend',ref);
    }
  });
}
function refreshResolvedScreens(model){
  refreshResolvedModelText(model);
  if(currentScreen==='review'&&typeof renderReview==='function')renderReview();
  if(currentScreen==='catalog'&&typeof renderCatalog==='function')renderCatalog();
  if(currentScreen==='prices'){
    if(typeof renderPricingList==='function'&&document.getElementById('sfPriceList'))renderPricingList();
    else if(typeof renderPrice==='function')renderPrice();
  }
  if(currentScreen==='photos'&&typeof renderUnit==='function')renderUnit();
  if(currentScreen==='home'&&typeof renderGuidedDashboard==='function')renderGuidedDashboard();
  if(currentScreen==='dashboard'&&typeof renderOperationsDashboard==='function')renderOperationsDashboard();
}

const rnBaseEnrichModel=enrichModel;
enrichModel=async function(g,force=false){
  const result=await rnBaseEnrichModel(g,force);
  persistResolvedUnitNames(g);
  if(state?.units?.length){
    try{localStorage.setItem('premier-dynamic-demo-v1',JSON.stringify(state));}catch{}
    if(typeof upsertManifestHistory==='function')upsertManifestHistory('model-resolved');
  }
  refreshResolvedScreens(g.model);
  return result;
};

const rnBaseRenderUnit=renderUnit;
renderUnit=function(){
  rnBaseRenderUnit();
  const unit=state?.units?.[unitIndex];if(!unit)return;
  const g=groups().find(x=>x.model===unit.model),title=resolvedGroupName(g),data=g&&typeof listingData==='function'?listingData(g):null;
  if(title){
    const name=document.getElementById('unitModel');if(name)name.textContent=title;
    const desc=document.getElementById('unitDesc');if(desc)desc.textContent=`${data?.brand?data.brand+' · ':''}Model # ${unit.model}${unit.item?' · '+unit.item:''}`;
  }
};

function hydrateResolvedUnitNames(){
  if(!state?.units?.length)return;
  groups().forEach(g=>{persistResolvedUnitNames(g);refreshResolvedModelText(g.model);});
}

const rnCss=document.createElement('style');rnCss.textContent=`
.rn-model-ref{font-size:10px;color:var(--muted);font-weight:750;margin-top:3px}.unit-model+.rn-model-ref{color:#d7e0e8}.processing-model+.rn-model-ref,.research-model+.rn-model-ref{text-align:center}
`;document.head.appendChild(rnCss);

hydrateResolvedUnitNames();
