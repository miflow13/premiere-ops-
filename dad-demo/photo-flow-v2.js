const PREMIER_PHOTO_FLOW_VERSION=2;

function pfStockImage(unit){
  if(!unit)return '';
  const enrichment=state?.enrichment?.[unit.model]||{};
  return (
    enrichment.selected_image ||
    enrichment.image_url ||
    enrichment.image ||
    (Array.isArray(enrichment.images)?enrichment.images.find(Boolean):'') ||
    ''
  );
}

function pfUploadedMain(unit){
  if(!unit)return null;
  try{
    const record=typeof getPhoto==='function'?getPhoto(unit.unitId,'front'):null;
    if(record)return record;
  }catch{}
  return unit.photos?.front?{restored:true}:null;
}

function pfPhotoReady(unit){
  return Boolean(pfUploadedMain(unit)||pfStockImage(unit));
}

function pfReadyCount(){
  return state?.units?.filter(pfPhotoReady).length||0;
}

function pfEnsureLayout(){
  const screen=document.getElementById('photos');
  if(!screen)return;

  const head=screen.querySelector('.head');
  let progress=document.getElementById('pfPhotoProgress');
  if(!progress){
    progress=document.createElement('section');
    progress.id='pfPhotoProgress';
    progress.className='card pf-progress';
  }

  const skip=document.getElementById('sfPhotoSkip');
  const anchor=skip||head;
  if(anchor&&progress.previousElementSibling!==anchor){
    anchor.insertAdjacentElement('afterend',progress);
  }

  const main=document.getElementById('frontPhoto')?.closest('.photo-task');
  const tag=document.getElementById('tagPhoto')?.closest('.photo-task');
  const damage=document.getElementById('damagePhoto')?.closest('.photo-task');

  if(main){
    main.classList.add('pf-main-task');
    let choice=document.getElementById('pfMainChoice');
    if(!choice){
      choice=document.createElement('div');
      choice.id='pfMainChoice';
      choice.className='pf-main-choice';
      const upload=main.querySelector('label[for="frontPhoto"]');
      if(upload)upload.insertAdjacentElement('beforebegin',choice);
      else main.appendChild(choice);
    }
  }

  let optional=document.getElementById('pfOptionalPhotos');
  if(!optional&&tag&&damage){
    optional=document.createElement('details');
    optional.id='pfOptionalPhotos';
    optional.className='card pf-optional';
    optional.innerHTML='<summary><div><strong>Optional photos</strong><span id="pfOptionalSummary">Tag and damage photos</span></div><b>＋</b></summary><div class="pf-optional-body"></div>';
    main?.insertAdjacentElement('afterend',optional);
    const body=optional.querySelector('.pf-optional-body');
    body.appendChild(tag);
    body.appendChild(damage);
    tag.classList.add('pf-secondary-task');
    damage.classList.add('pf-secondary-task');
    optional.addEventListener('toggle',()=>{
      const icon=optional.querySelector('summary>b');
      if(icon)icon.textContent=optional.open?'−':'＋';
    });
  }
}

function pfProgressMarkup(unit){
  const ready=pfReadyCount();
  const total=state?.units?.length||0;
  const current=Math.min(total,(unitIndex||0)+1);
  const pct=total?Math.round((ready/total)*100):0;
  const allReady=total>0&&ready===total;
  return `
    <div class="pf-progress-top">
      <div>
        <div class="eyebrow">Listing images</div>
        <strong>${ready} of ${total} ready</strong>
        <span>Viewing appliance ${current} of ${total}</span>
      </div>
      ${allReady?'<button class="btn primary compact" id="pfFinishPhotos">Done</button>':''}
    </div>
    <div class="pf-progress-track"><span style="width:${pct}%"></span></div>
  `;
}

