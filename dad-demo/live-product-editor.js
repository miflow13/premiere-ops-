const LIVE_PRODUCT_EDITOR_VERSION=2;
const lpeDrafts=new Map();
const lpeOpenEditors=new Set();
const lpePhotoSearches=new Map();
let lpeBulkRunning=false;

function lpeWriteReady(){
  return liveStoreState?.source==='woocommerce-api' &&
    Boolean(liveStoreState?.writable) &&
    Boolean(window.PREMIER_SESSION_AUTHENTICATED);
}
function lpeImages(product){
  const rows=Array.isArray(product?.images)?product.images.filter(x=>x?.src):[];
  if(rows.length)return rows.map(x=>({...x}));
  return product?.image?[{id:null,src:product.image,name:'',alt:''}]:[];
}
function lpeDraft(product){
  const id=Number(product.id)||0;
  if(!lpeDrafts.has(id)){
    lpeDrafts.set(id,{
      name:String(product.name||''),
      description:String(product.overview||''),
      images:lpeImages(product),
      dirty:false
    });
  }
  return lpeDrafts.get(id);
}
function lpeMarkDirty(productId){
  const draft=lpeDrafts.get(Number(productId));
  if(draft)draft.dirty=true;
}
function lpeImageKey(image){
  if(!image)return '';
  if(image.id)return `id:${image.id}`;
  return `src:${String(image.src||'').trim()}`;
}
function lpeHasUnsavedPhotoChanges(product,draft){
  const live=lpeImages(product).map(lpeImageKey),pending=(draft?.images||[]).map(lpeImageKey);
  return live.length!==pending.length||live.some((value,index)=>value!==pending[index]);
}
function lpePhotoSearchState(product){
  return lpePhotoSearches.get(Number(product?.id)||0)||null;
}
function lpePhotoSearchMarkup(product,canWrite){
  const found=lpePhotoSearchState(product);
  if(!found)return '';
  if(found.searching)return '<div class="lpe-photo-search-note">Searching verified exact-model sources…</div>';
  if(found.error)return `<div class="lpe-photo-search-note bad-note">${escapeHtml(found.error)}</div>`;
  const candidates=Array.isArray(found.candidates)?found.candidates:[];
  if(!candidates.length)return '<div class="lpe-photo-search-note">No verified exact-model photo candidates were found.</div>';
  return `<div class="lpe-photo-search-results">
    <div class="lpe-photo-search-copy"><strong>Verified photo options</strong><span>Choose a photo to make it the website's main image. Existing gallery photos stay behind it.</span></div>
    <div class="lpe-photo-search-grid">${candidates.slice(0,8).map((candidate,index)=>{
      const label=candidate.auto_select===true?'Recommended':'Use This Photo';
      const source=candidate.source_kind==='manufacturer'?'Manufacturer':candidate.source_host||candidate.reason||'Exact-model source';
      return `<button type="button" class="lpe-photo-candidate" data-url="${escAttr(candidate.url)}" ${canWrite?'':'disabled'}><img src="${escAttr(candidate.url)}" alt="Photo option ${index+1}" onerror="this.closest('button').style.display='none'"><span>${escapeHtml(label)}</span><small>${escapeHtml(source)}</small></button>`;
    }).join('')}</div>
  </div>`;
}
async function lpeSearchWebsitePhotos(product,button=null,status=null){
  const productId=Number(product?.id)||0;
  if(!String(product?.sku||'').trim()){
    const message='This website item needs a model / SKU before photo search.';
    if(status)status.textContent=message;
    toast(message);
    return;
  }
  if(typeof premierResearchExactModelImages!=='function'){
    const message='Photo research is unavailable. Refresh and try again.';
    if(status)status.textContent=message;
    toast(message);
    return;
  }
  lpePhotoSearches.set(productId,{searching:true,candidates:[],error:''});
  lpeOpenEditors.add(productId);
  if(button){button.disabled=true;button.textContent='Searching…';}
  if(status)status.textContent='Searching verified exact-model sources…';
  try{
    const item=(product.categories||[]).map(category=>category.name).filter(Boolean).join(' ');
    const found=await premierResearchExactModelImages({
      model:product.sku,
      item,
      description:product.overview||product.short_description||product.name||'',
      hint:[product.name,item,product.overview].filter(Boolean).join(' ')
    });
    lpePhotoSearches.set(productId,{searching:false,candidates:found.candidates||[],providers:found.providers||null,error:''});
    const count=(found.candidates||[]).length;
    if(status)status.textContent=count?`Found ${count} verified photo option${count===1?'':'s'}.`:'No verified exact-model photo was found.';
    renderLiveStoreRows();
    toast(count?`Found ${count} photo option${count===1?'':'s'}`:'No verified photo found');
  }catch(error){
    const message=error.message||'Could not search for a photo';
    lpePhotoSearches.set(productId,{searching:false,candidates:[],error:message});
    if(status)status.textContent=message;
    renderLiveStoreRows();
    toast(message);
  }
}
async function lpeUseWebsitePhoto(product,url,status=null,button=null){
  if(!lpeWriteReady()){toast('WooCommerce live editing must be enabled first');return;}
  const draft=lpeDraft(product),productId=Number(product.id)||0;
  if(lpeHasUnsavedPhotoChanges(product,draft)){
    const message='You have unsaved photo edits. Click Update Listing before choosing a searched photo.';
    if(status)status.textContent=message;
    toast(message);
    return;
  }
  const src=String(url||'').trim();
  if(!/^https?:\/\//i.test(src)){toast('That photo URL is not valid.');return;}
  if(button){button.disabled=true;button.querySelector('span')&&(button.querySelector('span').textContent='Saving…');}
  let cached=null;
  try{
    if(status)status.textContent='Preparing searched photo for the website…';
    const cacheResponse=await fetch('/api/images',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
        source_url:src,
        filename:`${product.sku||product.id||'product'}-searched-photo`
      })
    });
    cached=await cacheResponse.json();
    if(!cacheResponse.ok||cached.error)throw new Error(cached.error||`Could not prepare photo (${cacheResponse.status})`);
    const stableSrc=String(cached.url||'').trim();
    if(!/^https?:\/\//i.test(stableSrc))throw new Error('Prepared photo URL is invalid.');

    if(status)status.textContent='Updating website photo only…';
    const existing=lpeImages(product).filter(image=>{
      const current=String(image.src||'').trim();
      return current&&current!==src&&current!==stableSrc;
    });
    const images=[{src:stableSrc},...existing.map(image=>image.id?{id:image.id}:{src:image.src})].slice(0,12);
    const response=await fetch('/api/product',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({product_id:product.id,model:product.sku||'',images})
    });
    const result=await response.json();
    if(!response.ok||result.error)throw new Error(result.error||`Photo update failed (${response.status})`);
    const updated=result.product;
    const index=liveStoreState.products.findIndex(item=>Number(item.id)===productId);
    if(index>=0)liveStoreState.products[index]={...liveStoreState.products[index],...updated};
    draft.images=lpeImages(updated);
    lpePhotoSearches.delete(productId);
    lpeOpenEditors.add(productId);
    renderLiveStoreRows();
    toast('Website photo updated ✓');
  }catch(error){
    if(cached?.id){
      fetch('/api/images?id='+encodeURIComponent(cached.id),{method:'DELETE'}).catch(()=>{});
    }
    const message=error.message||'Could not update website photo';
    if(status)status.textContent=message;
    if(button){button.disabled=false;button.querySelector('span')&&(button.querySelector('span').textContent='Use This Photo');}
    toast(message);
  }
}

