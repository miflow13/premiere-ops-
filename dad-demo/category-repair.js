const PREMIER_CATEGORY_REPAIR_VERSION=1;
const PREMIER_CATEGORY_REPAIR_KEY='premier-new-appliances-category-repair-v1';

async function premierRepairUploadedCategories(){
  if(!window.PREMIER_SESSION_AUTHENTICATED)return null;
  try{
    if(localStorage.getItem(PREMIER_CATEGORY_REPAIR_KEY)==='done')return null;
  }catch{}

  try{
    const response=await fetch('/api/woo',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action:'repair_categories'})
    });
    let result={};
    try{result=await response.json();}catch{}
    if(!response.ok||result.error)throw new Error(result.error||`Category repair failed (${response.status})`);
    if(Array.isArray(result.errors)&&result.errors.length){
      console.warn('Premier category repair completed with item errors',result.errors);
      return result;
    }

    try{localStorage.setItem(PREMIER_CATEGORY_REPAIR_KEY,'done');}catch{}
    if(Number(result.moved||0)>0){
      if(typeof toast==='function')toast(`Moved ${result.moved} Premier listing${Number(result.moved)===1?'':'s'} to New Appliances`);
      try{await window.loadInventoryProducts?.({status:'publish',force:true});}catch{}
    }
    return result;
  }catch(error){
    console.warn('Premier New Appliances category repair will retry next startup',error);
    return null;
  }
}
window.premierRepairUploadedCategories=premierRepairUploadedCategories;
window.premierRuntime?.on('app:ready',()=>setTimeout(()=>premierRepairUploadedCategories(),0));
