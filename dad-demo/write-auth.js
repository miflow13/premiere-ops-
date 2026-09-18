const PREMIER_WRITE_AUTH_VERSION=3;
const writeAuthState={
  configured:true,
  authenticated:Boolean(window.PREMIER_SESSION_AUTHENTICATED),
  loading:false
};

function waEnsureUi(){
  const screen=document.getElementById('live-prices');
  if(!screen)return;
  let bar=document.getElementById('waAccessBar');
  if(!bar){
    bar=document.createElement('div');
    bar.id='waAccessBar';
    bar.className='card wa-access-bar';
    const toolbar=screen.querySelector('.lsp-toolbar');
    toolbar?.insertAdjacentElement('afterend',bar);
  }
}

async function waRefresh(){
  if(writeAuthState.loading)return writeAuthState;
  writeAuthState.loading=true;
  try{
    const response=await fetch('/api/auth',{cache:'no-store'});
    const result=await response.json();
    writeAuthState.configured=Boolean(result.configured);
    writeAuthState.authenticated=Boolean(result.authenticated);
    window.PREMIER_SESSION_AUTHENTICATED=writeAuthState.authenticated;
  }catch{
    writeAuthState.configured=false;
    writeAuthState.authenticated=false;
  }finally{
    writeAuthState.loading=false;
    waRender();
  }
  return writeAuthState;
}

function waRender(){
  waEnsureUi();
  const bar=document.getElementById('waAccessBar');
  if(!bar)return;

  const wooConnected=liveStoreState?.source==='woocommerce-api';
  const writesEnabled=Boolean(liveStoreState?.writable);

  if(!wooConnected){
    bar.innerHTML='<div><div class="eyebrow">Website editing</div><strong>WooCommerce connection required</strong><span>Connect WooCommerce before making live website changes.</span></div>';
    return;
  }

  if(!writesEnabled){
    bar.innerHTML='<div><div class="eyebrow">Website editing</div><strong>Live editing is locked by the server</strong><span>Set WC_WRITE_ENABLED=true in Vercel when you are ready for real WooCommerce changes.</span></div>';
    return;
  }

  if(!writeAuthState.authenticated){
    bar.innerHTML='<div><div class="eyebrow">Website editing</div><strong>Session expired</strong><span>Sign in again before changing the website.</span></div><button class="btn primary compact" id="waSignInAgain">Sign In</button>';
    bar.querySelector('#waSignInAgain').onclick=()=>window.premierRequireLogin?.('Sign in again to edit the website.');
    return;
  }

  bar.innerHTML='<div><div class="eyebrow">Website editing</div><strong class="wa-good">✓ Live WooCommerce editing enabled</strong><span>Your signed-in Premier session can update prices and inventory.</span></div><button class="btn secondary compact" id="waSignOut">Sign Out</button>';
  bar.querySelector('#waSignOut').onclick=()=>window.premierLogout?.();
}

function waApplyRowLocks(){
  if(liveStoreState?.source!=='woocommerce-api')return;
  const unlocked=Boolean(
    liveStoreState?.writable &&
    writeAuthState.authenticated
  );

  const bulk=document.getElementById('lpeFillDescriptions');
  if(bulk)bulk.disabled=!unlocked;
  const cleanTitles=document.getElementById('lpeCleanTitles');
  if(cleanTitles)cleanTitles.disabled=!unlocked;

  document.querySelectorAll('#livePriceList .lsp-row').forEach(row=>{
    row.querySelectorAll('input:not([type="file"]),textarea').forEach(input=>{
      input.readOnly=!unlocked;
      input.title=unlocked
        ?''
        :liveStoreState?.writable
          ?'Sign in again to edit'
          :'Live website editing is disabled';
    });
    row.querySelectorAll('input[type="file"]').forEach(input=>{input.disabled=!unlocked;});

    const button=row.querySelector('.lsp-update');
    if(button){
      button.disabled=!unlocked;
      button.textContent=unlocked
        ?'Update Website'
        :liveStoreState?.writable
          ?'Sign In to Edit'
          :'Editing Disabled';
    }
    row.querySelectorAll('.lpe-save,.lpe-autofill-description,.lpe-remove-image,.lpe-main-photo').forEach(button=>{button.disabled=!unlocked;});
    row.querySelectorAll('.lpe-upload-photo').forEach(label=>label.classList.toggle('disabled',!unlocked));
  });
}

const waBaseRenderRows=renderLiveStoreRows;
renderLiveStoreRows=function(){
  waBaseRenderRows();
  waEnsureUi();
  waRender();
  waApplyRowLocks();
};

const waBaseUpdateProduct=updateLiveWebsiteProduct;
updateLiveWebsiteProduct=async function(button){
  if(
    liveStoreState?.source==='woocommerce-api' &&
    liveStoreState?.writable &&
    !writeAuthState.authenticated
  ){
    window.premierRequireLogin?.('Sign in again to edit WooCommerce.');
    return;
  }
  return waBaseUpdateProduct(button);
};

const waBaseShow=show;
show=function(id){
  waBaseShow(id);
  if(id==='live-prices'){
    waEnsureUi();
    waRefresh().then(()=>{
      waRender();
      waApplyRowLocks();
    });
  }
};

const waCss=document.createElement('style');
waCss.textContent=`
.wa-access-bar{display:flex;align-items:center;justify-content:space-between;gap:14px;margin:10px 0 12px;padding:13px 15px}
.wa-access-bar strong{display:block;font-size:14px;margin-top:2px}
.wa-access-bar span{display:block;color:var(--muted);font-size:10px;margin-top:3px}
.wa-good{color:var(--good)}
@media(max-width:760px){
  .wa-access-bar{align-items:stretch;flex-direction:column}
  .wa-access-bar .btn{width:100%}
}
`;
document.head.appendChild(waCss);

waEnsureUi();
if(currentScreen==='live-prices')waRefresh();
