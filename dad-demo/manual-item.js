const PREMIER_MANUAL_ITEM_VERSION=1;

function miMoney(value){
  if(value===null||value===undefined||value==='')return null;
  const parsed=Number(String(value).replace(/[$,\s]/g,''));
  return Number.isFinite(parsed)?parsed:null;
}

function miEnsureModal(){
  let modal=document.getElementById('miModal');
  if(modal)return modal;

  modal=document.createElement('div');
  modal.id='miModal';
  modal.className='mi-modal';
  modal.setAttribute('aria-hidden','true');
  modal.innerHTML=`
    <div class="mi-backdrop" data-mi-close></div>
    <section class="mi-panel" role="dialog" aria-modal="true" aria-labelledby="miTitle">
      <div class="mi-head">
        <div>
          <div class="eyebrow">Quick intake</div>
          <h2 id="miTitle">Add Individual Item</h2>
          <p>Add one appliance without uploading a manifest. Premier Intake will research the model automatically.</p>
        </div>
        <button type="button" class="mi-close" data-mi-close aria-label="Close">×</button>
      </div>

      <form id="miForm">
        <div class="mi-grid">
          <label class="mi-field mi-wide">
            <span>Model number <b>Required</b></span>
            <input id="miModel" autocomplete="off" autocapitalize="characters" placeholder="e.g. WRS315SDHZ" required>
          </label>

          <label class="mi-field">
            <span>Brand <b>Required</b></span>
            <input id="miBrand" autocomplete="off" placeholder="Whirlpool" required>
          </label>

          <label class="mi-field">
            <span>Appliance category <b>Required</b></span>
            <input id="miItem" autocomplete="off" placeholder="Refrigerator" required>
          </label>

          <label class="mi-field">
            <span>Inventory category</span>
            <input value="New Appliances" readonly aria-label="Inventory category">
          </label>

          <label class="mi-field">
            <span>Quantity</span>
            <input id="miQty" inputmode="numeric" type="number" min="1" max="50" value="1">
          </label>

          <label class="mi-field">
            <span>MSRP / retail</span>
            <div class="mi-money"><i>$</i><input id="miMsrp" inputmode="decimal" placeholder="0.00"></div>
          </label>

          <label class="mi-field">
            <span>Premier price</span>
            <div class="mi-money"><i>$</i><input id="miPremier" inputmode="decimal" placeholder="Optional"></div>
          </label>

          <label class="mi-field">
            <span>Internal cost</span>
            <div class="mi-money"><i>$</i><input id="miCost" inputmode="decimal" placeholder="Optional"></div>
          </label>

          <label class="mi-field mi-wide">
            <span>Notes / description</span>
            <textarea id="miDescription" rows="2" placeholder="Optional — finder research can fill the customer-facing description."></textarea>
          </label>
        </div>

        <div id="miCurrentNotice" class="mi-notice" hidden>
          Your current shipment will be saved to History before this one-item intake opens.
        </div>
        <div id="miError" class="mi-error" role="alert"></div>

        <div class="mi-actions">
          <button type="button" class="btn secondary" data-mi-close>Cancel</button>
          <button type="submit" class="btn primary" id="miSubmit">Add & Research</button>
        </div>
      </form>
    </section>`;
  document.body.appendChild(modal);

  modal.querySelectorAll('[data-mi-close]').forEach(button=>{
    button.addEventListener('click',()=>closeIndividualItem());
  });
  modal.querySelector('#miForm').addEventListener('submit',miSubmit);
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&modal.classList.contains('open'))closeIndividualItem();
  });
  return modal;
}

// `prefill` (optional) restores the details of an earlier item, e.g. from
// Start Again on an item record that was closed before it was finished.
function openIndividualItem(prefill=null){
  const modal=miEnsureModal();
  const form=modal.querySelector('#miForm');
  form.reset();
  modal.querySelector('#miQty').value='1';
  if(prefill&&typeof prefill==='object'){
    const fields={miModel:prefill.model,miBrand:prefill.brand,miItem:prefill.item,miQty:prefill.qty,miMsrp:prefill.msrp,miPremier:prefill.premier,miCost:prefill.cost,miDescription:prefill.description};
    for(const [id,value] of Object.entries(fields)){
      if(value!==null&&value!==undefined&&value!=='')modal.querySelector('#'+id).value=String(value);
    }
  }
  modal.querySelector('#miError').textContent='';
  const notice=modal.querySelector('#miCurrentNotice');
  if(notice)notice.hidden=!Boolean(state?.units?.length);
  modal.classList.add('open');
  modal.setAttribute('aria-hidden','false');
  document.body.classList.add('mi-open');
  setTimeout(()=>modal.querySelector('#miModel')?.focus(),30);
}
window.openIndividualItem=openIndividualItem;

function closeIndividualItem(){
  const modal=document.getElementById('miModal');
  if(!modal)return;
  modal.classList.remove('open');
  modal.setAttribute('aria-hidden','true');
  document.body.classList.remove('mi-open');
}
window.closeIndividualItem=closeIndividualItem;

