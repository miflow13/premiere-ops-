const PREMIER_INVENTORY_STORE_VERSION=1;
const INVENTORY_STORE_MAX_PAGES=10;
const INVENTORY_STORE_STATUSES=new Set(['publish','draft','pending','private','any']);

const inventoryStoreState={
  records:new Map(),
  idsByStatus:new Map(),
  configured:null,
  writable:false,
  shipmentWritable:false,
  source:'',
  loading:false,
  loadingStatus:'',
  loadedAt:new Map(),
  totalByStatus:new Map(),
  error:'',
  supportsStatuses:true,
  pending:null
};

function inventoryStatus(value='publish'){
  const status=String(value||'publish').toLowerCase();
  return INVENTORY_STORE_STATUSES.has(status)?status:'publish';
}

function inventoryProducts({status='publish'}={}){
  status=inventoryStatus(status);
  const ids=inventoryStoreState.idsByStatus.get(status)||[];
  return ids.map(id=>inventoryStoreState.records.get(id)).filter(Boolean);
}

function inventoryProductById(id){
  return inventoryStoreState.records.get(Number(id))||null;
}

function inventoryIndexProducts(status,products,{replace=true,total=null}={}){
  status=inventoryStatus(status);
  const ids=replace?[]:[...(inventoryStoreState.idsByStatus.get(status)||[])];
  const seen=new Set(ids);
  for(const product of products||[]){
    const id=Number(product?.id)||0;
    if(!id)continue;
    const current=inventoryStoreState.records.get(id)||{};
    inventoryStoreState.records.set(id,{...current,...product});
    if(!seen.has(id)){ids.push(id);seen.add(id);}
  }
  inventoryStoreState.idsByStatus.set(status,ids);
  inventoryStoreState.totalByStatus.set(status,total===null?ids.length:Number(total)||0);
  inventoryStoreState.loadedAt.set(status,Date.now());
  return inventoryProducts({status});
}

function inventoryApplyServerProduct(product){
  const id=Number(product?.id)||0;
  if(!id)return null;
  const previous=inventoryStoreState.records.get(id)||{};
  const next={...previous,...product};
  inventoryStoreState.records.set(id,next);
  for(const [status,ids] of inventoryStoreState.idsByStatus){
    const shouldInclude=status==='any'||next.status===status;
    const has=ids.includes(id);
    if(shouldInclude&&!has)ids.unshift(id);
    if(!shouldInclude&&has)inventoryStoreState.idsByStatus.set(status,ids.filter(value=>value!==id));
  }
  window.premierRuntime?.emit('inventory:product:updated',{product:next,previous});
  return next;
}

function inventoryRemoveProduct(id){
  id=Number(id)||0;
  if(!id)return null;
  const previous=inventoryStoreState.records.get(id)||null;
  inventoryStoreState.records.delete(id);
  for(const [status,ids] of inventoryStoreState.idsByStatus){
    if(!ids.includes(id))continue;
    inventoryStoreState.idsByStatus.set(status,ids.filter(value=>value!==id));
    const total=inventoryStoreState.totalByStatus.get(status);
    if(Number.isFinite(total))inventoryStoreState.totalByStatus.set(status,Math.max(0,total-1));
  }
  window.premierRuntime?.emit('inventory:product:removed',{product:previous,id});
  return previous;
}

