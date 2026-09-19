const PREMIER_STARTUP_SPLASH_VERSION=1;
const PREMIER_STARTUP_SPLASH_KEY='premier-ops-startup-seen-v1';

(function(){
  let activeSplash=null;
  let cleanupTimer=null;

  function startupSeen(){
    try{return sessionStorage.getItem(PREMIER_STARTUP_SPLASH_KEY)==='1';}
    catch{return false;}
  }

  function markStartupSeen(){
    try{sessionStorage.setItem(PREMIER_STARTUP_SPLASH_KEY,'1');}
    catch{}
  }

  function removeStartupSplash(){
    clearTimeout(cleanupTimer);
    cleanupTimer=null;
    activeSplash?.remove();
    activeSplash=null;
    document.body.classList.remove('ps-splash-active','ps-splash-pending');
  }

  function splashMarkup(){
    return `
      <div class="ps-splash-content">
        <div class="ps-mark-wrap" aria-hidden="true">
          <div class="ps-mark-ring"></div>
          <div class="ps-mark">
            <span class="ps-mark-letter">P</span>
            <i class="ps-mark-scan"></i>
          </div>
        </div>
        <p class="ps-company">Premier Appliance Solutions</p>
        <h1 class="ps-title">PREMIER <strong>OPS</strong></h1>
        <div class="ps-signal" aria-hidden="true"><span></span></div>
        <div class="ps-modules" aria-hidden="true">
          <span>Inventory</span><i></i><span>Pricing</span><i></i><span>Website</span>
        </div>
        <div class="ps-ready"><span>✓</span> Workspace ready</div>
      </div>`;
  }

  function playStartupSplash({force=false}={}){
    if(activeSplash)return;
    if(!force&&startupSeen()){
      document.body.classList.remove('ps-splash-pending');
      return;
    }

    const dashboard=document.getElementById('dashboard');
    if(typeof show==='function'&&dashboard&&currentScreen!=='dashboard'){
      show('dashboard',{history:false});
    }

    markStartupSeen();
    const prearmed=document.body.classList.contains('ps-splash-pending');
    const splash=document.createElement('div');
    splash.id='premierStartupSplash';
    splash.className=prearmed?'ps-splash is-prearmed':'ps-splash';
    splash.setAttribute('role','status');
    splash.setAttribute('aria-live','polite');
    splash.setAttribute('aria-label','Premier Ops workspace ready');
    splash.innerHTML=splashMarkup();
    document.body.appendChild(splash);
    activeSplash=splash;
    document.body.classList.add('ps-splash-active');

    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      if(activeSplash!==splash)return;
      splash.classList.add('is-playing');
      // The mounted splash is now fully covering the app, so the pre-paint
      // veil can be removed without exposing a dashboard frame.
      document.body.classList.remove('ps-splash-pending');
    }));

    const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches===true;
    const hold=reduced?360:1580;
    const fade=reduced?180:500;

    setTimeout(()=>{
      if(activeSplash!==splash)return;
      splash.classList.remove('is-prearmed','is-playing');
      splash.classList.add('is-exiting');
      cleanupTimer=setTimeout(removeStartupSplash,fade);
    },hold);

    // Hard fail-safe: a visual flourish must never trap the application.
    setTimeout(()=>{
      if(activeSplash===splash)removeStartupSplash();
    },Math.max(2600,hold+fade+350));
  }

  function replayStartupSplash(){
    removeStartupSplash();
    playStartupSplash({force:true});
  }

  window.premierStartupSplash={
    version:PREMIER_STARTUP_SPLASH_VERSION,
    play:playStartupSplash,
    replay:replayStartupSplash,
    remove:removeStartupSplash,
    seen:startupSeen
  };

  window.premierRuntime?.on('app:ready',()=>playStartupSplash());
})();