function lpeMeaningfulDescription(result){
  const text=String(result?.about_product||result?.description||'').replace(/\s+/g,' ').trim();
  if(!['found','review'].includes(result?.status)||text.length<40)return '';
  return text;
}
async function lpeResearchDescription(product){
  if(!product?.sku)throw new Error('This website item needs a model / SKU before description lookup.');
  const response=await fetch('/api/enrich5',{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({
      model:product.sku,
      item:(product.categories||[]).map(x=>x.name).join(' '),
      description:product.name||'',
      hint:[product.name,(product.categories||[]).map(x=>x.name).join(' ')].filter(Boolean).join(' ')
    })
  });
  const result=await response.json();
  if(!response.ok||result.error)throw new Error(result.error||`Description lookup failed (${response.status})`);
  const description=lpeMeaningfulDescription(result);
  if(!description)throw new Error('No verified exact-model description was found.');
  return description;
}
function lpeDataUrl(blob){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result||''));
    reader.onerror=()=>reject(reader.error||new Error('Could not read image'));
    reader.readAsDataURL(blob);
  });
}
async function lpeDrawable(blob){
  if('createImageBitmap'in window)return await createImageBitmap(blob);
  const url=URL.createObjectURL(blob);
  try{
    return await new Promise((resolve,reject)=>{
      const img=new Image();
      img.onload=()=>resolve(img);
      img.onerror=reject;
      img.src=url;
    });
  }finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
}
async function lpePrepareImage(blob){
  if(!blob||!String(blob.type||'').startsWith('image/'))throw new Error('Choose an image file.');
  const drawable=await lpeDrawable(blob);
  const width=drawable.width||drawable.naturalWidth||1,height=drawable.height||drawable.naturalHeight||1;
  const max=1600,scale=Math.min(1,max/Math.max(width,height));
  const canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(drawable,0,0,canvas.width,canvas.height);
  if(drawable.close)drawable.close();
  return await new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error('Could not prepare image')),'image/jpeg',.86));
}
async function premierUploadImageBlob(blob,filename='product-photo.jpg'){
  const prepared=await lpePrepareImage(blob);
  const data_url=await lpeDataUrl(prepared);
  const response=await fetch('/api/images',{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({filename,data_url})
  });
  const result=await response.json();
  if(!response.ok||result.error)throw new Error(result.error||`Image upload failed (${response.status})`);
  if(!result.url)throw new Error('Image upload did not return a public URL.');
  return result;
}
window.premierUploadImageBlob=premierUploadImageBlob;