async function loadInventoryProducts({status='publish',force=false}={}){
  status=inventoryStatus(status);
  const loadedAt=inventoryStoreState.loadedAt.get(status)||0;
  if(!force&&loadedAt&&Date.now()-loadedAt<60000)return inventoryProducts({status});
  if(inventoryStoreState.pending){
    await inventoryStoreState.pending;
    return loadInventoryProducts({status,force});
  }

  inventoryStoreState.pending=(async()=>{
    inventoryStoreState.loading=true;
    inventoryStoreState.loadingStatus=status;
    inventoryStoreState.error='';
    window.premierRuntime?.emit('inventory:load:before',{status,force});
    try{
      let page=1,total=0,totalPages=1,configured=true,writable=false,shipmentWritable=false,rows=[];
      do{
        const response=await fetch(`/api/products?page=${page}&per_page=100&status=${encodeURIComponent(status)}`);
        const result=await response.json();
        if(!response.ok||result.error)throw new Error(result.error||`Website inventory request failed (${response.status})`);
        configured=Boolean(result.configured);
        writable=Boolean(result.writable);
        shipmentWritable=Boolean(result.shipment_writable);
        if(!configured){rows=[];total=0;totalPages=0;break;}
        rows.push(...(result.products||[]));
        total=Number(result.total)||rows.length;
        totalPages=Number(result.total_pages)||1;
        page+=1;
      }while(page<=totalPages&&page<=INVENTORY_STORE_MAX_PAGES);

      inventoryStoreState.configured=configured;
      inventoryStoreState.writable=writable;
      inventoryStoreState.shipmentWritable=shipmentWritable;
      inventoryStoreState.source=configured?'woocommerce-api':'';
      inventoryStoreState.supportsStatuses=configured;
      if(configured){
        inventoryIndexProducts(status,rows,{replace:true,total});
      }else{
        const fallback={status,force,handled:false,value:undefined};
        await window.premierRuntime?.emitAsync('inventory:fallback:load',fallback);
        if(!fallback.handled)inventoryIndexProducts(status,[],{replace:true,total:0});
        return fallback.value||inventoryProducts({status});
      }
      return inventoryProducts({status});
    }catch(error){
      inventoryStoreState.error=error.message||'Could not load inventory';
      throw error;
    }finally{
      inventoryStoreState.loading=false;
      inventoryStoreState.loadingStatus='';
      inventoryStoreState.pending=null;
      window.premierRuntime?.emit('inventory:load:after',{status,products:inventoryProducts({status}),error:inventoryStoreState.error});
    }
  })();
  return inventoryStoreState.pending;
}

let inventoryCategoryRepairStarted=false;
let inventoryCategoryRepairComplete=false;

async function repairPremierManagedCategories(){
  if(inventoryCategoryRepairComplete||inventoryCategoryRepairStarted)return null;
  if(inventoryStoreState.source!=='woocommerce-api'||!inventoryStoreState.writable)return null;
  if(!window.PREMIER_SESSION_AUTHENTICATED)return null;
  inventoryCategoryRepairStarted=true;
  try{
    const response=await fetch('/api/woo',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action:'repair_categories'})
    });
    let result={};
    try{result=await response.json();}catch{}
    if(!response.ok||result.error)throw new Error(result.error||('Category repair failed ('+response.status+')'));
    inventoryCategoryRepairComplete=true;
    const repaired=Number(result.repaired??result.moved)||0;
    if(repaired>0){
      inventoryStoreState.loadedAt.clear();
      await loadInventoryProducts({status:'publish',force:true});
      window.premierRuntime?.emit('inventory:categories:repaired',{repaired,checked:Number(result.checked)||0});
    }
    return result;
  }catch(error){
    inventoryCategoryRepairStarted=false;
    console.warn('Premier category repair could not complete',error);
    return null;
  }
}

window.premierRuntime?.on('inventory:load:after',({status,error})=>{
  if(error||status!=='publish')return;
  setTimeout(()=>repairPremierManagedCategories(),0);
});

window.premierRuntime?.on('app:ready',()=>{
  if(!window.PREMIER_SESSION_AUTHENTICATED)return;
  setTimeout(async()=>{
    try{
      await loadInventoryProducts({status:'publish',force:true});
      await repairPremierManagedCategories();
    }catch(error){
      console.warn('Premier startup category repair deferred',error);
    }
  },0);
});

window.inventoryStoreState=inventoryStoreState;
window.inventoryIndexProducts=inventoryIndexProducts;
window.inventoryProducts=inventoryProducts;
window.inventoryProductById=inventoryProductById;
window.inventoryApplyServerProduct=inventoryApplyServerProduct;
window.inventoryRemoveProduct=inventoryRemoveProduct;
window.loadInventoryProducts=loadInventoryProducts;
