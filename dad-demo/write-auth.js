const PREMIER_WRITE_AUTH_VERSION=2;
const writeAuthState={configured:null,authenticated:false,loading:false};

function waEnsureUi(){
  const screen=document.getElementById('live-prices');if(!screen)return;
  let bar=document.getElementById('waAccessBar');
  if(!bar){
    bar=document.createElement('div');bar.id='waAccessBar';bar.className='card wa-access-bar';
    const toolbar=screen.querySelector('.lsp-toolbar');toolbar?.insertAdjacentElement('afterend',bar);
  }
  if(!document.getElementById('waModal')){
    const modal=document.createElement('div');modal.id='waModal';modal.className='wa-modal';modal.innerHTML=`
      <div class="wa-modal-card" role="dialog" aria-modal="true" aria-labelledby="waModalTitle">
        <button class="wa-close" type="button" aria-label="Close">×</button>
        <div class="eyebrow">Secure website editing</div>
        <h3 id="waModalTitle">Unlock live changes</h3>
        <p>Enter the Premier Intake editing password. This unlocks WooCommerce changes for this browser session.</p>
        <label class="field"><span>Password</span><input id="waPassword" type="password" autocomplete="current-password" placeholder="Editing password"></label>
        <div id="waError" class="wa-error"></div>
        <button class="btn primary wide" id="waUnlock" type="button">Unlock Editing</button>
      </div>`;
    document.body.appendChild(modal);
    modal.querySelector('.wa-close').onclick=waCloseModal;
    modal.onclick=e=>{if(e.target===modal)waCloseModal();};
    modal.querySelector('#waUnlock').onclick=waSubmitUnlock;
    modal.querySelector('#waPassword').onkeydown=e=>{if(e.key==='Enter')waSubmitUnlock();};
  }
}
function waOpenModal(){
  waEnsureUi();
  const modal=document.getElementById('waModal'),input=document.getElementById('waPassword'),error=document.getElementById('waError');
  if(error)error.textContent='';if(input)input.value='';
  modal?.classList.add('open');setTimeout(()=>input?.focus(),30);
}
function waCloseModal(){document.getElementById('waModal')?.classList.remove('open');}
async function waRefresh(){
  if(writeAuthState.loading)return writeAuthState;
  writeAuthState.loading=true;
  try{
    const response=await fetch('/api/auth',{cache:'no-store'}),result=await response.json();
    writeAuthState.configured=Boolean(result.configured);
    writeAuthState.authenticated=Boolean(result.authenticated);
  }catch{
    writeAuthState.configured=false;writeAuthState.authenticated=false;
  }finally{writeAuthState.loading=false;waRender();}
  return writeAuthState;
}
async function waSubmitUnlock(){
  const input=document.getElementById('waPassword'),button=document.getElementById('waUnlock'),error=document.getElementById('waError'),password=input?.value||'';
  if(!password){if(error)error.textContent='Enter the editing password.';return;}
  button.disabled=true;button.textContent='Unlocking…';if(error)error.textContent='';
  try{
    const response=await fetch('/api/auth',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password})});
    const result=await response.json();
    if(!response.ok||!result.authenticated)throw new Error(result.error||'Could not unlock editing.');
    writeAuthState.configured=true;writeAuthState.authenticated=true;waCloseModal();toast('Website editing unlocked ✓');waRender();renderLiveStoreRows();
  }catch(err){if(error)error.textContent=err.message;}
  finally{button.disabled=false;button.textContent='Unlock Editing';}
}
async function waLock(){
  try{await fetch('/api/auth',{method:'DELETE'});}catch{}
  writeAuthState.authenticated=false;toast('Website editing locked');waRender();renderLiveStoreRows();
}
function waRender(){
  waEnsureUi();
  const bar=document.getElementById('waAccessBar');if(!bar)return;
  const wooConnected=liveStoreState?.source==='woocommerce-api';
  const writesEnabled=Boolean(liveStoreState?.writable);
  if(!wooConnected){
    bar.innerHTML='<div><div class="eyebrow">Website editing</div><strong>WooCommerce connection required</strong><span>The live store must be connected before editing can be unlocked.</span></div>';
    return;
  }
  if(!writesEnabled){
    bar.innerHTML='<div><div class="eyebrow">Website editing</div><strong>Website editing disabled</strong><span>WooCommerce is connected, but the server-side write kill switch is off.</span></div>';
    return;
  }
  if(!writeAuthState.configured){
    bar.innerHTML='<div><div class="eyebrow">Website editing</div><strong>Editing password not configured</strong><span>Add PREMIER_APP_PASSWORD in Vercel before enabling live website changes.</span></div>';
    return;
  }
  if(writeAuthState.authenticated){
    bar.innerHTML='<div><div class="eyebrow">Website editing</div><strong class="wa-good">✓ Live editing unlocked</strong><span>Price and inventory changes can update WooCommerce from this browser.</span></div><button class="btn secondary compact" id="waLock">Lock Editing</button>';
    bar.querySelector('#waLock').onclick=waLock;
  }else{
    bar.innerHTML='<div><div class="eyebrow">Website editing</div><strong>Live changes are locked</strong><span>Unlock before changing prices or inventory on the website.</span></div><button class="btn primary compact" id="waOpen">Unlock Editing</button>';
    bar.querySelector('#waOpen').onclick=waOpenModal;
  }
}
function waApplyRowLocks(){
  if(liveStoreState?.source!=='woocommerce-api')return;
  const canWrite=Boolean(liveStoreState?.writable);
  const unlocked=canWrite&&writeAuthState.authenticated;
  document.querySelectorAll('#livePriceList .lsp-row').forEach(row=>{
    row.querySelectorAll('input').forEach(input=>{input.readOnly=!unlocked;input.title=unlocked?'':canWrite?'Unlock website editing first':'Website editing is disabled';});
    const button=row.querySelector('.lsp-update');
    if(button){
      button.disabled=!unlocked;
      button.textContent=unlocked?'Update Website':canWrite?'Unlock to Edit':'Editing Disabled';
    }
  });
}
const waBaseRenderRows=renderLiveStoreRows;
renderLiveStoreRows=function(){waBaseRenderRows();waEnsureUi();waRender();waApplyRowLocks();};

