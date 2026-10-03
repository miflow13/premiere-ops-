const PUBLIC_SITE_CACHE_MS=5*60*1000;
let publicSiteCache={loadedAt:0,data:null};

async function fetchPublicSiteInventory(force=false){
  if(!force&&publicSiteCache.data&&Date.now()-publicSiteCache.loadedAt<PUBLIC_SITE_CACHE_MS)return publicSiteCache.data;
  const response=await fetch('/api/public_inventory');
  const result=await response.json();
  if(!response.ok||result.error)throw new Error(result.error||`Public website request failed (${response.status})`);
  publicSiteCache={loadedAt:Date.now(),data:result};
  return result;
}

window.premierRuntime?.on('inventory:fallback:load',async context=>{
  context.handled=true;
  inventoryStoreState.configured=true;
  inventoryStoreState.writable=false;
  inventoryStoreState.shipmentWritable=false;
  inventoryStoreState.source='public-site';
  inventoryStoreState.supportsStatuses=false;
  if(context.status!=='publish'){
    context.value=inventoryIndexProducts(context.status,[],{replace:true,total:0});
    return;
  }
  try{
    const result=await fetchPublicSiteInventory(Boolean(context.force));
    context.value=inventoryIndexProducts('publish',result.products||[],{replace:true,total:result.total});
  }catch(error){
    inventoryStoreState.error=error.message||'Could not read Premier website';
    context.value=inventoryIndexProducts('publish',[],{replace:true,total:0});
  }
});

if(currentScreen==='dashboard'||currentScreen==='inventory-browser'){
  setTimeout(()=>loadInventoryProducts({status:'publish',force:true}).catch(()=>{}),0);
}