async function lpeProcessPhotoForUpload(file,mode='original'){
  if(mode!=='cutout')return {blob:file,filename:file.name||'product-photo.jpg',processed:false};
  if(typeof loadBackgroundRemoval!=='function'||typeof blueCompositeBlob!=='function'){
    throw new Error('Background removal is still loading. Refresh and try again.');
  }
  const mod=await loadBackgroundRemoval();
  const removeBackground=mod?.default||mod?.removeBackground;
  if(typeof removeBackground!=='function')throw new Error('Background remover could not load.');
  const transparent=await removeBackground(file);
  const showroom=await blueCompositeBlob(transparent);
  const base=String(file.name||'product-photo').replace(/\.[^.]+$/,'').replace(/[^a-z0-9_-]+/gi,'-');
  return {blob:showroom,filename:`${base||'product-photo'}-showroom.jpg`,processed:true};
}

async function premierCollectShipmentImages(g,data,first){
  const urls=[];
  state.wooUploadedImages=state.wooUploadedImages||{};
  const cache=state.wooUploadedImages[g.model]||{};
  const main=typeof getPhoto==='function'?getPhoto(first.unitId,'front'):null;
  const gallery=typeof asRecords==='function'?asRecords(first.unitId,'gallery'):[];
  if(main?.processedUrl){
    if(cache.main)urls.push(cache.main);
    else{
      const blob=await fetch(main.processedUrl).then(r=>r.blob());
      const uploaded=await premierUploadImageBlob(blob,`${g.model}-main.jpg`);
      cache.main=uploaded.url;urls.push(uploaded.url);
    }
  }else if(data.image_url)urls.push(data.image_url);

  cache.gallery=Array.isArray(cache.gallery)?cache.gallery:[];
  for(let i=0;i<Math.min(gallery.length,6);i++){
    if(cache.gallery[i]){urls.push(cache.gallery[i]);continue;}
    const record=gallery[i],src=record?.originalUrl;
    if(!src)continue;
    const blob=await fetch(src).then(r=>r.blob());
    const uploaded=await premierUploadImageBlob(blob,`${g.model}-gallery-${i+1}.jpg`);
    cache.gallery[i]=uploaded.url;urls.push(uploaded.url);
  }
  if(!main){
    for(const src of (data.images||[])){
      if(src&&!urls.includes(src))urls.push(src);
      if(urls.length>=8)break;
    }
  }
  state.wooUploadedImages[g.model]=cache;
  save();
  return urls.slice(0,8);
}
window.premierCollectShipmentImages=premierCollectShipmentImages;