const waBaseUpdateProduct=updateLiveWebsiteProduct;
updateLiveWebsiteProduct=async function(button){
  if(liveStoreState?.source==='woocommerce-api'&&liveStoreState?.writable&&!writeAuthState.authenticated){waOpenModal();return;}
  return waBaseUpdateProduct(button);
};

const waBaseShow=show;
show=function(id){
  waBaseShow(id);
  if(id==='live-prices'){waEnsureUi();waRefresh().then(()=>{waRender();waApplyRowLocks();});}
};

const waCss=document.createElement('style');waCss.textContent=`
.wa-access-bar{display:flex;align-items:center;justify-content:space-between;gap:14px;margin:10px 0 12px;padding:13px 15px}
.wa-access-bar strong{display:block;font-size:14px;margin-top:2px}.wa-access-bar span{display:block;color:var(--muted);font-size:10px;margin-top:3px}.wa-good{color:var(--good)}
.wa-modal{position:fixed;inset:0;background:rgba(15,23,42,.48);display:none;align-items:center;justify-content:center;padding:18px;z-index:100}.wa-modal.open{display:flex}
.wa-modal-card{position:relative;width:min(430px,100%);background:#fff;border-radius:20px;padding:22px;box-shadow:0 24px 70px rgba(15,23,42,.28)}.wa-modal-card h3{font-size:23px;margin:5px 0 6px}.wa-modal-card p{color:var(--muted);font-size:12px;line-height:1.5;margin:0 0 14px}.wa-modal-card .field{margin:0 0 11px}.wa-modal-card .field span{display:block;font-size:10px;font-weight:900;color:#53606d;margin-bottom:5px}.wa-modal-card input{width:100%;height:50px;border:1px solid #cfd6dd;border-radius:12px;padding:0 12px;font-size:16px}.wa-close{position:absolute;right:12px;top:10px;width:36px;height:36px;border:0;border-radius:999px;background:#eef3f7;color:var(--navy);font-size:22px}.wa-error{min-height:18px;color:var(--bad);font-size:11px;font-weight:800;margin-bottom:6px}
@media(max-width:760px){.wa-access-bar{align-items:stretch;flex-direction:column}.wa-access-bar .btn{width:100%}}
`;document.head.appendChild(waCss);

waEnsureUi();
if(currentScreen==='live-prices')waRefresh();
