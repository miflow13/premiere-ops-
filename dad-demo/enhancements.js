const ENRICHMENT_VERSION=4;

function genericResearchTitle(value){
  return /customer care|owners? center|service\s*&\s*support|welcome to|support center|product help|owner support/i.test(String(value||''));
}
function cleanListingTitle(g,e){
  const researched=String(e?.title||'').trim();
  if(researched && !genericResearchTitle(researched))return researched;
  const manifest=String(g.description||'').trim();
  if(manifest)return manifest;
  const brand=String(e?.brand||'').trim();
  return `${brand?brand+' ':''}${g.item||'Appliance'} ${g.model}`.trim();
}
function cleanListingDescription(g,e){
  const researched=String(e?.description||'').trim();
  if(researched && !genericResearchTitle(researched))return researched;
  return String(g.description||`Model ${g.model}`).trim();
}

if(state?.units?.length && state.lookupVersion!==ENRICHMENT_VERSION){
  state.enrichment={};
  state.websiteDrafts={};
  state.lookupVersion=ENRICHMENT_VERSION;
  save();
  setTimeout(()=>researchAllModels(false),250);
}

async function enrichModel(g,force=false){
  const existing=state.enrichment?.[g.model];
  if(existing&&!force&&['found','review','not_found'].includes(existing.status))return existing;
  state.enrichment[g.model]={status:'searching'};save();
  try{
    const response=await fetch('/api/enrich2',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({model:g.model,hint:[g.item,g.description].filter(Boolean).join(' ')})
    });
    if(!response.ok)throw new Error(`Lookup failed (${response.status})`);
    const result=await response.json();
    state.enrichment[g.model]=result;
  }catch(err){
    state.enrichment[g.model]={status:'error',model:g.model,error:err.message,description:g.description||'',specs:{},confidence:'low'};
  }
  save();
  if(currentScreen==='catalog')renderCatalog();
  return state.enrichment[g.model];
}

function listingData(g){
  const e=state.enrichment?.[g.model]||{};
  const first=state.units[g.indexes[0]];
  const specs=e.specs&&typeof e.specs==='object'?e.specs:{};
  return{
    title:cleanListingTitle(g,e),
    description:cleanListingDescription(g,e),
    specs,
    image:e.image||'',
    brand:e.brand||'',
    source_url:e.source_url||'',
    confidence:e.confidence||'unknown',
    status:e.status||'pending',
    retail:first.retail??g.msrp,
    premier:first.premier,
    qty:g.qty
  };
}

function renderCustomerPreview(onlyModel=null){
  const grid=document.getElementById('customerGrid');grid.innerHTML='';
  const gs=groups().filter(g=>!onlyModel||g.model===onlyModel);
  gs.forEach(g=>{
    const data=listingData(g),first=state.units[g.indexes[0]],photo=getPhoto(first.unitId,'front');
    const specs=Object.entries(data.specs).slice(0,5);
    const uploaded=photo?.processedUrl||'';
    const fallback=!uploaded?data.image:'';
    const image=uploaded||fallback;
    const imageLabel=uploaded?'Premier photo':fallback?'Manufacturer / source photo':'';
    const imageHtml=image
      ? `<img src="${escapeHtml(image)}" alt="${escapeHtml(data.title)}" onerror="this.parentElement.innerHTML='Photo unavailable'">${imageLabel?`<span style="position:absolute;left:8px;bottom:8px;background:rgba(255,255,255,.9);padding:4px 7px;border-radius:999px;font-size:9px;font-weight:800;color:#465466">${escapeHtml(imageLabel)}</span>`:''}`
      : 'Photo will appear here';
    const card=document.createElement('article');card.className='customer-card';
    card.innerHTML=`<div class="customer-image" style="position:relative">${imageHtml}</div><div class="customer-body"><h3>${escapeHtml(data.title)}</h3><div class="catalog-model">${escapeHtml(g.model)}</div>${data.premier!=null?`<div><span class="customer-msrp">${money(data.retail)}</span><div class="customer-price">${money(data.premier)}</div></div>`:`<div class="customer-price">${money(data.retail)}</div>`}<div class="customer-specs">${specs.map(([k,v])=>`<div><strong>${escapeHtml(k)}:</strong> ${escapeHtml(String(v))}</div>`).join('')}</div><p class="catalog-desc">${escapeHtml(data.description)}</p>${data.source_url?`<div class="source-line">Details sourced from ${escapeHtml(data.source_url)}</div>`:''}</div>`;
    grid.appendChild(card);
  });
}

const createDraftButton=document.getElementById('createWebsiteDrafts');
if(createDraftButton){
  createDraftButton.onclick=async()=>{
    const gs=groups();let created=0;let liveConfigured=false;
    for(const g of gs){
      const data=listingData(g);
      if(!['found','review'].includes(data.status))continue;
      const first=state.units[g.indexes[0]],photo=getPhoto(first.unitId,'front');
      try{
        const response=await fetch('/api/woo',{
          method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({
            model:g.model,
            title:data.title,
            description:data.description,
            specs:data.specs,
            quantity:g.qty,
            regular_price:data.retail,
            sale_price:data.premier,
            image_url:photo?.processedUrl?'':data.image
          })
        });
        const result=await response.json();
        state.websiteDrafts[g.model]=result;
        liveConfigured=liveConfigured||Boolean(result.live);
        created++;
      }catch(err){
        state.websiteDrafts[g.model]={demo:true,status:'draft',error:err.message};
        created++;
      }
    }
    save();renderCatalog();renderCustomerPreview();
    toast(liveConfigured?`${created} WooCommerce drafts created`:`${created} demo website drafts prepared`);
    show('customer');
  };
}