function lpeImageMarkup(image,index){
  return `<div class="lpe-photo" data-index="${index}">
    <img src="${escAttr(image.src)}" alt="">
    <div class="lpe-photo-actions">
      ${index?'<button type="button" class="btn secondary compact lpe-main-photo">Make Main</button>':'<span class="lpe-main-badge">Main</span>'}
      <button type="button" class="btn danger compact lpe-remove-image">Remove</button>
    </div>
  </div>`;
}
function lpeEditorMarkup(product){
  const draft=lpeDraft(product),canWrite=lpeWriteReady();
  return `<details class="lpe-editor">
    <summary><span>Edit listing</span><small>Title · description · photos</small><b>＋</b></summary>
    <div class="lpe-body">
      <div class="lpe-fields">
        <label><span>Website title</span><input class="lpe-title" value="${escAttr(draft.name)}" ${canWrite?'':'readonly'}></label>
        <label><span>Description</span><textarea class="lpe-description" rows="5" ${canWrite?'':'readonly'} placeholder="Add a customer-facing product description">${escapeHtml(draft.description)}</textarea></label>
        <div class="lpe-description-actions">
          <button type="button" class="btn secondary lpe-autofill-description" ${canWrite?'':'disabled'}>✨ Find Description</button>
          <span>Uses the exact model-number research tool. Nothing is saved until Update Listing.</span>
        </div>
      </div>
      <section class="lpe-photos">
        <div class="lpe-section-head">
          <div><strong>Website photos</strong><small>Add, remove, reorder, or turn a real appliance photo into the same Premier showroom image used during intake.</small></div>
          <div class="lpe-photo-buttons">
            <button type="button" class="btn secondary compact lpe-search-photo">${draft.images.length?'🔄 Find Replacement':'🔎 Search Photo'}</button>
            <label class="btn secondary compact lpe-upload-photo ${canWrite?'':'disabled'}">＋ Add Photo<input type="file" class="lpe-photo-input" data-mode="original" accept="image/jpeg,image/png,image/webp" hidden ${canWrite?'':'disabled'}></label>
            <label class="btn secondary compact lpe-upload-photo lpe-cutout ${canWrite?'':'disabled'}">✂ Remove Background<input type="file" class="lpe-photo-input" data-mode="cutout" accept="image/jpeg,image/png,image/webp" hidden ${canWrite?'':'disabled'}></label>
          </div>
        </div>
        <div class="lpe-photo-help">Search Photo uses the exact model / SKU and only updates the image you choose. Remove Background uses a photo you upload and builds Premier's showroom image.</div>
        <div class="lpe-photo-grid">${draft.images.length?draft.images.map(lpeImageMarkup).join(''):'<div class="lpe-no-photos">No website photos yet.</div>'}</div>
        ${lpePhotoSearchMarkup(product,canWrite)}
      </section>
      <div class="lpe-save-row">
        <span class="lpe-save-status">${canWrite?'Changes stay here until you update the website.':'Live editing is unavailable.'}</span>
        <button type="button" class="btn primary lpe-save" ${canWrite?'':'disabled'}>Update Listing</button>
      </div>
    </div>
  </details>`;
}
function lpeWireEditor(row,product){
  const editor=row.querySelector('.lpe-editor');if(!editor)return;
  const draft=lpeDraft(product);
  const title=editor.querySelector('.lpe-title'),description=editor.querySelector('.lpe-description'),status=editor.querySelector('.lpe-save-status');
  const productId=Number(product.id);
  editor.open=lpeOpenEditors.has(productId);
  editor.addEventListener('toggle',()=>{if(editor.open)lpeOpenEditors.add(productId);else lpeOpenEditors.delete(productId);});
  title?.addEventListener('input',()=>{draft.name=title.value;lpeMarkDirty(product.id);});
  description?.addEventListener('input',()=>{draft.description=description.value;lpeMarkDirty(product.id);});

  editor.querySelector('.lpe-autofill-description')?.addEventListener('click',async event=>{
    const button=event.currentTarget;button.disabled=true;button.textContent='Searching…';status.textContent='Searching exact-model sources…';
    try{
      draft.description=await lpeResearchDescription(product);
      description.value=draft.description;draft.dirty=true;
      status.textContent='Description found. Review it, then click Update Listing.';
      toast('Verified description added');
    }catch(error){status.textContent=error.message;toast(error.message);}
    finally{button.disabled=!lpeWriteReady();button.textContent='✨ Find Description';}
  });

  editor.querySelector('.lpe-search-photo')?.addEventListener('click',event=>lpeSearchWebsitePhotos(product,event.currentTarget,status));
  editor.querySelectorAll('.lpe-photo-candidate').forEach(button=>button.onclick=()=>lpeUseWebsitePhoto(product,button.dataset.url,status,button));

  editor.querySelectorAll('.lpe-remove-image').forEach(button=>button.onclick=()=>{
    const index=Number(button.closest('.lpe-photo').dataset.index);
    draft.images.splice(index,1);draft.dirty=true;lpeOpenEditors.add(productId);renderLiveStoreRows();
  });
  editor.querySelectorAll('.lpe-main-photo').forEach(button=>button.onclick=()=>{
    const index=Number(button.closest('.lpe-photo').dataset.index),[image]=draft.images.splice(index,1);
    if(image)draft.images.unshift(image);draft.dirty=true;lpeOpenEditors.add(productId);renderLiveStoreRows();
  });
  editor.querySelectorAll('.lpe-photo-input').forEach(input=>input.addEventListener('change',async event=>{
    const file=event.target.files?.[0];if(!file)return;
    const mode=event.target.dataset.mode||'original',label=event.target.closest('label');
    label.classList.add('disabled');
    status.textContent=mode==='cutout'?'Removing background and building showroom image…':'Preparing and uploading photo…';
    try{
      const prepared=await lpeProcessPhotoForUpload(file,mode);
      status.textContent=prepared.processed?'Uploading showroom image…':'Uploading photo…';
      const uploaded=await premierUploadImageBlob(prepared.blob,prepared.filename||`${product.sku||product.id}-photo.jpg`);
      draft.images.push({id:null,src:uploaded.url,name:prepared.filename||file.name||'',alt:''});draft.dirty=true;
      status.textContent=prepared.processed?'Showroom photo ready. Click Update Listing to publish it.':'Photo added. Click Update Listing to publish it.';
      lpeOpenEditors.add(productId);
      renderLiveStoreRows();
    }catch(error){status.textContent=error.message;toast(error.message);}
    finally{event.target.value='';label.classList.remove('disabled');}
  }));
  editor.querySelector('.lpe-save')?.addEventListener('click',async event=>{
    const button=event.currentTarget;
    if(!lpeWriteReady()){toast('Sign in with live editing enabled first');return;}
    button.disabled=true;button.textContent='Updating…';status.textContent='Updating WooCommerce…';
    try{
      const response=await fetch('/api/product',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({
          product_id:product.id,model:product.sku||'',
          name:draft.name.trim(),description:draft.description.trim(),
          images:draft.images.map(image=>image.id?{id:image.id}:{src:image.src})
        })
      });
      const result=await response.json();
      if(!response.ok||result.error)throw new Error(result.error||`Update failed (${response.status})`);
      const updated=result.product;
      const index=liveStoreState.products.findIndex(x=>Number(x.id)===Number(product.id));
      if(index>=0)liveStoreState.products[index]={...liveStoreState.products[index],...updated};
      lpeDrafts.delete(Number(product.id));
      lpeOpenEditors.add(Number(product.id));
      renderLiveStoreRows();toast('Website listing updated ✓');
    }catch(error){
      status.textContent=error.message;toast(error.message);button.disabled=false;button.textContent='Update Listing';
    }
  });
}
function lpeEnhanceRows(){
  if(liveStoreState?.source!=='woocommerce-api')return;
  document.querySelectorAll('#livePriceList .lsp-row').forEach(row=>{
    const id=Number(row.dataset.productId),product=liveStoreState.products.find(x=>Number(x.id)===id);
    if(!product||row.querySelector('.lpe-editor'))return;
    row.insertAdjacentHTML('beforeend',lpeEditorMarkup(product));
    lpeWireEditor(row,product);
  });
}
function lpeEnsureToolbar(){
  const screen=document.getElementById('live-prices');if(!screen)return;
  const h2=screen.querySelector('.head h2'),p=screen.querySelector('.head p');
  if(h2)h2.textContent='Website Inventory';
  if(p)p.textContent='Find an appliance, make the change, then update the website. Prices, titles, descriptions, and photos are all in one place.';
  const toolbar=screen.querySelector('.lsp-toolbar');
  if(toolbar&&!document.getElementById('lpeFillDescriptions')){
    const descriptionButton=document.createElement('button');descriptionButton.id='lpeFillDescriptions';descriptionButton.className='btn secondary';descriptionButton.textContent='✨ Fill Missing Descriptions';
    descriptionButton.onclick=lpeFillMissingDescriptions;
    toolbar.appendChild(descriptionButton);
    const titleButton=document.createElement('button');titleButton.id='lpeCleanTitles';titleButton.className='btn secondary';titleButton.textContent='🧹 Clean Retailer Names';
    titleButton.onclick=lpeCleanRetailerTitles;
    toolbar.appendChild(titleButton);
  }
  const task=document.getElementById('liveStorePricesTask');
  if(task){
    const strong=task.querySelector('strong'),span=task.querySelector('span');
    if(strong)strong.textContent='Website Inventory';
    if(span)span.textContent='Edit live prices, titles, descriptions, and photos.';
  }
  const top=document.getElementById('liveStorePricesButton');if(top)top.textContent='Website Inventory';
}
function lpeCleanTitle(value){
  return typeof cleanRetailTitleText==='function'
    ?cleanRetailTitleText(value)
    :String(value||'').replace(/\s+/g,' ').trim();
}
async function lpeUpdateProductName(product,name){
  const response=await fetch('/api/product',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({product_id:product.id,model:product.sku||'',name})
  });
  const result=await response.json();
  if(!response.ok||result.error)throw new Error(result.error||`Update failed (${response.status})`);
  return result.product;
}
async function lpeCleanRetailerTitles(){
  if(lpeBulkRunning)return;
  if(!lpeWriteReady()){toast('WooCommerce live editing must be enabled first');return;}
  const candidates=(liveStoreState.products||[]).map(product=>({
    product,
    clean:lpeCleanTitle(product.name)
  })).filter(item=>item.clean&&item.clean!==String(item.product.name||'').trim());
  if(!candidates.length){toast('No retailer names found in the loaded website titles');return;}
  if(!confirm(`Clean retailer/store names from ${candidates.length} website title${candidates.length===1?'':'s'}? Product model and descriptive text will be kept.`))return;
  lpeBulkRunning=true;
  const button=document.getElementById('lpeCleanTitles');
  if(button){button.disabled=true;button.textContent=`Cleaning 0/${candidates.length}…`;}
  let done=0,updated=0,errors=0,cursor=0;
  async function worker(){
    while(cursor<candidates.length){
      const {product,clean}=candidates[cursor++];
      try{
        const next=await lpeUpdateProductName(product,clean);
        const index=liveStoreState.products.findIndex(x=>Number(x.id)===Number(product.id));
        if(index>=0)liveStoreState.products[index]={...liveStoreState.products[index],...next};
        lpeDrafts.delete(Number(product.id));
        updated++;
      }catch(error){
        console.warn('Could not clean title',product?.sku||product?.id,error);
        errors++;
      }
      done++;
      if(button)button.textContent=`Cleaning ${done}/${candidates.length}…`;
    }
  }
  try{
    await Promise.all(Array.from({length:Math.min(2,candidates.length)},()=>worker()));
    renderLiveStoreRows();
    toast(`${updated} title${updated===1?'':'s'} cleaned${errors?` · ${errors} failed`:''}`);
  }finally{
    lpeBulkRunning=false;
    if(button){button.disabled=false;button.textContent='🧹 Clean Retailer Names';}
  }
}

