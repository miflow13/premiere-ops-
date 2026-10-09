const {test,expect}=require('@playwright/test');
const {
  MockPremierBackend,
  installMockRoutes,
  waitForApp,
  startShipmentFromDashboard,
  PIXEL_PNG
}=require('../mock-premier');

// Regressions for feedback from Dad's day-to-day use on his phone.

test('main photo offers both the camera and the photo library',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  await startShipmentFromDashboard(page);
  await page.evaluate(()=>{
    // No verified stock photo: the screen must ask for one.
    const entry=state.enrichment.WRT518SZFM;
    state.enrichment.WRT518SZFM={...entry,selected_image:'',image_url:'',image:'',images:[],image_candidates:[]};
    save({reason:'e2e-clear-stock-photo',shared:false});
    show('photos');
  });

  // `capture` makes phones open the camera with no library option, so only
  // the dedicated camera input may carry it.
  expect(await page.locator('#frontPhoto').getAttribute('capture')).toBeNull();
  expect(await page.locator('#frontPhotoCamera').getAttribute('capture')).toBe('environment');
  expect(await page.locator('#tagPhoto').getAttribute('capture')).toBeNull();
  expect(await page.locator('#damagePhoto').getAttribute('capture')).toBeNull();

  await expect(page.locator('label[for="frontPhotoCamera"]')).toBeVisible();
  await expect(page.locator('label[for="frontPhotoCamera"]')).toContainText('Take Photo');
  await expect(page.locator('label[for="frontPhoto"]')).toBeVisible();
  await expect(page.locator('label[for="frontPhoto"]')).toContainText('Choose from Photos');

  await page.evaluate(()=>{bgRemovalModulePromise=Promise.resolve({default:async blob=>blob,removeBackground:async blob=>blob});});
  await page.locator('#frontPhotoCamera').setInputFiles({name:'camera.png',mimeType:'image/png',buffer:PIXEL_PNG});
  await page.waitForFunction(()=>Boolean(state?.units?.[0]?.photos?.front));
  await expect(page.locator('#frontStatus')).toContainText('Real photo');
  await expect(page.locator('label[for="frontPhoto"]')).toContainText('Choose Different Photo');
  await expect(page.locator('label[for="frontPhotoCamera"]')).toContainText('Take New Photo');

  await context.close();
});

async function flushShared(page,reason){
  return await page.evaluate(async reason=>{
    save({reason,shared:false});
    await window.premierRuntime.emitAsync('shipment:flush',{reason,manifestId:state.manifestId});
    return {manifestId:state?.manifestId||'',revision:state?.sharedRevision||''};
  },reason);
}

async function addIndividualItem(page,{model='WRT518SZFM',brand='Whirlpool',item='Refrigerator',qty='',msrp=''}={}){
  await page.evaluate(()=>show('dashboard'));
  await page.locator('#dv2Actions [data-action="manual-item"]').click();
  await expect(page.locator('#miModal')).toHaveClass(/open/);
  await page.locator('#miModel').fill(model);
  await page.locator('#miBrand').fill(brand);
  await page.locator('#miItem').fill(item);
  if(qty)await page.locator('#miQty').fill(qty);
  if(msrp)await page.locator('#miMsrp').fill(msrp);
  await page.locator('#miSubmit').click();
  await expect(page.locator('#miModal')).not.toHaveClass(/open/);
}

test('an unfinished individual item has no Close & Complete trap',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  await addIndividualItem(page);
  await page.waitForFunction(()=>state?.manualEntry===true&&state?.enrichment?.WRT518SZFM?.status==='found'&&researchRunning===false);
  await page.evaluate(()=>show('home'));
  await expect(page.locator('#gdContinue')).toBeVisible();
  await expect(page.locator('#sfCloseManifest')).toHaveCount(0);
  await context.close();
});

