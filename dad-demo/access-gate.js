const PREMIER_ACCESS_GATE_VERSION=1;

// The spreadsheet reader (XLSX) is not listed here: app.js loads it on demand
// the first time a manifest is opened, so everyday startup skips it.
const premierAppScripts=[
  './runtime.js',
  './app.js',
  './enhancements.js',
  './retail-upgrades.js',
  './workflow.js',
  './guided-dashboard.js',
  './streamlined-v2.js',
  './image-research.js',
  './product-details-v3.js',
  './pricing-tools.js',
  './persistence-pricing.js',
  './history-dedupe.js',
  './shared-persistence.js',
  './site-prices.js',
  './operations-dashboard.js',
  './public-site-bridge.js',
  './live-product-editor.js',
  './realtime-names.js',
  './workflow-polish.js',
  './dashboard-insights.js',
  './visual-fixes.js',
  './navigation-photo-fix.js',
  './photo-flow-v2.js',
  './manual-item.js',
  './write-auth.js',
  './inventory-browser.js',
  './dashboard-v2.js',
  './startup-splash.js'
];

const premierNativeFetch=window.fetch.bind(window);
let premierStarted=false;

function premierStartupSplashPending(){
  try{return sessionStorage.getItem('premier-ops-startup-seen-v1')!=='1';}
  catch{return true;}
}

function premierArmStartupSplash(){
  if(!premierStartupSplashPending())return false;
  document.body.classList.add('ps-splash-pending');
  return true;
}

function premierDisarmStartupSplash(){
  document.body.classList.remove('ps-splash-pending');
}

function premierGateElements(){
  let gate=document.getElementById('premierLoginGate');
  if(!gate){
    gate=document.createElement('div');
    gate.id='premierLoginGate';
    gate.className='pa-gate';
    gate.innerHTML=`
      <div class="pa-card">
        <div class="pa-logo">P</div>
        <div class="pa-eyebrow">Premier Appliance Solutions</div>
        <h1>Premier Intake</h1>
        <p class="pa-sub">Sign in to manage shipments, product research, website inventory, and WooCommerce pricing.</p>
        <form id="premierLoginForm" class="pa-form">
          <label>
            <span>Password</span>
            <input id="premierLoginPassword" type="password" autocomplete="current-password" placeholder="Enter staff password" required>
          </label>
          <div id="premierLoginError" class="pa-error" role="alert"></div>
          <button id="premierLoginButton" type="submit">Sign In</button>
        </form>
        <div id="premierSetupMessage" class="pa-setup" hidden>
          <strong>Login setup required</strong>
          <span>Add <code>PREMIER_APP_PASSWORD</code> to the production Vercel project, then redeploy.</span>
        </div>
        <small class="pa-note">Authorized Premier staff only.</small>
      </div>`;
    document.body.appendChild(gate);
    gate.querySelector('#premierLoginForm').addEventListener('submit',premierSubmitLogin);
  }
  return gate;
}

function premierSetGateMessage(message=''){
  const error=document.getElementById('premierLoginError');
  if(error)error.textContent=message;
}

function premierShowLogin(message=''){
  premierDisarmStartupSplash();
  document.body.classList.add('auth-locked');
  const gate=premierGateElements();
  gate.classList.add('open');
  premierSetGateMessage(message);
  setTimeout(()=>document.getElementById('premierLoginPassword')?.focus(),30);
}
window.premierRequireLogin=premierShowLogin;

async function premierSubmitLogin(event){
  event?.preventDefault();
  const input=document.getElementById('premierLoginPassword');
  const button=document.getElementById('premierLoginButton');
  const password=input?.value||'';
  if(!password){premierSetGateMessage('Enter the staff password.');return;}
  button.disabled=true;
  button.textContent='Signing in…';
  premierSetGateMessage('');
  try{
    const response=await premierNativeFetch('/api/auth',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({password}),
      cache:'no-store'
    });
    const result=await response.json();
    if(!response.ok||!result.authenticated)throw new Error(result.error||'Could not sign in.');
    window.PREMIER_SESSION_AUTHENTICATED=true;
    location.reload();
  }catch(error){
    premierSetGateMessage(error.message||'Could not sign in.');
  }finally{
    button.disabled=false;
    button.textContent='Sign In';
  }
}

async function premierLogout(){
  try{await premierNativeFetch('/api/auth',{method:'DELETE',cache:'no-store'});}catch{}
  window.PREMIER_SESSION_AUTHENTICATED=false;
  location.reload();
}
window.premierLogout=premierLogout;

async function premierLoadScript(src){
  return new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src=src;
    script.async=false;
    script.onload=resolve;
    script.onerror=()=>reject(new Error(`Could not load ${src}`));
    document.body.appendChild(script);
  });
}
window.premierLoadScript=premierLoadScript;

// Insert every app script at once. With async=false the browser downloads
// them in parallel but still runs them in list order, which later scripts
// rely on. Awaiting each one before inserting the next cost one network round
// trip per file.
function premierLoadScripts(sources){
  return Promise.all(sources.map(premierLoadScript));
}

