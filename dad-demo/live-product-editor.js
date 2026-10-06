const LIVE_PRODUCT_EDITOR_VERSION=2;
const lpeDrafts=new Map();
const lpeOpenEditors=new Set();
const lpePhotoSearches=new Map();
let lpeBulkRunning=false;

function lpeWriteReady(){
  return inventoryStoreState?.source==='woocommerce-api' &&
    Boolean(inventoryStoreState?.writable) &&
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
      brand:String(product.brand||''),
      applianceCategory:String(product.appliance_category||''),
      regularPrice:String(product.regular_price??''),
      salePrice:String(product.sale_price??''),
      quantity:product.stock_quantity===null||product.stock_quantity===undefined?'':String(product.stock_quantity),
      images:lpeImages(product),
      baseModified:String(product.date_modified||''),
      dirty:false,
      stale:false,
      saving:false,
      status:''
    });
  }
  return lpeDrafts.get(id);
}
// The copy of the listing a draft was built from may be replaced by a refresh
// (another device or WP admin changed it). A clean draft is simply rebuilt from
// the new copy; a dirty draft is kept but flagged so the user knows the save
// will be refused until they reload the listing.
function lpeReconcileDraft(productId){
  const id=Number(productId)||0,draft=lpeDrafts.get(id),record=typeof inventoryProductById==='function'?inventoryProductById(id):null;
  if(!draft||!record)return false;
  const modified=String(record.date_modified||'');
  if(!modified||modified===draft.baseModified)return false;
  if(draft.saving)return false;
  if(!draft.dirty){lpeDrafts.delete(id);return true;}
  draft.stale=true;
  return true;
}
function lpeReconcileAllDrafts(){
  let changed=false;
  for(const id of [...lpeDrafts.keys()])if(lpeReconcileDraft(id))changed=true;
  if(changed&&typeof currentScreen!=='undefined'&&currentScreen==='inventory-browser'&&typeof renderInventoryBrowser==='function')renderInventoryBrowser();
}
window.premierRuntime?.on('inventory:load:after',({error})=>{if(!error)lpeReconcileAllDrafts();});
window.premierRuntime?.on('inventory:product:updated',({product})=>{if(lpeReconcileDraft(product?.id)&&typeof renderInventoryBrowser==='function'&&currentScreen==='inventory-browser')renderInventoryBrowser();});
function lpeConflictBase(product){
  return product?.date_modified?{expected_date_modified:String(product.date_modified)}:{};
}
function lpeMarkDirty(productId){
  const draft=lpeDrafts.get(Number(productId));
  if(draft){draft.dirty=true;if(draft.status==='Listing updated ✓')draft.status='';}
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
    renderInventoryBrowser();
    toast(count?`Found ${count} photo option${count===1?'':'s'}`:'No verified photo found');
  }catch(error){
    const message=error.message||'Could not search for a photo';
    lpePhotoSearches.set(productId,{searching:false,candidates:[],error:message});
    if(status)status.textContent=message;
    renderInventoryBrowser();
    toast(message);
  }
}
async function lpeUseWebsitePhoto(product,url,status=null,button=null){
  if(!lpeWriteReady()){toast('Website editing is off right now');return;}
  const draft=lpeDraft(product),productId=Number(product.id)||0;
  const src=String(url||'').trim();
  if(!/^https?:\/\//i.test(src)){toast('That photo URL is not valid.');return;}
  if(button){button.disabled=true;button.querySelector('span')&&(button.querySelector('span').textContent='Preparing…');}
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
    const cached=await cacheResponse.json();
    if(!cacheResponse.ok||cached.error)throw new Error(cached.error||`Could not prepare photo (${cacheResponse.status})`);
    const stableSrc=String(cached.url||'').trim();
    if(!/^https?:\/\//i.test(stableSrc))throw new Error('Prepared photo URL is invalid.');
    const mediaPath=new URL(stableSrc).pathname;
    if(!/^\/media\/.+\.(?:jpe?g|png|webp)$/i.test(mediaPath))throw new Error('Prepared photo URL is not WooCommerce-compatible.');
    const existing=draft.images.filter(image=>{
      const current=String(image.src||'').trim();
      return current&&current!==src&&current!==stableSrc;
    });
    draft.images=[{id:null,src:stableSrc,name:'',alt:''},...existing].slice(0,12);
    draft.dirty=true;
    draft.status='Photo ready. Click Update Listing to publish it.';
    lpePhotoSearches.delete(productId);
    lpeOpenEditors.add(productId);
    renderInventoryBrowser();
    toast('Photo ready to update');
  }catch(error){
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

// Publish photos taken on every physical unit of a model, not only the first
// one: the first unit's showroom image leads, then the other units' showroom
// images, then gallery photos, up to WooCommerce's practical limit of 8.
// Uploads are cached per unit so a retried sync never re-uploads.
const PREMIER_MAX_LISTING_IMAGES=8;
async function premierCollectShipmentImages(g,data,first){
  const urls=[];
  state.wooUploadedImages=state.wooUploadedImages||{};
  const cache=state.wooUploadedImages[g.model]||{};
  cache.units=cache.units&&typeof cache.units==='object'?cache.units:{};
  state.wooUploadedImages[g.model]=cache;
  const units=(g.indexes||[]).map(index=>state.units[index]).filter(Boolean);
  if(first&&!units.some(u=>u.unitId===first.unitId))units.unshift(first);
  const unitCache=unit=>(cache.units[unit.unitId]=cache.units[unit.unitId]||{main:'',gallery:[]});
  const push=url=>{if(url&&!urls.includes(url)&&urls.length<PREMIER_MAX_LISTING_IMAGES)urls.push(url);};
  let anyMain=false;

  // Main (showroom) photos, first unit first.
  for(const unit of units){
    const main=typeof getPhoto==='function'?getPhoto(unit.unitId,'front'):null;
    if(!main?.processedUrl)continue;
    anyMain=true;
    const uc=unitCache(unit);
    if(!uc.main){
      if(unit.unitId===first?.unitId&&cache.main)uc.main=cache.main;
      else{
        const blob=await fetch(main.processedUrl).then(r=>r.blob());
        const uploaded=await premierUploadImageBlob(blob,`${g.model}-${unit.unitId}-main.jpg`);
        uc.main=uploaded.url;
        if(unit.unitId===first?.unitId)cache.main=uploaded.url;
        save();
      }
    }
    push(uc.main);
  }
  if(!anyMain&&data.image_url)push(data.image_url);

  // Gallery photos from every unit.
  for(const unit of units){
    const gallery=typeof asRecords==='function'?asRecords(unit.unitId,'gallery'):[];
    const uc=unitCache(unit);
    uc.gallery=Array.isArray(uc.gallery)?uc.gallery:[];
    for(let i=0;i<Math.min(gallery.length,6)&&urls.length<PREMIER_MAX_LISTING_IMAGES;i++){
      if(!uc.gallery[i]){
        const src=gallery[i]?.originalUrl;
        if(!src)continue;
        const blob=await fetch(src).then(r=>r.blob());
        const uploaded=await premierUploadImageBlob(blob,`${g.model}-${unit.unitId}-gallery-${i+1}.jpg`);
        uc.gallery[i]=uploaded.url;
        save();
      }
      push(uc.gallery[i]);
    }
  }
  if(!anyMain){
    for(const src of (data.images||[]))push(src);
  }
  save();
  return urls.slice(0,PREMIER_MAX_LISTING_IMAGES);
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
function lpeEditorSummary(){
  return '<summary><span>Edit listing</span><small>Title · categories · description · quantity · prices · photos</small><b>＋</b></summary>';
}
function lpeEditorMarkup(product){
  // A folded editor is only its summary. Building every card's full editor
  // (a draft, ~16 controls, and an <img> per website photo that the browser
  // downloads even while folded) made Inventory slow with a large catalogue.
  // The body is built when the editor opens (see lpeWireEditor).
  if(!lpeOpenEditors.has(Number(product?.id)||0))return `<details class="lpe-editor" data-lpe-lazy="1">${lpeEditorSummary()}</details>`;
  const draft=lpeDraft(product),canWrite=lpeWriteReady();
  return `<details class="lpe-editor">
    ${lpeEditorSummary()}
    <div class="lpe-body">
      <div class="lpe-fields">
        <label><span>Website title</span><input class="lpe-title" value="${escAttr(draft.name)}" ${canWrite?'':'readonly'}></label>
        <div class="lpe-commerce-fields lpe-taxonomy-fields">
          <label><span>Brand category</span><input class="lpe-brand" value="${escAttr(draft.brand)}" ${canWrite?'':'readonly'} placeholder="Whirlpool"></label>
          <label><span>Appliance category</span><input class="lpe-appliance-category" value="${escAttr(draft.applianceCategory)}" ${canWrite?'':'readonly'} placeholder="Refrigerator"></label>
          <label><span>Inventory category</span><input value="New Appliances" readonly aria-label="Inventory category"></label>
        </div>
        <div class="note"><strong>Website categories:</strong> Premier keeps every managed listing in New Appliances and also syncs its brand and appliance category.</div>
        <label><span>Description</span><textarea class="lpe-description" rows="5" ${canWrite?'':'readonly'} placeholder="Add a customer-facing product description">${escapeHtml(draft.description)}</textarea></label>
        <div class="lpe-description-actions">
          <button type="button" class="btn secondary lpe-autofill-description" ${canWrite?'':'disabled'}>✨ Find Description</button>
          <span>Uses the exact model-number research tool. Nothing is saved until Update Listing.</span>
        </div>
        <div class="lpe-commerce-fields">
          <label><span>Retail / regular price</span><div class="money"><i>$</i><input class="lpe-regular" inputmode="decimal" value="${escAttr(draft.regularPrice)}" ${canWrite?'':'readonly'}></div></label>
          <label><span>Premier / sale price</span><div class="money"><i>$</i><input class="lpe-sale" inputmode="decimal" value="${escAttr(draft.salePrice)}" ${canWrite?'':'readonly'}></div></label>
          <label><span>Quantity / stock quantity</span><input class="lpe-quantity" inputmode="numeric" value="${escAttr(draft.quantity)}" ${product.manage_stock?(canWrite?'':'readonly'):'disabled'}></label>
        </div>
        ${product.manage_stock?'':'<div class="note lpe-stock-note"><strong>Quantity is managed on the website:</strong> stock management is off for this product, so Premier will not change it.</div>'}
        ${draft.stale?'<div class="note bad-note lpe-stale-note"><strong>Changed on another device:</strong> this listing was updated after you started editing. Update Listing will be refused until you reload it. <button type="button" class="btn secondary compact lpe-reload-listing">Reload listing</button></div>':''}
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
        <span class="lpe-save-status">${escapeHtml(draft.status||(canWrite?'Changes stay here until you update the website.':'Live editing is unavailable.'))}</span>
        <button type="button" class="btn primary lpe-save" ${canWrite&&!draft.saving?'':'disabled'}>${draft.saving?'Updating…':draft.status==='Listing updated ✓'?'Listing updated ✓':'Update Listing'}</button>
      </div>
    </div>
  </details>`;
}

function lpePriceValue(value,label){
  const text=String(value??'').trim();
  if(text==='')return '';
  const number=Number(text);
  if(!Number.isFinite(number)||number<0)throw new Error(`Enter a valid ${label}`);
  return text;
}
function lpeQuantityValue(value){
  const text=String(value??'').trim();
  if(!/^\d+$/.test(text))throw new Error('Enter a whole-number quantity of zero or more');
  const number=Number(text);
  if(!Number.isSafeInteger(number)||number<0)throw new Error('Enter a whole-number quantity of zero or more');
  return number;
}
function lpeUpdatePayload(product,draft){
  const payload={product_id:product.id,model:product.sku||'',...lpeConflictBase(product)};
  const baseKeys=Object.keys(payload).length;
  const name=draft.name.trim(),description=draft.description.trim();
  const brand=draft.brand.trim(),applianceCategory=draft.applianceCategory.trim();
  if(name!==String(product.name||'').trim())payload.name=name;
  if(description!==String(product.overview||'').trim())payload.description=description;
  const regular=lpePriceValue(draft.regularPrice,'retail price'),sale=lpePriceValue(draft.salePrice,'Premier price');
  if(regular!==String(product.regular_price??'').trim())payload.regular_price=regular;
  if(sale!==String(product.sale_price??'').trim())payload.sale_price=sale;
  if(product.manage_stock){
    const original=product.stock_quantity===null||product.stock_quantity===undefined?'':String(product.stock_quantity);
    if(String(draft.quantity).trim()!==original)payload.stock_quantity=lpeQuantityValue(draft.quantity);
  }
  if(brand!==String(product.brand||'').trim())payload.brand=brand;
  if(applianceCategory!==String(product.appliance_category||'').trim())payload.appliance_category=applianceCategory;
  if(lpeHasUnsavedPhotoChanges(product,draft))payload.images=draft.images.map(image=>image.id?{id:image.id}:{src:image.src});
  return Object.keys(payload).length>baseKeys?payload:null;
}
function lpeWireEditor(row,product){
  const editor=row.querySelector('.lpe-editor');if(!editor)return;
  const productId=Number(product.id);
  if(editor.dataset.lpeLazy){
    // Opening a folded editor rebuilds just this card with the full form.
    editor.addEventListener('toggle',()=>{
      if(!editor.open)return;
      const hadFocus=editor.contains(document.activeElement);
      lpeOpenEditors.add(productId);
      const card=typeof renderInventoryCard==='function'?renderInventoryCard(productId):(renderInventoryBrowser(),null);
      if(hadFocus)card?.querySelector('.lpe-editor > summary')?.focus({preventScroll:true});
    });
    return;
  }
  const draft=lpeDraft(product);
  const title=editor.querySelector('.lpe-title'),description=editor.querySelector('.lpe-description'),brand=editor.querySelector('.lpe-brand'),applianceCategory=editor.querySelector('.lpe-appliance-category'),regular=editor.querySelector('.lpe-regular'),sale=editor.querySelector('.lpe-sale'),quantity=editor.querySelector('.lpe-quantity'),status=editor.querySelector('.lpe-save-status');
  editor.open=lpeOpenEditors.has(productId);
  editor.addEventListener('toggle',()=>{if(editor.open)lpeOpenEditors.add(productId);else lpeOpenEditors.delete(productId);});
  editor.querySelector('.lpe-reload-listing')?.addEventListener('click',()=>{lpeDrafts.delete(productId);lpeOpenEditors.add(productId);renderInventoryBrowser();toast('Showing the newest version of this listing');});
  title?.addEventListener('input',()=>{draft.name=title.value;lpeMarkDirty(product.id);});
  description?.addEventListener('input',()=>{draft.description=description.value;lpeMarkDirty(product.id);});
  regular?.addEventListener('input',()=>{draft.regularPrice=regular.value;lpeMarkDirty(product.id);});
  sale?.addEventListener('input',()=>{draft.salePrice=sale.value;lpeMarkDirty(product.id);});
  quantity?.addEventListener('input',()=>{draft.quantity=quantity.value;lpeMarkDirty(product.id);});
  brand?.addEventListener('input',()=>{draft.brand=brand.value;lpeMarkDirty(product.id);});
  applianceCategory?.addEventListener('input',()=>{draft.applianceCategory=applianceCategory.value;lpeMarkDirty(product.id);});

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
    draft.images.splice(index,1);draft.dirty=true;lpeOpenEditors.add(productId);renderInventoryBrowser();
  });
  editor.querySelectorAll('.lpe-main-photo').forEach(button=>button.onclick=()=>{
    const index=Number(button.closest('.lpe-photo').dataset.index),[image]=draft.images.splice(index,1);
    if(image)draft.images.unshift(image);draft.dirty=true;lpeOpenEditors.add(productId);renderInventoryBrowser();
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
      draft.status=prepared.processed?'Showroom photo ready. Click Update Listing to publish it.':'Photo added. Click Update Listing to publish it.';
      status.textContent=draft.status;
      lpeOpenEditors.add(productId);
      renderInventoryBrowser();
    }catch(error){draft.status=error.message;status.textContent=draft.status;toast(error.message);}
    finally{event.target.value='';label.classList.remove('disabled');}
  }));
  editor.querySelector('.lpe-save')?.addEventListener('click',async event=>{
    const button=event.currentTarget;
    if(!lpeWriteReady()){toast('Sign in with live editing enabled first');return;}
    if(draft.saving)return;
    const guardContext={button,row,product,productId};
    if(window.premierRuntime?.check('website:product-write:guard',guardContext)===false)return;
    let payload;
    try{payload=lpeUpdatePayload(product,draft);}catch(error){draft.status=error.message;status.textContent=error.message;toast(error.message);return;}
    if(!payload){draft.status='No changes to update.';status.textContent=draft.status;return;}
    const before={regular:product.regular_price,sale:product.sale_price,name:product.name,model:product.sku};
    draft.saving=true;button.disabled=true;button.textContent='Updating…';draft.status='Updating the website…';status.textContent=draft.status;
    try{
      const response=await fetch('/api/product',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(payload)
      });
      const result=await response.json();
      if(response.status===409&&result.conflict&&result.product){
        // Another device changed this listing after the draft was built. Show
        // the newest version instead of overwriting it with stale values.
        inventoryApplyServerProduct(result.product);
        lpeDrafts.delete(Number(product.id));
        const fresh=lpeDraft(result.product);fresh.status=result.error||'Changed on another device · showing the newest version.';
        lpeOpenEditors.add(Number(product.id));
        renderInventoryBrowser();toast('This listing changed on another device. Your edit was not saved; the newest version is shown.');
        return;
      }
      if(!response.ok||result.error)throw new Error(result.error||`Update failed (${response.status})`);
      const updated=inventoryApplyServerProduct(result.product);
      if(!updated)throw new Error('The website did not confirm the update. Refresh Inventory and try again.');
      window.premierRuntime?.emit('website:product-write:after',{product:updated,before,result});
      lpeDrafts.delete(Number(product.id));
      const nextDraft=lpeDraft(updated);nextDraft.status='Listing updated ✓';
      lpeOpenEditors.add(Number(product.id));
      renderInventoryBrowser();toast('Listing updated ✓');
    }catch(error){
      draft.saving=false;draft.status=error.message;status.textContent=error.message;toast(error.message);button.disabled=false;button.textContent='Update Listing';
    }
  });
}
function lpeWireInventoryTools(){
  const descriptions=document.getElementById('lpeFillDescriptions'),titles=document.getElementById('lpeCleanTitles'),categories=document.getElementById('lpeRepairCategories'),enabled=lpeWriteReady()&&!lpeBulkRunning;
  if(descriptions){descriptions.disabled=!enabled;descriptions.onclick=lpeFillMissingDescriptions;}
  if(titles){titles.disabled=!enabled;titles.onclick=lpeCleanRetailerTitles;}
  if(categories){categories.disabled=!enabled;categories.onclick=lpeRepairWebsiteCategories;}
}
async function lpeRepairWebsiteCategories(){
  if(lpeBulkRunning)return;
  if(!lpeWriteReady()){toast('Website editing is off right now');return;}
  if(typeof window.repairPremierManagedCategories!=='function'){toast('Category repair is not available');return;}
  if(!confirm('Repair website categories for every Premier-managed product?\n\nEach managed listing will be placed in New Appliances plus its brand and appliance-type categories. Categories added by hand in WooCommerce admin will be removed from those products. Products not created by Premier Intake are not touched.'))return;
  lpeBulkRunning=true;
  const button=document.getElementById('lpeRepairCategories');
  if(button){button.disabled=true;button.textContent='Repairing categories…';}
  const totals={checked:0,managed:0,moved:0,unchanged:0,errors:[]};
  try{
    let page=1;
    for(let round=0;round<50;round+=1){
      const result=await window.repairPremierManagedCategories({page});
      if(!result)throw new Error('Category repair did not run. Refresh Website Inventory and try again.');
      for(const key of ['checked','managed','moved','unchanged'])totals[key]+=Number(result[key])||0;
      totals.errors.push(...(result.errors||[]));
      if(!result.partial||!result.next_page)break;
      page=Number(result.next_page);
      if(button)button.textContent=`Repairing categories… (${totals.checked} checked)`;
    }
    const summary=`${totals.moved} moved · ${totals.unchanged} already correct · ${totals.managed} Premier-managed of ${totals.checked} checked`;
    toast(totals.errors.length?`Category repair finished with ${totals.errors.length} error${totals.errors.length===1?'':'s'} · ${summary}`:`Category repair complete · ${summary}`);
    if(totals.errors.length)console.warn('Category repair errors',totals.errors);
  }catch(error){
    toast(error.message||'Category repair failed');
  }finally{
    lpeBulkRunning=false;
    if(button){button.disabled=false;button.textContent='🗂 Repair Website Categories';}
    lpeWireInventoryTools();
  }
}
function lpeCleanTitle(value){
  return typeof cleanRetailTitleText==='function'
    ?cleanRetailTitleText(value)
    :String(value||'').replace(/\s+/g,' ').trim();
}
async function lpeUpdateProductName(product,name){
  const response=await fetch('/api/product',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({product_id:product.id,model:product.sku||'',name,...lpeConflictBase(product)})
  });
  const result=await response.json();
  if(!response.ok||result.error)throw new Error(result.error||`Update failed (${response.status})`);
  return result.product;
}
async function lpeCleanRetailerTitles(){
  if(lpeBulkRunning)return;
  if(!lpeWriteReady()){toast('Website editing is off right now');return;}
  const candidates=inventoryProducts({status:inventoryBrowserStatus}).map(product=>({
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
        inventoryApplyServerProduct(next);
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
    renderInventoryBrowser();
    toast(`${updated} title${updated===1?'':'s'} cleaned${errors?` · ${errors} failed`:''}`);
  }finally{
    lpeBulkRunning=false;
    if(button){button.disabled=false;button.textContent='🧹 Clean Retailer Names';}
  }
}

async function lpeUpdateOverview(product,description){
  const response=await fetch('/api/product',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({product_id:product.id,model:product.sku||'',description,...lpeConflictBase(product)})
  });
  const result=await response.json();
  if(!response.ok||result.error)throw new Error(result.error||`Update failed (${response.status})`);
  return result.product;
}
async function lpeFillMissingDescriptions(){
  if(lpeBulkRunning)return;
  if(!lpeWriteReady()){toast('Website editing is off right now');return;}
  const missing=inventoryProducts({status:inventoryBrowserStatus}).filter(p=>String(p.overview||'').trim().length<30&&String(p.sku||'').trim());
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
        inventoryApplyServerProduct(next);
        lpeDrafts.delete(Number(product.id));updated++;
      }catch{skipped++;}
      done++;if(button)button.textContent=`Finding ${done}/${missing.length}…`;
    }
  }
  try{
    await Promise.all(Array.from({length:Math.min(2,missing.length)},()=>worker()));
    renderInventoryBrowser();
    toast(`${updated} description${updated===1?'':'s'} added${skipped?` · ${skipped} skipped`:''}`);
  }finally{
    lpeBulkRunning=false;
    if(button){button.disabled=false;button.textContent='✨ Fill Missing Descriptions';}
  }
}