test('an item locked before it was finished can be started again with the same details',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  await addIndividualItem(page,{qty:'2',msrp:'899'});
  await page.waitForFunction(()=>state?.manualEntry===true&&state?.enrichment?.WRT518SZFM?.status==='found'&&researchRunning===false);

  // Items closed with the old Close & Complete button are locked records.
  page.once('dialog',dialog=>dialog.accept());
  const lockedId=await page.evaluate(async()=>{const id=state.manifestId;await closeManifestComplete();return id;});
  await page.waitForFunction(()=>state===null);

  await page.evaluate(()=>show('history'));
  await expect(page.locator('.mh-open')).toHaveText('View Record');
  await page.locator('.mh-open').click();
  await expect(page.locator('#historyRecordStartAgain')).toBeVisible();
  await page.locator('#historyRecordStartAgain').click();

  await expect(page.locator('#miModal')).toHaveClass(/open/);
  await expect(page.locator('#miModel')).toHaveValue('WRT518SZFM');
  await expect(page.locator('#miBrand')).toHaveValue('Whirlpool');
  await expect(page.locator('#miItem')).toHaveValue('Refrigerator');
  await expect(page.locator('#miQty')).toHaveValue('2');
  await expect(page.locator('#miMsrp')).toHaveValue('899');

  await page.locator('#miSubmit').click();
  await page.waitForFunction(()=>state?.manualEntry===true&&state?.enrichment?.WRT518SZFM?.status==='found'&&researchRunning===false);
  const fresh=await page.evaluate(()=>({id:state.manifestId,units:state.units.length,complete:shipmentIsComplete()}));
  expect(fresh.id).not.toBe(lockedId);
  expect(fresh.units).toBe(2);
  expect(fresh.complete).toBe(false);
  await context.close();
});

test('History still opens a saved item when browser storage is full',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  await addIndividualItem(page);
  await page.waitForFunction(()=>state?.manualEntry===true&&state?.enrichment?.WRT518SZFM?.status==='found'&&researchRunning===false);
  const first=await flushShared(page,'first-item');
  await page.evaluate(async()=>{await saveFinishLater();});

  // A second item becomes the active one, so the first is only in History.
  await addIndividualItem(page,{model:'WRS315SDHZ'});
  await page.waitForFunction(()=>state?.enrichment?.WRS315SDHZ?.status==='found'&&researchRunning===false);
  await flushShared(page,'second-item');

  // Storage is full: a History write that includes the first item's full
  // snapshot no longer fits, but a slimmer copy without it does.
  await page.evaluate(id=>{
    const original=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
      if(key==='premier-intake-manifest-history-v1'&&JSON.parse(value).some(row=>row.id===id&&row.snapshot)){
        const error=new Error('QuotaExceededError');error.name='QuotaExceededError';throw error;
      }
      return original.call(this,key,value);
    };
  },first.manifestId);

  await page.evaluate(()=>show('history'));
  await page.locator(`.mh-card[data-manifest-id="${first.manifestId}"] .mh-open`).click();
  await expect(page.locator('#home')).toHaveClass(/active/);
  expect(await page.evaluate(()=>state?.manifestId)).toBe(first.manifestId);
  await context.close();
});

test('an item added while another is still researching gets researched too',async({browser})=>{
  const backend=new MockPremierBackend();
  backend.enrichDelayMs=1500;
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  await addIndividualItem(page);
  await page.waitForFunction(()=>researchRunning===true);
  await addIndividualItem(page,{model:'WRS315SDHZ'});
  await page.waitForFunction(()=>state?.enrichment?.WRS315SDHZ?.status==='found'&&researchRunning===false,null,{timeout:15000});
  await context.close();
});

test('a late save reply for the previous shipment never replaces the active one',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  await addIndividualItem(page);
  await page.waitForFunction(()=>state?.enrichment?.WRT518SZFM?.status==='found'&&researchRunning===false);
  const first=await flushShared(page,'first-item');

  // Another device completes the first item while this one is still saving.
  const stored=backend.shipments.get(first.manifestId);
  stored.snapshot.workflow={...(stored.snapshot.workflow||{}),completedAt:new Date().toISOString(),completionMode:'manual-close'};
  stored.snapshot.status='Complete';

  const result=await page.evaluate(async()=>{
    const pending=sharedFlushShipment();
    // Dad has already moved on to another item before the reply arrives.
    const next=cloneJson(state);
    delete next.manifestId;
    next.shipmentName='Individual · Whirlpool WRS315SDHZ';
    next.units.forEach(unit=>{unit.model='WRS315SDHZ';});
    next.workflow={};next.sharedRevision='';next.sharedEverSynced=false;next.savedAt='';
    state=next;manifestIdentity(state);
    await pending;
    return {name:state?.shipmentName||null,id:state?.manifestId||null};
  });
  expect(result.name).toBe('Individual · Whirlpool WRS315SDHZ');
  expect(result.id).not.toBe(first.manifestId);
  const firstRow=await page.evaluate(id=>loadManifestHistory().find(row=>row.id===id),first.manifestId);
  expect(Boolean(firstRow?.snapshot?.workflow?.completedAt)).toBe(true);
  await context.close();
});

