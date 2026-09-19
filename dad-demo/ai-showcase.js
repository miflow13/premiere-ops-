const PREMIER_AI_SHOWCASE_VERSION=1;

function premierFileDataUrl(blob){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result||''));
    reader.onerror=()=>reject(reader.error||new Error('Could not read appliance photo'));
    reader.readAsDataURL(blob);
  });
}

async function premierPrepareShowcaseInput(file){
  if(!file||!String(file.type||'').startsWith('image/'))throw new Error('Choose an appliance photo first.');
  const drawable=typeof drawableFromBlob==='function'
    ?await drawableFromBlob(file)
    :('createImageBitmap'in window?await createImageBitmap(file):null);
  if(!drawable)return file;
  const width=drawable.width||drawable.naturalWidth||1;
  const height=drawable.height||drawable.naturalHeight||1;
  const max=1536,scale=Math.min(1,max/Math.max(width,height));
  const canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(width*scale));
  canvas.height=Math.max(1,Math.round(height*scale));
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#fff';
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(drawable,0,0,canvas.width,canvas.height);
  if(drawable.close)drawable.close();
  return await new Promise((resolve,reject)=>canvas.toBlob(
    blob=>blob?resolve(blob):reject(new Error('Could not prepare appliance photo')),
    'image/jpeg',
    .88
  ));
}

async function premierGenerateShowcaseBlob(file,{quality='medium'}={}){
  const prepared=await premierPrepareShowcaseInput(file);
  const data_url=await premierFileDataUrl(prepared);
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),58000);
  try{
    const response=await fetch('/api/showcase',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({data_url,quality}),
      signal:controller.signal
    });
    const result=await response.json().catch(()=>({}));
    if(!response.ok||result.error)throw new Error(result.error||`AI showcase failed (${response.status})`);
    if(!String(result.data_url||'').startsWith('data:image/'))throw new Error('AI showcase returned an invalid image.');
    const blob=await fetch(result.data_url).then(r=>r.blob());
    return {blob,model:result.model||'',quality:result.quality||quality,style:result.style||'modern-marble-concrete'};
  }catch(error){
    if(error?.name==='AbortError')throw new Error('AI showcase took too long. Try again.');
    throw error;
  }finally{
    clearTimeout(timeout);
  }
}
window.premierGenerateShowcaseBlob=premierGenerateShowcaseBlob;

const premierClassicHandleFrontPhoto=typeof handleFrontPhoto==='function'?handleFrontPhoto:null;

async function premierAiHandleFrontPhoto(file){
  const u=state.units[unitIndex],status=document.getElementById('frontStatus');
  if(!u||!file)return;
  status.textContent='Generating AI showcase…';
  status.className='photo-status work';
  try{
    const generated=await premierGenerateShowcaseBlob(file,{quality:'medium'});
    const originalUrl=URL.createObjectURL(file);
    const processedUrl=URL.createObjectURL(generated.blob);
    setPhoto(u.unitId,'front',{
      originalUrl,
      processedUrl,
      aiShowcase:true,
      aiModel:generated.model,
      aiQuality:generated.quality,
      showcaseStyle:generated.style
    });
    u.photos.front=true;
    save({reason:'photo-change'});
    renderPhotoStatus();
    renderPhotoPreviews();
    await window.premierRuntime?.emitAsync('photo:changed',{
      unit:u,
      kind:'front',
      file,
      mode:'ai-showcase',
      model:generated.model
    });
    toast('AI showcase ready — review the real photo beside it');
  }catch(error){
    console.warn('AI showcase failed; using classic showroom fallback',error);
    toast(`${error.message||'AI showcase unavailable'} — using classic showroom`);
    if(premierClassicHandleFrontPhoto)return premierClassicHandleFrontPhoto(file);
    status.textContent=error.message||'AI showcase failed';
    status.className='photo-status';
  }
}

if(typeof handleFrontPhoto==='function'){
  window.handleFrontPhoto=premierAiHandleFrontPhoto;
}
const premierFrontInput=document.getElementById('frontPhoto');
if(premierFrontInput){
  premierFrontInput.onchange=event=>{
    const file=event.target.files?.[0];
    if(file)premierAiHandleFrontPhoto(file);
  };
}

const premierClassicRenderPhotoPreview=typeof renderPhotoPreview==='function'?renderPhotoPreview:null;
if(premierClassicRenderPhotoPreview){
  window.renderPhotoPreview=function(kind,id,u){
    premierClassicRenderPhotoPreview(kind,id,u);
    if(kind!=='front')return;
    const record=getPhoto(u.unitId,'front');
    if(!record?.aiShowcase)return;
    const wrap=document.getElementById(id);
    const note=wrap?.querySelector('.photo-note');
    if(note)note.textContent='AI-generated showcase · original real appliance photo kept beside it for review';
    const compare=wrap?.querySelector('.photo-compare');
    if(compare){
      const labels=compare.querySelectorAll('.photo-pane > span');
      if(labels[0])labels[0].textContent='Real appliance photo';
      if(labels[1])labels[1].textContent='AI showcase';
    }
  };
}

(function premierRefreshShowcaseCopy(){
  const page=document.querySelector('#photos .head p');
  if(page)page.textContent='Take a real appliance photo. Premier can generate a polished modern showcase while keeping the real photo for accuracy.';
  const first=document.getElementById('frontPhoto')?.closest('.photo-task');
  if(first){
    const title=first.querySelector('.photo-task-title');
    const sub=first.querySelector('.photo-task-sub');
    const label=first.querySelector('label[for="frontPhoto"]');
    if(title)title.textContent='1. AI showcase photo';
    if(sub)sub.textContent='Take the real appliance photo. AI rebuilds the scene with modern concrete, marble, realistic lighting, and corrected perspective.';
    if(label)label.textContent='✨ Take / Choose Photo & Generate Showcase';
    if(!first.querySelector('.ai-showcase-trust-note')){
      const note=document.createElement('div');
      note.className='note ai-showcase-trust-note';
      note.innerHTML='<strong>Accuracy safeguard:</strong> AI creates the showcase image, but Premier keeps the real appliance photo and publishes it in the gallery too.';
      first.appendChild(note);
    }
  }
})();

const aiShowcaseCss=document.createElement('style');
aiShowcaseCss.textContent=`
.ai-showcase-trust-note{margin-top:10px;background:#f3f7fa;border-color:#d7e3eb;color:#40566a}
#frontStatus.work{min-width:132px;text-align:center}
`;
document.head.appendChild(aiShowcaseCss);
