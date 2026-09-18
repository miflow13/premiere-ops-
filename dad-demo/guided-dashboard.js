const GUIDED_WORKFLOW_VERSION=1;

function guidedCounts(){
  if(!state?.units?.length)return null;
  const gs=groups(),workflow=ensureWorkflowState();
  const researched=gs.filter(g=>['found','review','not_found','error'].includes(state.enrichment?.[g.model]?.status)).length;
  const matched=gs.filter(g=>['found','review'].includes(state.enrichment?.[g.model]?.status)).length;
  const unresolved=gs.filter(g=>['not_found','error'].includes(state.enrichment?.[g.model]?.status)).length;
  const active=gs.filter(g=>state.enrichment?.[g.model]?.status==='searching').length;
  const searching=gs.length-researched;
  const priced=gs.filter(g=>{
    const value=state.units[g.indexes[0]]?.premier;
    return value!==null&&value!==undefined&&value!=='';
  }).length;
  const photoReady=state.units.filter(u=>{
    const main=photoCount(u,'front')>0||Boolean(researchImageForUnit(u));
    const tag=photoCount(u,'tag')>0;
    return main&&tag;
  }).length;
  return {gs,workflow,researched,matched,unresolved,searching,active,priced,photoReady};
}

function guidedNextStep(){
  const c=guidedCounts();
  if(!c)return {key:'upload',label:'Add Manifest',sub:'Start by uploading a shipment manifest.',go:'upload'};
  if(c.searching>0)return {key:'researching',label:`Researching ${c.researched} of ${c.gs.length} models${c.active?` · ${c.active} active`:''}…`,sub:'Premier Intake is finding titles, specifications, and stock photos automatically.',disabled:true};
  if(c.unresolved>0)return {key:'catalog',label:`Fix ${c.unresolved} product match${c.unresolved===1?'':'es'}`,sub:'Only the models that need attention are blocking the shipment.',go:'catalog'};
  if(!c.workflow.reviewed)return {key:'review',label:'Review Shipment',sub:'Check the researched titles and key specifications, then approve the shipment.',go:'review'};
  if(c.priced<c.gs.length)return {key:'prices',label:`Continue Pricing · ${c.priced}/${c.gs.length}`,sub:'MSRP is already filled. Enter the Premier price and move to the next model.',go:'prices'};
  if(c.photoReady<state.units.length)return {key:'photos',label:`Continue Photos · ${c.photoReady}/${state.units.length}`,sub:'Use the verified stock image or add a real appliance photo, then capture the model/serial tag.',go:'photos'};
  if(!c.workflow.completedAt)return {key:'finish',label:'Finish Processing Manifest',sub:'Everything required is complete. Lock in this shipment as ready.',finish:true};
  return {key:'done',label:'Shipment Complete',sub:'This shipment is ready for listing drafts.',done:true};
}

function guidedStepRows(){
  const c=guidedCounts();if(!c)return[];
  const researchDone=c.searching===0&&c.unresolved===0;
  return [
    {key:'research',title:'Product details',desc:c.searching?`${c.researched}/${c.gs.length} researched${c.active?` · ${c.active} active`:''}`:c.unresolved?`${c.unresolved} need attention`:`${c.matched}/${c.gs.length} matched`,done:researchDone,go:'catalog',auto:true},
    {key:'review',title:'Review shipment',desc:c.workflow.reviewed?'Approved':'Check names, specs, quantity, MSRP, and cost',done:Boolean(c.workflow.reviewed),go:'review'},
    {key:'prices',title:'Premier prices',desc:`${c.priced}/${c.gs.length} models priced`,done:c.priced===c.gs.length,go:'prices'},
    {key:'photos',title:'Photos & unit tags',desc:`${c.photoReady}/${state.units.length} units ready`,done:c.photoReady===state.units.length,go:'photos'}
  ];
}

function ensureGuidedDashboard(){
  const home=document.getElementById('home');if(!home)return null;
  const h1=home.querySelector('h1');if(h1)h1.textContent='Shipment Dashboard';
  const sub=home.querySelector(':scope > .sub');if(sub)sub.textContent='One shipment, start to finish. We’ll always show you the next thing that needs attention.';
  let dash=document.getElementById('guidedDashboard');
  if(!dash){
    dash=document.createElement('section');dash.id='guidedDashboard';dash.className='gd-dashboard';
    const value=home.querySelector('.shipment-value');value?.insertAdjacentElement('afterend',dash);
  }
  return dash;
}