test('an abandoned lookup does not leave the main button stuck on Researching',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  await addIndividualItem(page);
  await page.waitForFunction(()=>state?.enrichment?.WRT518SZFM?.status==='found'&&researchRunning===false);
  // The saved copy says a lookup started 74 s ago on some device, but nothing
  // is running here: the 75 s "still active" window is about to end.
  await page.evaluate(()=>{
    state.enrichment.WRT518SZFM={...state.enrichment.WRT518SZFM,status:'searching',researchStartedAt:new Date(Date.now()-74000).toISOString()};
    save({reason:'e2e-abandoned-lookup',shared:false});
    show('home');
  });
  await expect(page.locator('#gdContinue')).toBeDisabled();
  await expect(page.locator('#gdContinue')).toBeEnabled({timeout:5000});
  await expect(page.locator('#gdContinue')).not.toContainText('Research');
  await context.close();
});

// Dad mostly uses a phone. The fixed bottom nav must never cover feedback
// messages or the button that moves him to the next step.
async function expectTappable(page,selector){
  const hit=await page.evaluate(sel=>{
    const el=document.querySelector(sel);
    if(!el)return {missing:true};
    const box=el.getBoundingClientRect();
    const x=box.left+box.width/2,y=box.top+box.height/2;
    const top=document.elementFromPoint(x,y);
    return {inView:y>0&&y<innerHeight,hits:Boolean(top&&(top===el||el.contains(top))),covering:top?`${top.tagName}#${top.id}.${top.className}`:null};
  },selector);
  expect(hit,`${selector} should be tappable`).toMatchObject({inView:true,hits:true});
}

test('on a phone, the bottom nav never covers messages or the next-step buttons',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  await startShipmentFromDashboard(page);

  await page.evaluate(()=>toast('Saved'));
  await expect(page.locator('#toast')).toHaveClass(/show/);
  await page.waitForTimeout(300);
  const boxes=await page.evaluate(()=>({toast:document.getElementById('toast').getBoundingClientRect().toJSON(),nav:document.getElementById('dv2MobileNav').getBoundingClientRect().toJSON()}));
  expect(boxes.toast.bottom).toBeLessThanOrEqual(boxes.nav.top);

  await page.evaluate(()=>show('catalog'));
  await expect(page.locator('#createWebsiteDrafts')).toBeVisible();
  await expectTappable(page,'#createWebsiteDrafts');

  await page.evaluate(()=>show('prices'));
  await expect(page.locator('#sfPriceContinue')).toBeVisible();
  await page.evaluate(()=>document.activeElement?.blur());
  await expectTappable(page,'#sfPriceContinue');

  await page.evaluate(()=>show('photos'));
  await expect(page.locator('#nextUnit')).toBeVisible();
  await expectTappable(page,'#nextUnit');

  // The header keeps only Save for Later, and only on shipment steps; the
  // bottom nav already has Home, Shipment, Inventory, and History.
  await expect(page.locator('#saveFinishLaterButton')).toBeVisible();
  await expect(page.locator('#manifestHistoryButton')).toBeHidden();
  await page.evaluate(()=>show('dashboard'));
  await expect(page.locator('#persistenceControls')).toBeHidden();
  await page.evaluate(()=>show('inventory-browser'));
  await expect(page.locator('#persistenceControls')).toBeHidden();
  await context.close();
});

test('Skip All Photos still works after the shipment refreshes in the background',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  await startShipmentFromDashboard(page);
  await page.evaluate(()=>show('photos'));
  await expect(page.locator('#sfSkipPhotos')).toBeVisible();
  // A shared refresh replaces `state` with a new object after the card is drawn.
  await page.evaluate(()=>{state=cloneJson(state);});
  await page.locator('#sfSkipPhotos').click();
  await expect(page.locator('#home')).toHaveClass(/active/);
  expect(await page.evaluate(()=>state.workflow.photosSkipped)).toBe(true);
  await context.close();
});
