const PREMIER_VISUAL_FIXES_VERSION=1;

const vfImageQualityCache=new Map();
let vfImageQualityRun=0;

function vfCandidateMeta(model,url){
  const enrichment=state.enrichment?.[model]||{};
  const candidate=(Array.isArray(enrichment.image_candidates)?enrichment.image_candidates:[])
    .map(item=>typeof item==='string'?{url:item}:item)
    .find(item=>item?.url===url);
  return candidate||{url};
}

function vfLoadImage(url,crossOrigin=false){
  return new Promise((resolve,reject)=>{
    const img=new Image();
    if(crossOrigin)img.crossOrigin='anonymous';
    img.referrerPolicy='no-referrer';
    img.decoding='async';
    img.onload=()=>resolve(img);
    img.onerror=()=>reject(new Error('image load failed'));
    img.src=url;
  });
}

function vfSharpness(img){
  try{
    const maxSide=180,scale=Math.min(1,maxSide/Math.max(img.naturalWidth||1,img.naturalHeight||1));
    const w=Math.max(24,Math.round(img.naturalWidth*scale)),h=Math.max(24,Math.round(img.naturalHeight*scale));
    const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(img,0,0,w,h);
    const pixels=ctx.getImageData(0,0,w,h).data,gray=new Float32Array(w*h);
    for(let i=0,p=0;i<pixels.length;i+=4,p++)gray[p]=.299*pixels[i]+.587*pixels[i+1]+.114*pixels[i+2];
    let sum=0,count=0;
    for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
      const i=y*w+x,lap=4*gray[i]-gray[i-1]-gray[i+1]-gray[i-w]-gray[i+w];
      sum+=Math.abs(lap);count++;
    }
    return count?sum/count:null;
  }catch{return null;}
}

async function vfMeasureImage(url){
  if(vfImageQualityCache.has(url))return vfImageQualityCache.get(url);
  const promise=(async()=>{
    let img=null,sharpness=null;
    try{
      img=await vfLoadImage(url,true);
      sharpness=vfSharpness(img);
    }catch{
      try{img=await vfLoadImage(url,false);}catch{return {width:0,height:0,sharpness:null,loadable:false};}
    }
    return {width:img.naturalWidth||0,height:img.naturalHeight||0,sharpness,loadable:true};
  })();
  vfImageQualityCache.set(url,promise);
  return promise;
}

function vfQualityScore(candidate,metrics){
  const w=metrics.width||0,h=metrics.height||0,minSide=Math.min(w,h),area=w*h;
  let score=Number(candidate?.score)||0;
  const url=String(candidate?.url||'').toLowerCase();
  if(candidate?.auto_select!==true)score-=85;
  if(/lifestyle|room[-_.]?scene|kitchen[-_.]?scene|promo|advert|campaign|banner|blog|article|recipe|inspiration/.test(url))score-=140;
  const aspect=minSide?Math.max(w,h)/minSide:0;
  if(aspect>3)score-=90;
  if(minSide>=1200)score+=42;
  else if(minSide>=800)score+=32;
  else if(minSide>=500)score+=20;
  else if(minSide>=350)score+=6;
  else if(minSide>0)score-=55;
  if(area>=1600000)score+=14;
  else if(area>=800000)score+=8;
  if(metrics.sharpness!=null){
    if(metrics.sharpness>=18)score+=26;
    else if(metrics.sharpness>=10)score+=14;
    else if(metrics.sharpness<5)score-=35;
  }
  const reason=String(candidate?.reason||'');
  if(/product-jsonld|model-img-tag/i.test(reason))score+=10;
  return score;
}

function vfQualityLabel(metrics,score){
  const minSide=Math.min(metrics.width||0,metrics.height||0);
  if(!metrics.loadable)return {text:'Unavailable',className:'bad'};
  if(minSide&&minSide<350)return {text:`Low quality · ${metrics.width}×${metrics.height}`,className:'bad'};
  if(metrics.sharpness!=null&&metrics.sharpness<5)return {text:'Looks blurry',className:'bad'};
  if(minSide>=800||score>=105)return {text:`Best quality · ${metrics.width}×${metrics.height}`,className:'good'};
  if(minSide>=500)return {text:`Good · ${metrics.width}×${metrics.height}`,className:'good'};
  return {text:metrics.width?`${metrics.width}×${metrics.height}`:'Quality unknown',className:'neutral'};
}