function renderGuidedDashboard(){
  if(!state?.units?.length)return;
  const dash=ensureGuidedDashboard(),c=guidedCounts(),next=guidedNextStep(),steps=guidedStepRows();if(!dash||!c)return;
  const pct=Math.round((steps.filter(s=>s.done).length/steps.length)*100);
  dash.innerHTML=`
    <div class="gd-hero card ${next.done?'gd-done':''}">
      <div class="gd-hero-copy">
        <div class="eyebrow">${next.done?'Shipment complete':'Next step'}</div>
        <strong>${escapeHtml(next.label)}</strong>
        <p>${escapeHtml(next.sub)}</p>
      </div>
      ${next.done?`<button class="btn primary" id="gdCreateDrafts">Create Website Drafts</button>`:`<button class="btn primary" id="gdContinue" ${next.disabled?'disabled':''}>${escapeHtml(next.label)}</button>`}
    </div>
    <div class="gd-progress card">
      <div class="gd-progress-head"><div><strong>${steps.filter(s=>s.done).length} of ${steps.length} steps complete</strong><span>${state.units.length} units · ${c.gs.length} models</span></div><b>${pct}%</b></div>
      <div class="gd-bar"><span style="width:${pct}%"></span></div>
      <div class="gd-steps">${steps.map((s,i)=>`<button class="gd-step ${s.done?'done':''}" data-go="${s.go}"><span class="gd-step-icon">${s.done?'✓':i+1}</span><span class="gd-step-copy"><b>${escapeHtml(s.title)}</b><small>${escapeHtml(s.desc)}${s.auto?' · automatic':''}</small></span><span class="gd-step-arrow">›</span></button>`).join('')}</div>
    </div>`;

  dash.querySelectorAll('.gd-step').forEach(btn=>btn.onclick=()=>show(btn.dataset.go));
  const cont=dash.querySelector('#gdContinue');
  if(cont&&!next.disabled)cont.onclick=()=>{
    if(next.finish){
      const workflow=ensureWorkflowState();workflow.completedAt=new Date().toISOString();state.status='Ready for Listing';save();toast('Shipment processing complete');renderGuidedDashboard();
    }else if(next.go)show(next.go);
  };
  const drafts=dash.querySelector('#gdCreateDrafts');if(drafts)drafts.onclick=()=>{show('catalog');setTimeout(()=>document.getElementById('createWebsiteDrafts')?.scrollIntoView({behavior:'smooth',block:'center'}),100);};

  const oldTasks=home.querySelector('.tasks');if(oldTasks)oldTasks.classList.add('gd-old-tasks');
  const oldStats=home.querySelector('.stats');if(oldStats)oldStats.classList.add('gd-old-stats');
  const oldFinish=document.getElementById('workflowFinishCard');if(oldFinish)oldFinish.style.display='none';
}

function firstUnpricedIndex(){
  const gs=groups();
  const i=gs.findIndex(g=>{const v=state.units[g.indexes[0]]?.premier;return v===null||v===undefined||v==='';});
  return i<0?Math.max(0,gs.length-1):i;
}
function firstIncompleteUnitIndex(){
  const i=state.units.findIndex(u=>{
    const hasMain=photoCount(u,'front')>0||Boolean(researchImageForUnit(u));
    const hasTag=photoCount(u,'tag')>0;
    return !(hasMain&&hasTag);
  });
  return i<0?Math.max(0,state.units.length-1):i;
}

const gdBaseShow=show;
show=function(id){
  gdBaseShow(id);
  if(id==='home')renderGuidedDashboard();
  if(id==='prices'&&state?.units?.length){
    priceIndex=firstUnpricedIndex();renderPrice();setTimeout(()=>document.getElementById('premier')?.focus(),50);
  }
  if(id==='photos'&&state?.units?.length){
    unitIndex=firstIncompleteUnitIndex();renderUnit();
  }
  if(id==='catalog'){
    const heading=document.querySelector('#catalog .head h2');if(heading)heading.textContent='Product Details';
    const copy=document.querySelector('#catalog .head p');if(copy)copy.textContent='Premier Intake researches these automatically. Only fix items marked Needs review, Not found, or Lookup error.';
  }
};

const gdBaseRenderPrice=renderPrice;
renderPrice=function(){
  gdBaseRenderPrice();
  const retail=document.getElementById('retail'),premier=document.getElementById('premier');
  if(retail){
    retail.readOnly=true;retail.classList.add('gd-readonly');
    const field=retail.closest('.field');
    if(field&&!field.querySelector('.gd-edit-retail')){
      const btn=document.createElement('button');btn.type='button';btn.className='gd-edit-retail';btn.textContent='Edit MSRP';
      btn.onclick=()=>{retail.readOnly=false;retail.classList.remove('gd-readonly');retail.focus();btn.remove();};
      field.querySelector('label')?.appendChild(btn);
    }
  }
  if(premier){premier.placeholder='Type Premier price';setTimeout(()=>premier.focus(),30);premier.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();document.getElementById('nextPrice')?.click();}};}
  const done=document.getElementById('priceDone');if(done?.style.display!=='none'){
    const btn=done.querySelector('.btn');if(btn){btn.textContent='Continue to Photos';btn.onclick=()=>show('photos');}
  }
};