async function miSubmit(event){
  event.preventDefault();
  const modal=miEnsureModal();
  const error=modal.querySelector('#miError');
  const submit=modal.querySelector('#miSubmit');
  error.textContent='';

  const model=String(modal.querySelector('#miModel').value||'')
    .toUpperCase()
    .replace(/^MODEL\s*(?:#|NO\.?|NUMBER)?\s*[:#-]?\s*/i,'')
    .replace(/\s+/g,'')
    .trim();

  if(!model){
    error.textContent='Enter a model number.';
    modal.querySelector('#miModel').focus();
    return;
  }

  const brand=String(modal.querySelector('#miBrand').value||'').trim();
  const item=String(modal.querySelector('#miItem').value||'').trim();
  if(!brand){
    error.textContent='Enter the appliance brand so WooCommerce can assign the brand category.';
    modal.querySelector('#miBrand').focus();
    return;
  }
  if(!item){
    error.textContent='Enter the appliance category so WooCommerce can categorize the listing.';
    modal.querySelector('#miItem').focus();
    return;
  }
  const condition='new';
  const description=String(modal.querySelector('#miDescription').value||'').trim();
  const qty=Math.max(1,Math.min(50,Number(modal.querySelector('#miQty').value)||1));
  const msrp=miMoney(modal.querySelector('#miMsrp').value);
  const premier=miMoney(modal.querySelector('#miPremier').value);
  const cost=miMoney(modal.querySelector('#miCost').value);

  submit.disabled=true;
  submit.textContent='Creating…';

  try{
    if(state?.units?.length){
      save({reason:'manual-item-switch',immediate:true});
      try{await window.premierRuntime?.emitAsync('shipment:flush',{reason:'manual-item-switch',manifestId:state.manifestId});}catch{}
    }

    if(typeof clearSessionPhotos==='function')clearSessionPhotos();

    const now=new Date().toISOString();
    const units=Array.from({length:qty},(_,index)=>({
      unitId:`PRI-M-${Date.now().toString(36).toUpperCase()}-${String(index+1).padStart(2,'0')}`,
      sourceRow:index+1,
      model,
      brand,
      item,
      condition,
      description,
      msrp,
      cost,
      retail:msrp,
      premier,
      photos:{front:false,tag:false,damage:false}
    }));

    state={
      shipmentName:`Individual · ${brand?brand+' ':''}${model}`,
      sourceFilename:'Manual item',
      importedAt:now,
      createdAt:now,
      status:'In progress',
      issues:[],
      units,
      enrichment:{},
      websiteDrafts:{},
      lookupVersion:typeof LOOKUP_VERSION!=='undefined'?LOOKUP_VERSION:null,
      manualEntry:true
    };

    selectedManifest=null;
    priceIndex=0;
    unitIndex=0;
    save({reason:'manual-item'});
    closeIndividualItem();
    show('catalog');
    toast(`${qty} item${qty===1?'':'s'} added · researching ${model}`);
    researchAllModels(false);
  }catch(err){
    error.textContent=err?.message||'Could not create this item.';
  }finally{
    submit.disabled=false;
    submit.textContent='Add & Research';
  }
}

const miCss=document.createElement('style');
miCss.textContent=`
body.mi-open{overflow:hidden}
.mi-modal{position:fixed;inset:0;z-index:9000;display:none;align-items:center;justify-content:center;padding:20px}
.mi-modal.open{display:flex}
.mi-backdrop{position:absolute;inset:0;background:rgba(17,32,47,.52);backdrop-filter:blur(4px)}
.mi-panel{position:relative;width:min(680px,100%);max-height:min(760px,92vh);overflow:auto;background:#fff;border:1px solid var(--line);border-radius:22px;padding:24px;box-shadow:0 28px 90px rgba(17,32,47,.28)}
.mi-head{display:flex;justify-content:space-between;gap:18px;align-items:flex-start;margin-bottom:20px}
.mi-head h2{margin:4px 0 6px;font-size:25px;color:var(--navy)}
.mi-head p{margin:0;color:var(--muted);font-size:12px;line-height:1.5;max-width:520px}
.mi-close{border:0;background:#eef2f5;color:#405060;width:38px;height:38px;border-radius:12px;font-size:24px;line-height:1;cursor:pointer}
.mi-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:13px}
.mi-field{display:block}
.mi-field.mi-wide{grid-column:1/-1}
.mi-field>span{display:flex;justify-content:space-between;gap:8px;margin-bottom:6px;color:#53606d;font-size:12px;font-weight:900}
.mi-field>span b{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--navy)}
.mi-field input,.mi-field textarea,.mi-field select{width:100%;box-sizing:border-box;border:1px solid #cbd6df;border-radius:12px;background:#fff;padding:12px 13px;font:inherit;color:var(--navy);outline:none}
.mi-field input,.mi-field select{height:46px}.mi-field textarea{resize:vertical;min-height:72px}
.mi-field input:focus,.mi-field textarea:focus,.mi-field select:focus{border-color:var(--navy);box-shadow:0 0 0 3px rgba(23,50,77,.08)}
.mi-money{position:relative}.mi-money i{position:absolute;left:13px;top:50%;transform:translateY(-50%);font-style:normal;color:var(--muted);font-weight:800}.mi-money input{padding-left:28px}
.mi-notice{margin-top:14px;padding:11px 12px;border-radius:11px;background:#fff7e9;color:#77511f;font-size:12px;font-weight:750;line-height:1.45}
.mi-error{min-height:20px;padding-top:7px;color:#a43a32;font-size:13px;font-weight:800}
.mi-actions{display:flex;justify-content:flex-end;gap:9px;margin-top:8px}.mi-actions .btn{min-width:140px}
@media(max-width:620px){
  .mi-modal{padding:10px;align-items:flex-end}
  .mi-panel{width:100%;max-height:94vh;border-radius:22px 22px 12px 12px;padding:19px}
  .mi-grid{grid-template-columns:1fr}
  .mi-field.mi-wide{grid-column:auto}
  .mi-actions{position:sticky;bottom:-19px;margin:10px -19px -19px;padding:12px 19px 19px;background:linear-gradient(transparent,#fff 18%,#fff)}
  .mi-actions .btn{flex:1;min-width:0}
}
`;
document.head.appendChild(miCss);