async function vfRankStockPhotos(){
  if(!state?.units?.length||currentScreen!=='catalog')return;
  const run=++vfImageQualityRun;
  const cards=[...document.querySelectorAll('#catalogList .pd-detail-card, #catalogList .pi-research-card')];
  const gs=groups();
  for(let cardIndex=0;cardIndex<cards.length;cardIndex++){
    if(run!==vfImageQualityRun)return;
    const card=cards[cardIndex],group=gs[cardIndex];if(!group)continue;
    const picker=card.querySelector('.pi-stock-picker');if(!picker)continue;
    const buttons=[...picker.querySelectorAll('.pi-stock-choice')];if(!buttons.length)continue;
    const enrichment=state.enrichment?.[group.model]||{};
    const ranked=[];
    for(const button of buttons){
      const url=button.dataset.url;if(!url)continue;
      const candidate=vfCandidateMeta(group.model,url),metrics=await vfMeasureImage(url),score=vfQualityScore(candidate,metrics);
      ranked.push({button,url,candidate,metrics,score});
    }
    ranked.sort((a,b)=>b.score-a.score);
    ranked.forEach(({button,metrics,score},index)=>{
      picker.appendChild(button);
      button.classList.toggle('vf-low-quality',Math.min(metrics.width||0,metrics.height||0)>0&&Math.min(metrics.width,metrics.height)<350);
      let badge=button.querySelector('.vf-quality-badge');
      if(!badge){badge=document.createElement('small');badge.className='vf-quality-badge';button.appendChild(badge);}
      const label=vfQualityLabel(metrics,score);badge.textContent=index===0&&label.className!=='bad'?label.text.replace(/^Good/,'Best quality'):label.text;
      badge.dataset.quality=label.className;
    });
    const best=ranked.find(row=>{
      const minSide=Math.min(row.metrics.width||0,row.metrics.height||0);
      const maxSide=Math.max(row.metrics.width||0,row.metrics.height||0);
      const aspect=minSide?maxSide/minSide:Infinity;
      return row.candidate?.auto_select===true&&row.metrics.loadable&&minSide>=350&&aspect<=3&&row.score>=90;
    });
    if(best&&!enrichment.selected_image&&enrichment.image_url!==best.url){
      enrichment.selected_image=best.url;
      enrichment.image_quality_auto=true;
      save();
      const hero=card.querySelector('.pd-detail-image img, .pi-research-image img');
      if(hero)hero.src=best.url;
      buttons.forEach(button=>button.classList.toggle('selected',button.dataset.url===best.url));
      buttons.forEach(button=>{
        const label=button.querySelector(':scope > span');
        if(label)label.textContent=button.dataset.url===best.url?'✓ Auto-selected':'Use photo';
      });
    }
  }
}

function vfUniqueUrls(values){
  return [...new Set(values.flat().filter(Boolean).map(value=>typeof value==='string'?value.trim():String(value||'').trim()).filter(Boolean))];
}

function vfImageUrlsForGroup(group){
  if(!group)return [];
  const data=listingData(group),enrichment=state.enrichment?.[group.model]||{},first=state.units?.[group.indexes?.[0]],uploaded=first&&typeof getPhoto==='function'?getPhoto(first.unitId,'front'):null;
  const candidates=(Array.isArray(enrichment.image_candidates)?enrichment.image_candidates:[])
    .map(candidate=>typeof candidate==='string'?{url:candidate,auto_select:false}:candidate)
    .filter(candidate=>candidate?.url&&candidate.auto_select===true)
    .map(candidate=>candidate.url);
  return vfUniqueUrls([
    uploaded?.processedUrl,
    uploaded?.originalUrl,
    data?.selected_image,
    data?.image_url,
    enrichment.selected_image,
    enrichment.image_url,
    enrichment.image,
    candidates
  ]);
}

function vfAttachResilientImage(img,urls,placeholder){
  const list=vfUniqueUrls(urls);if(!img||!list.length)return false;
  img.removeAttribute('onerror');
  img.referrerPolicy='no-referrer';
  img.decoding='async';
  img.loading='lazy';
  let index=Math.max(0,list.indexOf(img.getAttribute('src')||''));
  if(index<0)index=0;
  const useCurrent=img.getAttribute('src')&&list.includes(img.getAttribute('src'));
  if(!useCurrent)img.src=list[0];
  img.onerror=()=>{
    index+=1;
    if(index<list.length){img.src=list[index];return;}
    img.style.display='none';
    if(placeholder)placeholder.style.display='grid';
  };
  img.onload=()=>{img.style.display='block';if(placeholder)placeholder.style.display='none';};
  return true;
}

function vfEnsureImageBox(box,group,label='No verified image found'){
  if(!box||!group)return;
  const urls=vfImageUrlsForGroup(group);
  let placeholder=box.querySelector('.vf-image-placeholder');
  if(!placeholder){
    placeholder=document.createElement('div');placeholder.className='vf-image-placeholder';placeholder.innerHTML=`<span>📷</span><small>${escapeHtml(label)}</small>`;box.appendChild(placeholder);
  }
  let img=box.querySelector('img');
  if(!img&&urls.length){img=document.createElement('img');img.alt=listingData(group)?.title||group.model||'Appliance';box.prepend(img);}
  if(img&&urls.length){vfAttachResilientImage(img,urls,placeholder);}
  else placeholder.style.display='grid';
}

