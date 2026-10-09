const PREMIER_PRICING_TOOLS_VERSION=1;
const ptBaseListingData=listingData;
const ptActive=new Set();
let ptPump=null;

listingData=function(g){
  const data=ptBaseListingData(g);
  const custom=state?.titleOverrides?.[g.model];
  if(typeof custom==='string'&&custom.trim())data.title=custom.trim();
  const market=state?.marketPrices?.[g.model]||{};
  data.marketPrice=market.current_price??market.sale_price??null;
  data.marketRegular=market.regular_price??null;
  data.marketHost=market.source_host||'';
  data.marketStatus=market.status||'';
  return data;
};

function ptRecord(model){return state?.marketPrices?.[model]||null;}
function ptFresh(record){
  const t=Date.parse(record?.checkedAt||'');
  return Number.isFinite(t)&&Date.now()-t<6*60*60*1000;
}
function ptLabel(record){
  if(record?.status==='found'&&record.current_price!=null)return money(record.current_price);
  if(record?.status==='searching')return 'Checking…';
  if(record?.status==='not_found')return 'Not found';
  if(record?.status==='error')return 'Unavailable';
  return 'Waiting…';
}
function ptApplyRetail(g,price){
  if(price==null||!Number.isFinite(Number(price)))return;
  const first=state.units[g.indexes[0]],current=first?.retail;
  if(current==null||current===''||Number(current)===Number(g.msrp)){
    g.indexes.forEach(i=>state.units[i].retail=Number(price));
  }
}
function ptRefreshRow(model){
  const row=document.querySelector(`.pt-price-row[data-model="${CSS.escape(model)}"]`);
  if(!row)return;
  const record=ptRecord(model),g=groups().find(x=>x.model===model),u=g?state.units[g.indexes[0]]:null;
  const price=row.querySelector('.pt-web-price'),source=row.querySelector('.pt-web-source'),retail=row.querySelector('.pt-retail');
  if(price)price.textContent=ptLabel(record);
  if(source)source.textContent=record?.source_host?`from ${record.source_host}`:record?.status==='not_found'?'No exact-model price found':'';
  if(retail&&u)retail.textContent=u.retail!=null?money(u.retail):'—';
}
async function ptLookup(g,force=false){
  const existing=ptRecord(g.model);
  if(ptActive.has(g.model)||(!force&&existing&&ptFresh(existing)&&['found','not_found'].includes(existing.status)))return;
  ptActive.add(g.model);state.marketPrices=state.marketPrices||{};
  state.marketPrices[g.model]={...(existing||{}),status:'searching',checkedAt:new Date().toISOString()};
  ptRefreshRow(g.model);
  try{
    const e=state.enrichment?.[g.model]||{};
    const response=await fetch('/api/market_price',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:g.model,brand:e.brand||g.brand||'',item:g.item||'',description:g.description||'',source_url:e.source_url||''})});
    const result=await response.json();
    if(!response.ok||result.error)throw new Error(result.error||`Price lookup failed (${response.status})`);
    state.marketPrices[g.model]={...result,checkedAt:new Date().toISOString()};
    if(result.status==='found')ptApplyRetail(g,result.current_price);
    save();
  }catch(error){
    state.marketPrices[g.model]={status:'error',error:error.message,checkedAt:new Date().toISOString()};save();
  }finally{ptActive.delete(g.model);ptRefreshRow(g.model);}
}
function ptEnsurePrices(){
  if(ptPump)return ptPump;
  const queue=groups().filter(g=>{const r=ptRecord(g.model);return !r||!ptFresh(r)||r.status==='error'||r.status==='searching';});
  let cursor=0;
  async function worker(){while(cursor<queue.length)await ptLookup(queue[cursor++]);}
  ptPump=Promise.all(Array.from({length:Math.min(2,queue.length)},()=>worker())).finally(()=>ptPump=null);
  return ptPump;
}
function ptSaveTitle(input){
  const g=groups().find(x=>x.model===input.dataset.model);if(!g)return;
  const value=input.value.trim(),base=String(ptBaseListingData(g).title||'').trim();
  state.titleOverrides=state.titleOverrides||{};
  if(!value||value===base)delete state.titleOverrides[g.model];else state.titleOverrides[g.model]=value;
  save();
  const heading=input.closest('.pt-price-row')?.querySelector('.pt-title');if(heading)heading.textContent=value||base;
}
function ptDetails(g,data){
  const first=state.units[g.indexes[0]],photo=typeof getPhoto==='function'?getPhoto(first.unitId,'front'):null,hero=listingPhotoUrl(photo)||data.image_url||'';
  const specs=Object.entries(data.specs||{}).slice(0,10),features=(data.features||[]).slice(0,5);
  return `<div class="pt-details-grid"><div class="pt-image">${hero?`<img src="${escAttr(hero)}" alt="">`:'<span>No image available</span>'}</div><div><p>${escapeHtml((typeof aboutText==='function'?aboutText(data,g):data.description)||'No description available.')}</p>${features.length?`<ul>${features.map(x=>`<li>${escapeHtml(x)}</li>`).join('')}</ul>`:''}${specs.length?`<div class="pt-specs">${specs.map(([k,v])=>`<div><b>${escapeHtml(k)}</b><span>${escapeHtml(String(v))}</span></div>`).join('')}</div>`:''}</div></div>`;
}