function pfRefreshPhotoUi(){
  if(currentScreen!=='photos'||!state?.units?.length)return;
  pfEnsureLayout();

  const unit=state.units[unitIndex];
  if(!unit)return;
  const stock=pfStockImage(unit);
  const uploaded=pfUploadedMain(unit);
  const ready=Boolean(stock||uploaded);

  const page=document.querySelector('#photos .head p');
  if(page)page.textContent='A verified stock photo is used automatically when available. Replace it only when you want a real appliance photo.';

  const main=document.getElementById('frontPhoto')?.closest('.photo-task');
  if(main){
    const title=main.querySelector('.photo-task-title');
    const sub=main.querySelector('.photo-task-sub');
    const label=main.querySelector('label[for="frontPhoto"]');
    const status=document.getElementById('frontStatus');
    const choice=document.getElementById('pfMainChoice');

    if(title)title.textContent='Listing photo';

    if(uploaded){
      if(sub)sub.textContent='Your real appliance photo will be used for this unit.';
      if(status){status.textContent='✓ Real photo';status.className='photo-status done';}
      if(label){
        label.textContent='📸 Replace Real Photo';
        label.classList.remove('primary');
        label.classList.add('secondary');
      }
      if(choice){
        choice.innerHTML=stock
          ?'<div class="pf-choice-status good"><span>✓</span><div><strong>Real photo selected</strong><small>A verified stock photo is also available.</small></div></div><button class="btn secondary compact" id="pfUseStock">Use Stock Photo Instead</button>'
          :'<div class="pf-choice-status good"><span>✓</span><div><strong>Real photo selected</strong><small>This image is ready for the listing.</small></div></div>';
        choice.querySelector('#pfUseStock')?.addEventListener('click',()=>{
          if(typeof removePhoto==='function')removePhoto('front');
          setTimeout(pfRefreshPhotoUi,0);
        });
      }
    }else if(stock){
      if(sub)sub.textContent='No upload needed — the verified exact-model stock photo is already ready.';
      if(status){status.textContent='✓ Stock photo';status.className='photo-status done';}
      if(label){
        label.textContent='📸 Replace with Real Photo';
        label.classList.remove('primary');
        label.classList.add('secondary');
      }
      if(choice){
        choice.innerHTML='<div class="pf-choice-status good"><span>✓</span><div><strong>Using verified stock photo</strong><small>Premier Intake will use it automatically. Only replace it if the real unit should be shown.</small></div></div>';
      }
    }else{
      if(sub)sub.textContent='No verified stock image was found. Add one real appliance photo to continue.';
      if(status){status.textContent='Photo needed';status.className='photo-status';}
      if(label){
        label.textContent='📸 Take / Choose Main Photo';
        label.classList.remove('secondary');
        label.classList.add('primary');
      }
      if(choice){
        choice.innerHTML='<div class="pf-choice-status needs"><span>!</span><div><strong>Listing photo needed</strong><small>Take a photo or choose one from this device.</small></div></div>';
      }
    }
  }

  const optional=document.getElementById('pfOptionalPhotos');
  const optionalSummary=document.getElementById('pfOptionalSummary');
  const optionalCount=(unit.photos?.tag?1:0)+(unit.photos?.damage?1:0);
  if(optionalSummary){
    optionalSummary.textContent=optionalCount
      ?`${optionalCount} optional photo${optionalCount===1?'':'s'} added`
      :'Model tag and damage photos · add only when useful';
  }
  if(optionalCount&&optional&&!optional.dataset.userClosed)optional.open=true;

  const progress=document.getElementById('pfPhotoProgress');
  if(progress){
    progress.innerHTML=pfProgressMarkup(unit);
    progress.querySelector('#pfFinishPhotos')?.addEventListener('click',()=>{
      toast('Photos ready');
      show('home');
    });
  }

  const next=document.getElementById('nextUnit');
  const prev=document.getElementById('prevUnit');
  if(prev)prev.textContent='← Previous';
  if(next){
    const readyCount=pfReadyCount();
    const total=state.units.length;
    const missingAfter=state.units.some((candidate,index)=>index!==unitIndex&&!pfPhotoReady(candidate));
    next.textContent=readyCount===total
      ?'Finish Photos'
      :ready
        ?(missingAfter?'Next Photo Needed →':'Finish Photos')
        :'Add Photo to Continue';
    next.disabled=!ready;
    next.onclick=pfNextPhotoNeeded;
  }

  if(typeof npRenderMainPhotoFallback==='function'){
    try{npRenderMainPhotoFallback();}catch{}
  }
}

function pfNextPhotoNeeded(){
  if(!state?.units?.length)return;
  const current=state.units[unitIndex];
  if(!pfPhotoReady(current)){
    toast('Add a listing photo for this appliance first');
    return;
  }

  const total=state.units.length;
  let target=-1;
  for(let step=1;step<total;step++){
    const index=(unitIndex+step)%total;
    if(!pfPhotoReady(state.units[index])){
      target=index;
      break;
    }
  }

  if(target>=0){
    unitIndex=target;
    renderUnit();
    toast('Next appliance that needs a photo');
    return;
  }

  toast('Photo step complete');
  show('home');
}

const pfBaseRenderUnit=renderUnit;
renderUnit=function(){
  pfBaseRenderUnit();
  setTimeout(pfRefreshPhotoUi,0);
};

const pfBaseShow=show;
show=function(id){
  pfBaseShow(id);
  if(id==='photos')setTimeout(pfRefreshPhotoUi,0);
};