function vfDecorateCatalogImages(){
  if(!state?.units?.length)return;
  const gs=groups();
  document.querySelectorAll('#catalogList .pd-detail-card, #catalogList .pi-research-card').forEach((card,index)=>{
    const group=gs[index];if(!group)return;
    const box=card.querySelector('.pd-detail-image, .pi-research-image');
    vfEnsureImageBox(box,group,'No product photo available yet');
  });
}

function vfDecorateFixImages(){
  if(!state?.units?.length)return;
  document.querySelectorAll('#fixesList .sf-fix-card').forEach(card=>{
    const model=card.querySelector('[data-model]')?.dataset.model||card.querySelector('.catalog-model')?.textContent?.match(/Model\s*#?\s*([^·\s]+)/i)?.[1]||'';
    const group=groups().find(item=>String(item.model).toUpperCase()===String(model).toUpperCase());if(!group)return;
    let layout=card.querySelector('.vf-fix-layout');
    if(!layout){
      const content=document.createElement('div');content.className='vf-fix-content';
      while(card.firstChild)content.appendChild(card.firstChild);
      const image=document.createElement('div');image.className='vf-fix-image';
      layout=document.createElement('div');layout.className='vf-fix-layout';layout.append(image,content);card.appendChild(layout);
    }
    vfEnsureImageBox(layout.querySelector('.vf-fix-image'),group,'No research photo found');
  });
}

function vfDecorateCustomerImages(onlyModel=null){
  if(!state?.units?.length)return;
  const gs=groups().filter(group=>!onlyModel||group.model===onlyModel);
  document.querySelectorAll('#customerGrid .customer-card').forEach((card,index)=>{
    const group=gs[index];if(!group)return;
    const box=card.querySelector('.customer-image');
    vfEnsureImageBox(box,group,'No product photo available yet');
  });
}

window.premierRuntime?.on('render:catalog:after',()=>{
  vfDecorateCatalogImages();
  setTimeout(vfRankStockPhotos,0);
});

window.premierRuntime?.on('render:fixes:after',()=>vfDecorateFixImages());

window.premierRuntime?.on('render:customer-preview:after',({onlyModel})=>vfDecorateCustomerImages(onlyModel));

const visualFixCss=document.createElement('style');
visualFixCss.textContent=`
/* Keep result badges as pills instead of letting flex/grid stretch them vertically. */
.catalog-top{align-items:flex-start!important}
.status-pill{display:inline-flex!important;align-items:center!important;justify-content:center!important;align-self:flex-start!important;flex:0 0 auto!important;width:auto!important;height:auto!important;min-height:0!important;max-height:none!important;line-height:1.15!important;padding:7px 10px!important;border-radius:999px!important;white-space:nowrap!important}

/* Research/fix cards now show the best available verified/researched image and try alternate candidates when a remote image fails. */
.vf-image-placeholder{width:100%;height:100%;min-height:120px;display:none;place-items:center;align-content:center;gap:6px;text-align:center;color:var(--muted);padding:18px}
.vf-image-placeholder span{font-size:25px}.vf-image-placeholder small{font-size:12px;font-weight:800;line-height:1.35}
.vf-fix-layout{display:grid;grid-template-columns:180px minmax(0,1fr);gap:18px;align-items:start}
.vf-fix-image{width:100%;aspect-ratio:1/1;border:1px solid var(--line);border-radius:15px;background:#f7f8f9;display:grid;place-items:center;overflow:hidden}
.vf-fix-image img{width:100%;height:100%;object-fit:contain;padding:10px;background:#fff}
.pd-detail-image,.pi-research-image,.customer-image{position:relative}
.pd-detail-image img,.pi-research-image img,.customer-image img{object-fit:contain}
.vf-quality-badge{display:block;margin:2px 3px 5px;padding:4px 6px;border-radius:7px;font-size:12px;font-weight:900;line-height:1.2;background:#eef2f5;color:#5f6b76}
.vf-quality-badge[data-quality="good"]{background:#edf8ef;color:#26723a}.vf-quality-badge[data-quality="bad"]{background:#fff0ef;color:#a43a32}
.pi-stock-choice.vf-low-quality{opacity:.58}.pi-stock-choice.vf-low-quality img{filter:saturate(.75)}

@media(max-width:760px){
  .catalog-top{display:grid!important;grid-template-columns:minmax(0,1fr)!important;gap:9px!important}
  .catalog-top .status-pill{justify-self:start!important;margin:0!important}
  .vf-fix-layout{grid-template-columns:1fr;gap:14px}
  .vf-fix-image{aspect-ratio:16/10;max-height:260px}
  .vf-fix-image img{padding:12px}
  .pd-product-summary h3,.catalog-title{overflow-wrap:anywhere}
}
`;
document.head.appendChild(visualFixCss);

if(currentScreen==='catalog'){vfDecorateCatalogImages();setTimeout(vfRankStockPhotos,0);}
if(currentScreen==='fixes')vfDecorateFixImages();
if(currentScreen==='customer')vfDecorateCustomerImages();
