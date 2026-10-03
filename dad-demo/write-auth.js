const PREMIER_WRITE_AUTH_VERSION=4;
const writeAuthState={configured:true,authenticated:Boolean(window.PREMIER_SESSION_AUTHENTICATED),loading:false};

function waEnsureUi(){
  const host=document.getElementById('inventoryAccess');if(!host)return null;
  let bar=document.getElementById('waAccessBar');
  if(!bar){bar=document.createElement('div');bar.id='waAccessBar';bar.className='card wa-access-bar';host.appendChild(bar);}
  return bar;
}
async function waRefresh(){
  if(writeAuthState.loading)return writeAuthState;
  writeAuthState.loading=true;
  try{
    const response=await fetch('/api/auth',{cache:'no-store'}),result=await response.json();
    writeAuthState.configured=Boolean(result.configured);writeAuthState.authenticated=Boolean(result.authenticated);
    window.PREMIER_SESSION_AUTHENTICATED=writeAuthState.authenticated;
  }catch{writeAuthState.configured=false;writeAuthState.authenticated=false;}
  finally{writeAuthState.loading=false;waRender();if(currentScreen==='inventory-browser')renderInventoryBrowser();}
  return writeAuthState;
}
function waRender(){
  const bar=waEnsureUi();if(!bar)return;
  const connected=inventoryStoreState?.source==='woocommerce-api',writable=Boolean(inventoryStoreState?.writable);
  if(!connected){bar.innerHTML='<div><div class="eyebrow">Website editing</div><strong>WooCommerce connection required</strong><span>Inventory is read only until WooCommerce is connected.</span></div>';return;}
  if(!writable){bar.innerHTML='<div><div class="eyebrow">Safe testing mode</div><strong>✓ WooCommerce is read only</strong><span>You can test the full manifest workflow and save History. Nothing can be published or changed on the live website.</span></div>';return;}
  if(!writeAuthState.authenticated){
    bar.innerHTML='<div><div class="eyebrow">Website editing</div><strong>Session expired</strong><span>Sign in again before changing the website.</span></div><button class="btn primary compact" id="waSignInAgain">Sign In</button>';
    bar.querySelector('#waSignInAgain').onclick=()=>window.premierRequireLogin?.('Sign in again to edit the website.');return;
  }
  const shipmentNote=inventoryStoreState?.shipmentWritable?'':' Shipment publishing is locked on this deployment, so finishing a shipment will not change the website.';
  bar.innerHTML=`<div><div class="eyebrow">Website editing</div><strong class="wa-good">✓ Live WooCommerce editing enabled</strong><span>Update listing details, stock, prices, and photos here.${shipmentNote}</span></div><button class="btn secondary compact" id="waSignOut">Sign Out</button>`;
  bar.querySelector('#waSignOut').onclick=()=>window.premierLogout?.();
}

window.premierRuntime?.on('website:product-write:guard',()=>{
  if(inventoryStoreState?.source==='woocommerce-api'&&inventoryStoreState?.writable&&!writeAuthState.authenticated){window.premierRequireLogin?.('Sign in again to edit WooCommerce.');return false;}
  return true;
});
window.premierRuntime?.on('render:inventory-browser:after',waRender);
window.premierRuntime?.on('route:after',({to})=>{if(to==='inventory-browser')waRefresh();});