renderPricingList=function(){
  if(!state?.units?.length)return;
  const screen=document.getElementById('prices'),oldCard=document.getElementById('priceCard'),oldDone=document.getElementById('priceDone');
  if(oldCard)oldCard.style.display='none';if(oldDone)oldDone.style.display='none';
  const heading=screen.querySelector('.head h2');if(heading)heading.textContent='Price Your Inventory';
  const copy=screen.querySelector('.head p');if(copy)copy.textContent='Enter the Premier price for each appliance. A suggested price is shown to help.';
  let wrap=document.getElementById('sfPriceList');if(!wrap){wrap=document.createElement('div');wrap.id='sfPriceList';screen.appendChild(wrap);}
  const gs=groups();
  wrap.innerHTML=`<div class="card sf-price-toolbar"><div><div class="eyebrow">Quick pricing</div><strong id="sfPriceProgress"></strong><p>Tap an appliance to see its details.</p></div></div><div class="sf-price-list">${gs.map(g=>{const data=listingData(g),u=state.units[g.indexes[0]],r=ptRecord(g.model),done=u.premier!==null&&u.premier!==undefined&&u.premier!=='';return `<article class="sf-price-row pt-price-row ${done?'done':''}" data-model="${escAttr(g.model)}"><button class="sf-price-product pt-open" type="button"><div class="eyebrow">${escapeHtml(data.brand||g.item)}</div><strong class="pt-title">${escapeHtml(data.title)}</strong><span>Model ${escapeHtml(g.model)} · ${g.qty} unit${g.qty===1?'':'s'}</span><div class="pt-compare"><span><b>Price online</b><em class="pt-web-price">${escapeHtml(ptLabel(r))}</em><small class="pt-web-source">${r?.source_host?`from ${escapeHtml(r.source_host)}`:''}</small></span><span><b>MSRP</b><em>${money(g.msrp)}</em><small>From the shipment list</small></span></div><small class="pt-hint">Tap for product details</small></button><div class="pt-edit"><label><span>Premier price</span><div class="money"><i>$</i><input class="sf-price-input" data-model="${escAttr(g.model)}" inputmode="decimal" value="${u.premier??''}" placeholder="0.00"></div></label><details class="pt-more"><summary>More: website title and cost</summary><label><span>Website title</span><input class="pt-title-input" data-model="${escAttr(g.model)}" value="${escAttr(data.title)}"></label><small>Retail price on the website: <b class="pt-retail">${u.retail!=null?money(u.retail):'—'}</b> · Your cost: ${money(g.cost)}</small></details></div><div class="pt-details" hidden>${ptDetails(g,data)}</div></article>`;}).join('')}</div><div class="sf-price-footer"><button class="btn secondary" id="sfPriceBack">← Back</button><button class="btn primary" id="sfPriceContinue">Save Prices — Continue</button></div>`;
  wrap.querySelector('#sfPriceBack').onclick=()=>show('home');
  const inputs=[...wrap.querySelectorAll('.sf-price-input')];
  inputs.forEach((input,index)=>{input.oninput=()=>savePriceInput(input);input.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();savePriceInput(input);(inputs[index+1]||document.getElementById('sfPriceContinue'))?.focus();}};});
  wrap.querySelectorAll('.pt-title-input').forEach(input=>{input.onchange=()=>ptSaveTitle(input);input.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();input.blur();}};});
  wrap.querySelectorAll('.pt-open').forEach(button=>button.onclick=()=>{const row=button.closest('.pt-price-row'),panel=row.querySelector('.pt-details'),open=panel.hidden;panel.hidden=!open;button.querySelector('.pt-hint').textContent=open?'Hide product details':'Tap for product details';});
  wrap.querySelector('#sfPriceContinue').onclick=()=>{inputs.forEach(savePriceInput);if(guidedCounts().priced!==gs.length){toast('Finish the remaining Premier prices first');return;}show('photos');};
  updatePriceListProgress();const first=inputs.find(x=>!x.value);setTimeout(()=>first?.focus(),60);ptEnsurePrices();
  window.premierRuntime?.emit('render:pricing:after',{groups:gs,wrap});
};