function premierAddLogout(){
  const top=document.querySelector('.top');
  if(!top||document.getElementById('premierLogoutButton'))return;
  const button=document.createElement('button');
  button.id='premierLogoutButton';
  button.type='button';
  button.className='btn secondary compact';
  button.textContent='Sign Out';
  button.onclick=premierLogout;
  top.appendChild(button);
}

async function premierStartApp(){
  if(premierStarted)return;
  premierStarted=true;
  window.PREMIER_SESSION_AUTHENTICATED=true;

  // Keep the application hidden until every script is loaded and the startup
  // splash has had a chance to mount. This prevents a dashboard frame from
  // painting before the splash on slower loads.
  premierArmStartupSplash();
  document.getElementById('premierLoginGate')?.classList.remove('open');
  try{
    await premierLoadScripts(premierAppScripts);
    premierAddLogout();
    const initialScreen=typeof currentScreen!=='undefined'?currentScreen:'landing';
    window.premierRuntime?.emit('app:ready',{screen:initialScreen});
    document.body.classList.remove('auth-locked');
    window.premierRuntime?.emit('route:after',{from:null,to:initialScreen,requested:initialScreen,initial:true});
  }catch(error){
    premierStarted=false;
    premierDisarmStartupSplash();
    premierShowLogin('Premier Intake could not finish loading. Refresh and try again.');
    console.error(error);
  }
}

async function premierResponseInvalidatesSession(response){
  if(response?.status!==401)return false;
  try{
    const payload=await response.clone().json();
    return payload?.authenticated===false;
  }catch{
    return false;
  }
}

window.fetch=async function(input,init){
  const response=await premierNativeFetch(input,init);
  const url=typeof input==='string'?input:String(input?.url||'');
  if(!url.includes('/api/auth')&&await premierResponseInvalidatesSession(response)){
    window.PREMIER_SESSION_AUTHENTICATED=false;
    premierShowLogin('Your session expired. Sign in again to continue.');
  }
  return response;
};

async function premierBootstrap(){
  premierGateElements();
  try{
    const response=await premierNativeFetch('/api/auth',{cache:'no-store'});
    const result=await response.json();
    const setup=document.getElementById('premierSetupMessage');
    const form=document.getElementById('premierLoginForm');

    if(!result.configured){
      if(setup)setup.hidden=false;
      if(form)form.hidden=true;
      premierShowLogin('');
      return;
    }

    if(result.authenticated){
      await premierStartApp();
      return;
    }

    if(setup)setup.hidden=true;
    if(form)form.hidden=false;
    premierShowLogin('');
  }catch{
    premierShowLogin('Could not reach the login service. Refresh and try again.');
  }
}

const premierGateCss=document.createElement('style');
premierGateCss.textContent=`
body.auth-locked{overflow:hidden}
body.auth-locked>.app{display:none!important}
.pa-gate{position:fixed;inset:0;z-index:10000;display:none;align-items:center;justify-content:center;padding:24px;background:linear-gradient(145deg,#eef4f8,#f9fbfc)}
.pa-gate.open{display:flex}
.pa-card{width:min(430px,100%);background:#fff;border:1px solid #dce5ec;border-radius:24px;padding:30px;box-shadow:0 28px 80px rgba(23,50,77,.16);text-align:center}
.pa-logo{width:58px;height:58px;margin:0 auto 16px;border-radius:16px;display:grid;place-items:center;background:#17324d;color:#fff;font-size:25px;font-weight:900}
.pa-eyebrow{font-size:12px;font-weight:900;letter-spacing:.08em;text-transform:uppercase;color:#667789}
.pa-card h1{margin:6px 0 8px;color:#17324d;font-size:30px}.pa-sub{margin:0 auto 22px;max-width:340px;color:#667085;font-size:13px;line-height:1.55}
.pa-form{text-align:left}.pa-form label span{display:block;margin:0 0 6px;font-size:13px;font-weight:850;color:#4d5a67}
.pa-form input{width:100%;height:52px;box-sizing:border-box;border:1px solid #cbd6df;border-radius:13px;padding:0 14px;font-size:16px;outline:none}
.pa-form input:focus{border-color:#17324d;box-shadow:0 0 0 3px rgba(23,50,77,.09)}
.pa-form button{width:100%;height:50px;margin-top:12px;border:0;border-radius:13px;background:#17324d;color:#fff;font-size:14px;font-weight:900;cursor:pointer}
.pa-form button:disabled{opacity:.65;cursor:wait}.pa-error{min-height:20px;padding-top:7px;color:#a43a32;font-size:13px;font-weight:800}
.pa-setup{display:grid;gap:6px;padding:15px;border-radius:13px;background:#fff5e9;color:#774d1e;text-align:left;font-size:12px}.pa-setup code{font-size:13px}
.pa-note{display:block;margin-top:18px;color:#98a2b3;font-size:12px}
`;
document.head.appendChild(premierGateCss);

premierBootstrap();
