const PREMIER_POLISH_VERSION=1;

function recommendedPremierPrice(group){
  const msrp=Number(group?.msrp),cost=Number(group?.cost);
  const hasMsrp=Number.isFinite(msrp)&&msrp>0,hasCost=Number.isFinite(cost)&&cost>0;
  if(!hasMsrp&&!hasCost)return null;
  let raw=hasMsrp?msrp*.70:cost/.65;
  if(hasCost)raw=Math.max(raw,cost/.65);
  if(hasMsrp)raw=Math.min(raw,msrp);
  let rounded=Math.max(1,Math.round(raw/10)*10-1);
  if(hasCost&&rounded<cost/.65)rounded+=10;
  if(hasMsrp)rounded=Math.min(rounded,Math.round(msrp));
  return Math.round(rounded);
}
function recommendedPriceMeta(group,price){
  if(price==null)return '';
  const msrp=Number(group?.msrp),cost=Number(group?.cost),parts=[];
  if(Number.isFinite(msrp)&&msrp>0){const discount=Math.max(0,Math.round((1-price/msrp)*100));parts.push(`${discount}% below MSRP`);}
  if(Number.isFinite(cost)&&cost>0&&price>0){const margin=Math.round(((price-cost)/price)*100);parts.push(`~${margin}% gross margin`);}
  return parts.join(' · ');
}
function fillRecommendedPrices(){
  if(!state?.units?.length)return;
  let filled=0,skipped=0;
  groups().forEach(g=>{
    const unit=state.units[g.indexes[0]],current=unit?.premier;
    if(current!==null&&current!==undefined&&current!==''){skipped++;return;}
    const suggestion=recommendedPremierPrice(g);if(suggestion==null)return;
    g.indexes.forEach(i=>state.units[i].premier=suggestion);filled++;
  });
  save();renderPricingList();
  toast(filled?`Filled ${filled} recommended price${filled===1?'':'s'}${skipped?` · kept ${skipped} existing`:''}`:'No empty prices to fill');
}
function clearRecommendedPrices(){
  if(!state?.units?.length)return;
  groups().forEach(g=>g.indexes.forEach(i=>state.units[i].premier=null));
  save();renderPricingList();toast('Premier prices cleared');
}
function enhancePricingList(){
  const wrap=document.getElementById('sfPriceList');if(!wrap||!state?.units?.length)return;
  const toolbar=wrap.querySelector('.sf-price-toolbar');
  if(toolbar){
    toolbar.classList.add('wp-price-toolbar');
    let actions=toolbar.querySelector('.wp-price-actions');
    if(!actions){
      actions=document.createElement('div');actions.className='wp-price-actions';
      actions.innerHTML=`<button class="btn primary" id="wpFillRecommended">✨ Fill Recommended Prices</button><button class="btn secondary" id="wpClearPrices">Clear Prices</button>`;
      toolbar.appendChild(actions);
    }
    const copy=toolbar.querySelector('p');if(copy)copy.innerHTML='Recommendations use <b>70% of MSRP</b> as a starting point and protect roughly a <b>35% gross margin</b> over manifest cost. Review any price before continuing.';
    actions.querySelector('#wpFillRecommended').onclick=fillRecommendedPrices;
    actions.querySelector('#wpClearPrices').onclick=()=>{if(confirm('Clear all Premier prices for this shipment?'))clearRecommendedPrices();};
  }
  groups().forEach(g=>{
    const input=wrap.querySelector(`.sf-price-input[data-model="${CSS.escape(g.model)}"]`);if(!input)return;
    const row=input.closest('.sf-price-row'),product=row?.querySelector('.sf-price-product');if(!row||!product)return;
    const suggestion=recommendedPremierPrice(g),meta=recommendedPriceMeta(g,suggestion);
    let hint=product.querySelector('.wp-price-suggestion');
    if(!hint){hint=document.createElement('div');hint.className='wp-price-suggestion';product.appendChild(hint);}
    hint.innerHTML=suggestion==null?'<span>No recommendation available</span>':`<span>Suggested</span><strong>${money(suggestion)}</strong><small>${escapeHtml(meta)}</small><button type="button" class="wp-use-one">Use</button>`;
    const one=hint.querySelector('.wp-use-one');if(one)one.onclick=()=>{g.indexes.forEach(i=>state.units[i].premier=suggestion);save();renderPricingList();toast(`${g.model} set to ${money(suggestion)}`);};
  });
}

const wpBaseRenderPricingList=renderPricingList;
renderPricingList=function(){wpBaseRenderPricingList();enhancePricingList();renderWorkflowStrip('prices');};