const ptCss=document.createElement('style');ptCss.textContent=`.pt-price-row{grid-template-columns:minmax(0,1.2fr) minmax(250px,.8fr)!important;align-items:start!important}.pt-open{appearance:none;border:0;background:transparent;text-align:left;color:inherit;width:100%;padding:0;cursor:pointer}.pt-compare{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin-top:9px}.pt-compare>span{display:block;background:#f6f8fa;border:1px solid #e7ebef;border-radius:10px;padding:8px}.pt-compare b,.pt-compare em,.pt-compare small{display:block}.pt-compare b{font-size:12px;text-transform:uppercase;color:#687582}.pt-compare em{font-style:normal;font-size:13px;font-weight:900;margin-top:2px}.pt-compare small{font-size:12px;color:#7b8792;margin-top:2px}.pt-hint{display:inline-block!important;margin-top:8px!important;background:#edf3f8;color:var(--navy)!important;padding:5px 8px;border-radius:999px;font-size:12px!important;font-weight:900}.pt-edit{display:grid;gap:9px}.pt-edit label>span{display:block;font-size:12px;font-weight:900;color:#53606d;margin-bottom:5px}.pt-title-input{width:100%;min-height:47px;border:1px solid #cfd6dd;border-radius:11px;padding:8px 10px;font-size:16px;font-weight:750;background:#fff}.pt-edit>small{font-size:12px;color:var(--muted)}.pt-more>summary{cursor:pointer;min-height:40px;display:flex;align-items:center;font-size:13px;font-weight:850;color:var(--muted)}.pt-more>label{display:block;margin:6px 0 8px}.pt-more>small{display:block;font-size:13px;color:var(--muted)}.pt-details{grid-column:1/-1;border-top:1px solid var(--line);padding-top:13px}.pt-details-grid{display:grid;grid-template-columns:170px 1fr;gap:14px}.pt-image{min-height:170px;background:#f7f8f9;border:1px solid var(--line);border-radius:12px;display:grid;place-items:center;color:var(--muted);font-size:12px;overflow:hidden}.pt-image img{width:100%;height:100%;max-height:220px;object-fit:contain;padding:8px}.pt-details p,.pt-details li{font-size:12px;line-height:1.5;color:#46535f}.pt-specs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px}.pt-specs>div{background:#f6f8fa;border-radius:8px;padding:7px}.pt-specs b,.pt-specs span{display:block;font-size:12px}@media(max-width:900px){.pt-price-row{grid-template-columns:1fr!important}.pt-details{grid-column:1}.pt-compare{grid-template-columns:repeat(3,1fr)}}@media(max-width:600px){.pt-compare{grid-template-columns:1fr}.pt-details-grid{grid-template-columns:1fr}.pt-specs{grid-template-columns:1fr}}`;document.head.appendChild(ptCss);