async function lpeUpdateOverview(product,description){
  const response=await fetch('/api/product',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({product_id:product.id,model:product.sku||'',description})
  });
  const result=await response.json();
  if(!response.ok||result.error)throw new Error(result.error||`Update failed (${response.status})`);
  return result.product;
}
async function lpeFillMissingDescriptions(){
  if(lpeBulkRunning)return;
  if(!lpeWriteReady()){toast('WooCommerce live editing must be enabled first');return;}
  const missing=(liveStoreState.products||[]).filter(p=>String(p.overview||'').trim().length<30&&String(p.sku||'').trim());
  if(!missing.length){toast('No missing descriptions in the loaded website items');return;}
  if(!confirm(`Research and fill missing descriptions for ${missing.length} website item${missing.length===1?'':'s'}? Exact model matches only.`))return;
  lpeBulkRunning=true;
  const button=document.getElementById('lpeFillDescriptions');
  if(button){button.disabled=true;button.textContent=`Finding 0/${missing.length}…`;}
  let done=0,updated=0,skipped=0,cursor=0;
  async function worker(){
    while(cursor<missing.length){
      const product=missing[cursor++];
      try{
        const description=await lpeResearchDescription(product);
        const next=await lpeUpdateOverview(product,description);
        const index=liveStoreState.products.findIndex(x=>Number(x.id)===Number(product.id));
        if(index>=0)liveStoreState.products[index]={...liveStoreState.products[index],...next};
        lpeDrafts.delete(Number(product.id));updated++;
      }catch{skipped++;}
      done++;if(button)button.textContent=`Finding ${done}/${missing.length}…`;
    }
  }
  try{
    await Promise.all(Array.from({length:Math.min(2,missing.length)},()=>worker()));
    renderLiveStoreRows();
    toast(`${updated} description${updated===1?'':'s'} added${skipped?` · ${skipped} skipped`:''}`);
  }finally{
    lpeBulkRunning=false;
    if(button){button.disabled=false;button.textContent='✨ Fill Missing Descriptions';}
  }
}