const gdBaseRenderReview=renderReview;
renderReview=function(){
  gdBaseRenderReview();
  const button=document.querySelector('#review .wf-review-complete');if(button){
    const workflow=ensureWorkflowState();
    button.textContent=workflow.reviewed?'✓ Reviewed — Continue to Pricing':'Looks Good — Continue to Pricing';
    button.className='btn primary wide wf-review-complete';
    button.onclick=()=>{workflow.reviewed=true;save();toast('Shipment reviewed');show('prices');};
  }
};

const gdNextUnit=document.getElementById('nextUnit');
if(gdNextUnit)gdNextUnit.onclick=()=>{
  const u=state.units[unitIndex],g=groups().find(x=>x.model===u.model),data=g?listingData(g):null;
  const hasMain=photoCount(u,'front')>0||Boolean(data?.image_url),hasTag=photoCount(u,'tag')>0;
  if(!hasMain){toast('Use the verified stock photo or upload a main photo first');return;}
  if(!hasTag){toast('Add the model / serial tag photo first');return;}
  if(unitIndex<state.units.length-1){unitIndex++;renderUnit();toast('Saved. Next appliance.');}
  else{toast('Photos complete');show('home');}
};

const gdBaseUpdateStats=updateStats;
updateStats=function(){gdBaseUpdateStats();renderGuidedDashboard();};

const guidedCss=document.createElement('style');guidedCss.textContent=`
.gd-dashboard{display:grid;gap:13px;margin-top:14px}.gd-hero{display:flex;align-items:center;justify-content:space-between;gap:18px;border-color:#cfdce7;background:linear-gradient(145deg,#fff,#f8fbfd)}.gd-hero.gd-done{border-color:#b5ddc4;background:linear-gradient(145deg,#f8fffa,#eef9f2)}.gd-hero-copy strong{display:block;font-size:22px;margin-top:3px}.gd-hero-copy p{margin:5px 0 0;color:var(--muted);font-size:13px;line-height:1.45}.gd-hero .btn{min-width:245px}.gd-progress{padding:16px}.gd-progress-head{display:flex;align-items:center;justify-content:space-between;gap:12px}.gd-progress-head strong{display:block;font-size:15px}.gd-progress-head span{display:block;color:var(--muted);font-size:11px;margin-top:2px}.gd-progress-head b{font-size:20px;color:var(--navy)}.gd-bar{height:8px;background:#e8edf1;border-radius:999px;overflow:hidden;margin:12px 0 14px}.gd-bar span{display:block;height:100%;background:var(--good);border-radius:999px;transition:width .25s}.gd-steps{display:grid;gap:7px}.gd-step{width:100%;display:grid;grid-template-columns:38px 1fr auto;align-items:center;gap:10px;border:1px solid var(--line);border-radius:13px;background:#fff;padding:10px 12px;text-align:left}.gd-step-icon{width:32px;height:32px;border-radius:999px;background:#eef3f7;color:var(--navy);display:grid;place-items:center;font-size:12px;font-weight:950}.gd-step.done .gd-step-icon{background:var(--goodbg);color:var(--good)}.gd-step-copy b{display:block;font-size:13px}.gd-step-copy small{display:block;color:var(--muted);font-size:10px;margin-top:2px}.gd-step-arrow{color:#98a2ad;font-size:20px}.gd-old-tasks{display:none!important}.gd-old-stats{margin-top:13px}.gd-readonly{background:#f5f7f9!important;border-color:#e1e6ea!important;color:#52606d}.gd-edit-retail{border:0;background:transparent;color:var(--blue);font-size:10px;font-weight:900;margin-left:8px;padding:0}.price .field:first-of-type .hint:before{content:'Already filled from the manifest. ';font-weight:800;color:var(--good)}#catalog .sticky-actions{margin-top:20px}@media(max-width:760px){.gd-hero{flex-direction:column;align-items:stretch}.gd-hero .btn{min-width:0}.gd-progress-head{align-items:flex-start}.gd-step{grid-template-columns:34px 1fr auto}.gd-old-stats{display:none!important}}
`;document.head.appendChild(guidedCss);

const landingCopy=document.querySelector('#landing > .sub');if(landingCopy)landingCopy.textContent='Upload the manifest once. Premier Intake will research the models automatically and guide you through review, pricing, photos, and finish.';
const catalogTask=document.querySelector('#home .task[data-go="catalog"] strong');if(catalogTask)catalogTask.textContent='Product Details';
const priceTask=document.querySelector('#home .task[data-go="prices"] strong');if(priceTask)priceTask.textContent='Premier Prices';
const photoTask=document.querySelector('#home .task[data-go="photos"] strong');if(photoTask)photoTask.textContent='Photos & Unit Tags';

if(state?.units?.length){ensureWorkflowState();renderGuidedDashboard();}