function polishWorkflowState(){
  if(!state?.units?.length)return {details:false,review:false,prices:false,photos:false};
  const c=guidedCounts?.();
  if(!c)return {details:false,review:false,prices:false,photos:false};
  return {
    details:c.searching===0&&c.unresolved===0&&Boolean(c.workflow.detailsReviewed),
    review:Boolean(c.workflow.reviewed),
    prices:c.priced===c.gs.length,
    photos:Boolean(c.workflow.photosSkipped)||c.photoReady===state.units.length
  };
}
const POLISH_STEPS=[['catalog','Product Details'],['review','Review'],['prices','Prices'],['photos','Photos']];
function renderWorkflowStrip(screenId=currentScreen){
  if(!['catalog','fixes','review','prices','photos'].includes(screenId)||!state?.units?.length)return;
  const screen=document.getElementById(screenId),head=screen?.querySelector('.head');if(!screen||!head)return;
  let strip=screen.querySelector('.wp-workflow-strip');if(!strip){strip=document.createElement('div');strip.className='wp-workflow-strip';head.insertAdjacentElement('afterend',strip);}
  const progress=polishWorkflowState(),aliases={catalog:'catalog',fixes:'catalog',review:'review',prices:'prices',photos:'photos'},active=aliases[screenId];
  strip.innerHTML=POLISH_STEPS.map(([key,label],index)=>{const done=progress[key==='catalog'?'details':key],isActive=key===active;return `<button type="button" data-step="${key}" class="wp-workflow-step${done?' done':''}${isActive?' active':''}"><i>${done?'✓':index+1}</i><span>${label}</span></button>`;}).join('');
  strip.querySelectorAll('[data-step]').forEach(btn=>btn.onclick=()=>show(btn.dataset.step));
}
function ensureShipmentNav(){
  const home=document.getElementById('home');if(!home||home.querySelector('.wp-home-nav'))return;
  const nav=document.createElement('div');nav.className='wp-home-nav';nav.innerHTML='<button class="btn secondary compact" id="wpBackOps">← Inventory Dashboard</button><span>Shipment workspace</span>';
  home.prepend(nav);nav.querySelector('#wpBackOps').onclick=()=>show('dashboard');
}
function streamlineShipmentHome(){
  ensureShipmentNav();
  const home=document.getElementById('home');if(!home)return;
  const h1=home.querySelector('h1');if(h1)h1.textContent='Shipment Setup';
  const sub=home.querySelector(':scope > .sub');if(sub)sub.textContent='Work straight down the steps. Premier Intake saves your progress automatically.';
  home.querySelector('.gd-old-stats')?.classList.add('wp-hide-old');
}
function simplifyCatalogControls(){
  const button=document.getElementById('researchAll'),progress=document.getElementById('catalogProgress');if(!button||!progress||!state?.units?.length)return;
  const gs=groups(),searching=gs.filter(g=>state.enrichment?.[g.model]?.status==='searching'||!state.enrichment?.[g.model]).length,needs=gs.filter(g=>['review','not_found','error'].includes(state.enrichment?.[g.model]?.status)).length;
  if(searching){button.style.display='none';progress.textContent=`Researching automatically · ${gs.length-searching} of ${gs.length}`;}
  else if(needs){button.style.display='inline-flex';button.textContent='Retry Problem Items';}
  else{button.style.display='none';progress.textContent=`✓ ${gs.length} of ${gs.length} product details ready`;}
}

const wpBaseShow=show;
show=function(id){wpBaseShow(id);if(id==='home')streamlineShipmentHome();if(['catalog','fixes','review','prices','photos'].includes(id)){renderWorkflowStrip(id);if(id==='catalog')simplifyCatalogControls();}};
const wpBaseRenderCatalog=renderCatalog;
renderCatalog=function(){wpBaseRenderCatalog();simplifyCatalogControls();renderWorkflowStrip('catalog');};
const wpBaseRenderReview=renderReview;
renderReview=function(){wpBaseRenderReview();renderWorkflowStrip('review');};
const wpBaseRenderUnit=renderUnit;
renderUnit=function(){wpBaseRenderUnit();renderWorkflowStrip('photos');};

const polishCss=document.createElement('style');polishCss.textContent=`
.wp-price-toolbar{display:flex;align-items:center;justify-content:space-between;gap:16px}.wp-price-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end}.wp-price-toolbar p{max-width:700px}.wp-price-suggestion{display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin-top:8px;padding:7px 9px;border-radius:10px;background:#eef7f1;color:#335846;width:max-content;max-width:100%}.wp-price-suggestion>span{font-size:9px;text-transform:uppercase;letter-spacing:.05em;font-weight:900}.wp-price-suggestion>strong{font-size:14px}.wp-price-suggestion>small{font-size:9px;color:#617268}.wp-use-one{border:0;background:#fff;color:var(--navy);font-weight:900;font-size:9px;border-radius:7px;padding:5px 8px;box-shadow:0 0 0 1px rgba(23,50,77,.1)}.wp-workflow-strip{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:0 0 13px}.wp-workflow-step{border:1px solid var(--line);background:#fff;border-radius:12px;padding:8px 7px;display:flex;align-items:center;justify-content:center;gap:7px;color:#6b7680;font-size:10px;font-weight:850}.wp-workflow-step i{font-style:normal;width:22px;height:22px;border-radius:999px;background:#edf1f4;display:grid;place-items:center;font-size:9px}.wp-workflow-step.done{color:var(--good);border-color:#c6dfcf;background:#fbfffc}.wp-workflow-step.done i{background:var(--goodbg);color:var(--good)}.wp-workflow-step.active{border-color:var(--navy);color:var(--navy);box-shadow:0 0 0 1px rgba(23,50,77,.05)}.wp-home-nav{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px}.wp-home-nav>span{font-size:10px;color:var(--muted);font-weight:850;text-transform:uppercase;letter-spacing:.06em}.wp-hide-old{display:none!important}#home .gd-old-stats{display:none!important}.gd-hero-copy p{max-width:680px}.sf-price-row{transition:border-color .15s,background .15s}.sf-price-row.done{border-color:#c6dfcf;background:#fcfffd}@media(max-width:760px){.wp-price-toolbar{align-items:stretch;flex-direction:column}.wp-price-actions{justify-content:stretch}.wp-price-actions .btn{flex:1}.wp-workflow-strip{grid-template-columns:repeat(4,minmax(80px,1fr));overflow-x:auto;padding-bottom:2px}.wp-workflow-step{min-width:88px}.wp-home-nav{align-items:flex-start}.wp-home-nav>span{display:none}.wp-price-suggestion{width:100%}}
`;document.head.appendChild(polishCss);

streamlineShipmentHome();
if(['catalog','fixes','review','prices','photos'].includes(currentScreen))renderWorkflowStrip(currentScreen);