window.premierRuntime?.on('render:live-store:after',()=>{
  lpeEnsureToolbar();
  lpeEnhanceRows();
});
window.premierRuntime?.on('route:after',({to})=>{
  if(to==='live-prices')setTimeout(()=>{lpeEnsureToolbar();lpeEnhanceRows();},0);
});

const lpeCss=document.createElement('style');
lpeCss.textContent=`
#live-prices .lsp-toolbar{flex-wrap:wrap}
.lpe-editor{grid-column:1/-1;border-top:1px solid var(--line);margin-top:4px;padding-top:3px}
.lpe-editor>summary{list-style:none;display:flex;align-items:center;gap:8px;cursor:pointer;padding:10px 2px;color:var(--navy)}
.lpe-editor>summary::-webkit-details-marker{display:none}.lpe-editor>summary span{font-size:11px;font-weight:900}.lpe-editor>summary small{color:var(--muted);font-size:9px}.lpe-editor>summary b{margin-left:auto;font-size:17px}
.lpe-editor[open]>summary b{transform:rotate(45deg)}.lpe-body{display:grid;gap:14px;padding:9px 0 3px}
.lpe-fields{display:grid;gap:10px}.lpe-fields label>span{display:block;font-size:9px;text-transform:uppercase;letter-spacing:.05em;font-weight:900;color:#667085;margin-bottom:5px}
.lpe-fields input,.lpe-fields textarea{width:100%;border:1px solid #cfd6dd;border-radius:12px;background:#fff;padding:10px 12px;font:inherit;color:var(--ink)}
.lpe-fields input{height:45px}.lpe-fields textarea{resize:vertical;min-height:105px;line-height:1.5}
.lpe-description-actions{display:flex;align-items:center;gap:9px}.lpe-description-actions span{font-size:9px;color:var(--muted)}
.lpe-section-head{display:flex;justify-content:space-between;align-items:center;gap:12px}.lpe-section-head strong{display:block;font-size:12px}.lpe-section-head small{display:block;color:var(--muted);font-size:9px;margin-top:2px;max-width:620px}.lpe-photo-buttons{display:flex;gap:7px;flex-wrap:wrap;justify-content:flex-end}.lpe-cutout{background:#edf4f8!important;border-color:#cbdbe7!important;color:var(--navy)!important}.lpe-photo-help{margin-top:8px;padding:8px 10px;border-radius:10px;background:#f7f9fb;color:var(--muted);font-size:8px;line-height:1.45}
.lpe-photo-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px;margin-top:9px}.lpe-photo{border:1px solid var(--line);border-radius:11px;overflow:hidden;background:#f6f8fa}.lpe-photo img{display:block;width:100%;aspect-ratio:1;object-fit:contain;background:#fff}.lpe-photo-actions{display:flex;gap:5px;align-items:center;padding:6px}.lpe-photo-actions .btn{font-size:8px;padding:6px;min-height:28px}.lpe-main-badge{font-size:8px;font-weight:900;color:var(--good);background:var(--goodbg);padding:5px 7px;border-radius:999px}.lpe-no-photos{grid-column:1/-1;padding:18px;text-align:center;color:var(--muted);font-size:10px;border:1px dashed var(--line);border-radius:11px}.lpe-photo-search-note{margin-top:9px;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:#f8faf9;color:var(--muted);font-size:9px}.lpe-photo-search-results{margin-top:10px;padding:11px;border:1px solid #d9e5e1;border-radius:12px;background:#fbfdfc}.lpe-photo-search-copy{display:flex;justify-content:space-between;gap:12px;align-items:end;margin-bottom:8px}.lpe-photo-search-copy strong{font-size:11px}.lpe-photo-search-copy span{font-size:8px;color:var(--muted)}.lpe-photo-search-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}.lpe-photo-candidate{border:1px solid var(--line);border-radius:10px;padding:0;background:#fff;overflow:hidden;text-align:left;cursor:pointer}.lpe-photo-candidate:disabled{opacity:.55;cursor:not-allowed}.lpe-photo-candidate img{display:block;width:100%;aspect-ratio:1;object-fit:contain;padding:5px;background:#fff}.lpe-photo-candidate span,.lpe-photo-candidate small{display:block;padding:0 7px}.lpe-photo-candidate span{padding-top:7px;font-size:9px;font-weight:900;color:var(--navy)}.lpe-photo-candidate small{padding-bottom:7px;margin-top:2px;font-size:7px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lpe-upload-photo.disabled{opacity:.5;pointer-events:none}.lpe-save-row{display:flex;align-items:center;justify-content:space-between;gap:12px;border-top:1px solid var(--line);padding-top:12px}.lpe-save-status{color:var(--muted);font-size:9px}.lpe-save{min-width:145px}
@media(max-width:900px){.lpe-photo-grid{grid-template-columns:repeat(3,1fr)}.lpe-photo-search-grid{grid-template-columns:repeat(3,1fr)}}@media(max-width:600px){.lpe-description-actions,.lpe-save-row,.lpe-section-head{align-items:stretch;flex-direction:column}.lpe-photo-buttons{display:grid;grid-template-columns:1fr}.lpe-photo-buttons .btn{width:100%;justify-content:center}.lpe-photo-grid,.lpe-photo-search-grid{grid-template-columns:repeat(2,1fr)}.lpe-photo-search-copy{align-items:flex-start;flex-direction:column}.lpe-save{width:100%}}
`;
document.head.appendChild(lpeCss);

lpeEnsureToolbar();
if(currentScreen==='live-prices')setTimeout(lpeEnhanceRows,0);