if(typeof handleFrontPhoto==='function'){
  const pfBaseHandleFrontPhoto=handleFrontPhoto;
  handleFrontPhoto=async function(file){
    await pfBaseHandleFrontPhoto(file);
    pfRefreshPhotoUi();
  };
}

if(typeof handleSimplePhoto==='function'){
  const pfBaseHandleSimplePhoto=handleSimplePhoto;
  handleSimplePhoto=function(kind,file){
    const result=pfBaseHandleSimplePhoto(kind,file);
    pfRefreshPhotoUi();
    return result;
  };
}

if(typeof removePhoto==='function'){
  const pfBaseRemovePhoto=removePhoto;
  removePhoto=function(kind){
    const result=pfBaseRemovePhoto(kind);
    pfRefreshPhotoUi();
    return result;
  };
}

const pfCss=document.createElement('style');
pfCss.textContent=`
#photos .pf-progress{margin-bottom:12px;padding:14px 15px}
.pf-progress-top{display:flex;justify-content:space-between;gap:14px;align-items:center}
.pf-progress-top strong{display:block;color:var(--navy);font-size:17px;margin-top:2px}
.pf-progress-top span{display:block;color:var(--muted);font-size:10px;margin-top:3px}
.pf-progress-track{height:7px;background:#e7edf1;border-radius:999px;overflow:hidden;margin-top:11px}
.pf-progress-track span{display:block;height:100%;background:var(--navy);border-radius:inherit;transition:width .2s ease}
#photos .pf-main-task{border:2px solid rgba(23,50,77,.12);padding:17px}
#photos .pf-main-task .photo-task-title{font-size:17px}
.pf-main-choice{display:grid;gap:8px;margin:12px 0}
.pf-choice-status{display:flex;align-items:center;gap:10px;padding:11px 12px;border-radius:12px;background:#f4f7f9;border:1px solid var(--line)}
.pf-choice-status>span{display:grid;place-items:center;flex:0 0 28px;width:28px;height:28px;border-radius:50%;background:#dfe7ed;color:var(--navy);font-weight:950}
.pf-choice-status.good{background:#f0f8f2;border-color:#c9e4d0}.pf-choice-status.good>span{background:#d9efdf;color:#28703b}
.pf-choice-status.needs{background:#fff8ec;border-color:#f0dcb8}.pf-choice-status.needs>span{background:#f8e4bc;color:#825714}
.pf-choice-status strong{display:block;font-size:12px;color:var(--navy)}
.pf-choice-status small{display:block;color:var(--muted);font-size:9px;line-height:1.4;margin-top:2px}
#photos .pf-optional{padding:0!important;margin-top:12px;overflow:hidden}
.pf-optional>summary{list-style:none;display:flex;justify-content:space-between;align-items:center;gap:12px;padding:15px 16px;cursor:pointer;user-select:none}
.pf-optional>summary::-webkit-details-marker{display:none}
.pf-optional>summary strong{display:block;color:var(--navy);font-size:13px}
.pf-optional>summary span{display:block;color:var(--muted);font-size:9px;margin-top:3px}
.pf-optional>summary>b{font-size:20px;color:var(--muted)}
.pf-optional-body{border-top:1px solid var(--line);padding:10px}
#photos .pf-secondary-task{margin:0!important;border:0!important;box-shadow:none!important;padding:12px!important;background:#fafbfc!important}
#photos .pf-secondary-task+.pf-secondary-task{border-top:1px solid var(--line)!important}
#photos .pf-secondary-task .photo-task-title{font-size:13px}
#photos .sf-photo-skip{padding:10px 12px;margin-bottom:10px;background:#fafbfc}
#photos .sf-photo-skip .eyebrow{display:none}
#photos .sf-photo-skip strong{font-size:12px}
#photos .sf-photo-skip p{font-size:9px}
#photos .sf-photo-skip .btn{min-width:auto;padding:8px 11px;font-size:9px}
#photos .unit-nav{position:sticky;bottom:0;z-index:5;margin:14px -2px 0;padding:11px 2px max(5px,env(safe-area-inset-bottom));background:rgba(244,246,248,.95);backdrop-filter:blur(10px)}
#photos #nextUnit:disabled{opacity:.55;cursor:not-allowed}
@media(max-width:760px){
  .pf-progress-top{align-items:flex-start}
  #photos .pf-main-task{padding:14px}
  #photos .photo-compare{grid-template-columns:1fr!important}
  #photos .unit-nav{gap:8px}
  #photos .unit-nav .btn{min-height:48px}
  #photos #prevUnit{flex:0 0 auto;padding-inline:13px}
  #photos #nextUnit{flex:1}
}
`;
document.head.appendChild(pfCss);

if(currentScreen==='photos')setTimeout(pfRefreshPhotoUi,0);
