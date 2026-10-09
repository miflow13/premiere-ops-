// Regression coverage for the production-hardening audit fixes:
// re-import identity, sync re-entry, additive restock, and research cleanup.
const {test,expect}=require('@playwright/test');
const {
  MockPremierBackend,
  installMockRoutes,
  waitForApp,
  startShipmentFromDashboard,
  PIXEL_PNG
}=require('../mock-premier');

const MANIFEST_CSV=
  'Brand,Item,Description,Model Number,MSRP,Cost\n'+
  'Whirlpool,Refrigerator,Top freezer refrigerator,WRT518SZFM,899,510\n';

async function uploadManifest(page){
  await page.evaluate(()=>show('landing'));
  await page.locator('#landing [data-go="upload"]').click();
  await page.locator('#manifestFile').setInputFiles({name:'dad-smoke-manifest.csv',mimeType:'text/csv',buffer:Buffer.from(MANIFEST_CSV)});
  await page.locator('#processManifest').click();
  await page.waitForSelector('#home.active');
}

async function flushShared(page,reason){
  return await page.evaluate(async reason=>{
    save({reason,shared:false});
    await window.premierRuntime.emitAsync('shipment:flush',{reason,manifestId:state.manifestId});
    return {manifestId:state?.manifestId||'',revision:state?.sharedRevision||''};
  },reason);
}

async function markReadyToSync(page){
  await page.evaluate(()=>{
    const w=streamlinedWorkflow();
    w.detailsReviewed=true;w.reviewed=true;w.photosSkipped=true;
    state.units.forEach(unit=>{unit.premier=699;});
    save({reason:'test-ready'});
    show('home');
  });
  await expect(page.locator('#gdContinue')).toHaveText('Finish & Sync Website');
}

test('re-importing the same manifest after completion starts a new shipment instead of joining the old record',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  await startShipmentFromDashboard(page);
  const first=await flushShared(page,'first-import');
  expect(backend.shipments.has(first.manifestId)).toBe(true);

  // Complete the first shipment on the server and archive it locally.
  await page.evaluate(()=>{
    const completedAt=new Date().toISOString();
    const w=streamlinedWorkflow();
    w.detailsReviewed=true;w.reviewed=true;w.photosSkipped=true;w.syncedAt=completedAt;w.completedAt=completedAt;
    state.status='Complete';state.completedAt=completedAt;
  });
  await flushShared(page,'completed');
  await page.evaluate(()=>archiveCompletedActiveShipment({navigate:true}));
  await page.waitForFunction(()=>state===null);
  expect(backend.shipments.get(first.manifestId).snapshot.status).toBe('Complete');

  // Same file, same content: this is a restock, not a reopen.
  await uploadManifest(page);
  await page.waitForFunction(()=>state?.enrichment?.WRT518SZFM?.status==='found'&&researchRunning===false);
  const second=await flushShared(page,'second-import');
  expect(second.manifestId).toBeTruthy();
  expect(second.manifestId).not.toBe(first.manifestId);
  expect(await page.evaluate(()=>state!==null&&state.status!=='Complete')).toBe(true);
  await expect(page.locator('#home')).toHaveClass(/active/);
  expect(backend.shipments.size).toBe(2);
  expect(backend.shipments.get(first.manifestId).snapshot.status).toBe('Complete');

  await page.evaluate(()=>show('history'));
  await expect(page.locator('#manifestHistoryList .mh-card')).toHaveCount(2);
  await context.close();
});

test('Finish & Sync cannot be started twice and keeps its progress on the live button',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  await startShipmentFromDashboard(page);
  await markReadyToSync(page);

  backend.wooDelayMs=1500;
  page.on('dialog',dialog=>dialog.accept());
  await page.locator('#gdContinue').click();
  await page.waitForFunction(()=>window.premierShipmentSyncInFlight()===true);

  // A re-rendered dashboard must show a disabled, in-progress button.
  await page.evaluate(()=>save({reason:'test-rerender'}));
  await expect(page.locator('#gdContinue')).toBeDisabled();
  await expect(page.locator('#gdContinue')).toContainText(/Syncing/);
  await expect(page.locator('#sfCloseManifest')).toBeDisabled();

  // A second start (double-click, keyboard, or stale handler) is a no-op.
  await page.evaluate(()=>syncShipmentToWoo());
  await page.evaluate(()=>closeManifestComplete());

  await expect(page.locator('#history')).toHaveClass(/active/,{timeout:20000});
  expect(backend.wooCalls.length).toBe(1);
  expect(await page.evaluate(()=>window.premierShipmentSyncInFlight())).toBe(false);
  await context.close();
});

test('a shipment containing a SKU already on the website adds stock and leaves the listing alone',async({browser})=>{
  const backend=new MockPremierBackend();
  backend.products.set('WRT518SZFM',{
    id:77,sku:'WRT518SZFM',name:'Hand-edited website title',description:'Edited in Website Inventory',
    regular_price:'949',sale_price:'',status:'publish',stock_quantity:2,images:['https://images.test/media/existing.jpg'],
    date_created:'2026-08-01T12:00:00'
  });
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  await startShipmentFromDashboard(page);
  await markReadyToSync(page);

  page.on('dialog',dialog=>dialog.accept());
  await page.locator('#gdContinue').click();
  await expect(page.locator('#history')).toHaveClass(/active/,{timeout:20000});

  expect(backend.wooCalls.length).toBe(1);
  expect(backend.wooCalls[0].sync_token).toMatch(/^manifest-.+:WRT518SZFM$/);
  const product=backend.products.get('WRT518SZFM');
  expect(product.stock_quantity).toBe(3);
  expect(product.name).toBe('Hand-edited website title');
  expect(product.description).toBe('Edited in Website Inventory');
  expect(product.regular_price).toBe('949');
  expect(product.images).toEqual(['https://images.test/media/existing.jpg']);

  // Replaying the same shipment token must not add the units again.
  const replay=await page.evaluate(async token=>{
    const response=await fetch('/api/woo',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:'WRT518SZFM',quantity:1,status:'publish',sync_token:token})});
    return await response.json();
  },backend.wooCalls[0].sync_token);
  expect(replay.action).toBe('already-synced');
  expect(backend.products.get('WRT518SZFM').stock_quantity).toBe(3);
  await context.close();
});

test('starting a new manifest while research is running does not leave research stuck',async({browser})=>{
  const backend=new MockPremierBackend();
  backend.enrichDelayMs=2500;
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);

  await uploadManifest(page);
  await page.waitForFunction(()=>researchRunning===true);
  page.once('dialog',dialog=>dialog.accept());
  await page.locator('#newManifest').click();
  await page.waitForFunction(()=>state===null);

  // The in-flight lookup finishes against a cleared state and must release the flag.
  await page.waitForFunction(()=>researchRunning===false,null,{timeout:10000});

  backend.enrichDelayMs=0;
  await uploadManifest(page);
  await page.waitForFunction(()=>state?.enrichment?.WRT518SZFM?.status==='found'&&researchRunning===false,null,{timeout:10000});
  expect(await page.evaluate(()=>Object.keys(state.enrichment))).toEqual(['WRT518SZFM']);
  await context.close();
});

test('a listing edited on another device is not overwritten by a stale draft',async({browser})=>{
  const backend=new MockPremierBackend();
  backend.products.set('NEW-1',{id:3101,sku:'NEW-1',name:'Original title',overview:'Original overview',description:'Original overview',regular_price:'900',sale_price:'750',status:'publish',images:[],stock_quantity:2,manage_stock:true,categories:[{id:1,name:'New Appliances'}],date_created:new Date().toISOString()});
  const contextA=await browser.newContext({viewport:{width:1280,height:900}});
  const contextB=await browser.newContext({viewport:{width:1280,height:900}});
  await installMockRoutes(contextA,backend);
  await installMockRoutes(contextB,backend);
  const pageA=await contextA.newPage(),pageB=await contextB.newPage();
  for(const page of [pageA,pageB]){
    await waitForApp(page);
    await page.waitForFunction(()=>typeof window.openInventoryBrowser==='function');
    await page.evaluate(()=>window.openInventoryBrowser('all',{refresh:true}));
    await expect(page.locator('.ib-card[data-product-id="3101"]')).toHaveCount(1);
    await page.locator('.ib-card[data-product-id="3101"] .ib-edit').click();
  }

  // Device A saves a new title first.
  const editorA=pageA.locator('.ib-card[data-product-id="3101"] .lpe-editor');
  await editorA.locator('.lpe-title').fill('Title from device A');
  await editorA.locator('.lpe-save').click();
  await expect(pageA.locator('#toast')).toContainText('Listing updated');
  expect(backend.products.get('NEW-1').name).toBe('Title from device A');

  // Device B still holds the old copy and tries to change the price.
  const editorB=pageB.locator('.ib-card[data-product-id="3101"] .lpe-editor');
  await editorB.locator('.lpe-sale').fill('700');
  await editorB.locator('.lpe-save').click();
  await expect(pageB.locator('#toast')).toContainText('changed on another device');

  const product=backend.products.get('NEW-1');
  expect(product.sale_price).toBe('750');
  expect(product.name).toBe('Title from device A');
  expect(backend.productUpdateCalls).toHaveLength(2);
  expect(backend.productUpdateCalls[1].sale_price).toBe('700');

  // B now shows the newest version and can save again from it.
  await expect(pageB.locator('.ib-card[data-product-id="3101"]')).toContainText('Title from device A');
  const editorB2=pageB.locator('.ib-card[data-product-id="3101"] .lpe-editor');
  await expect(editorB2.locator('.lpe-title')).toHaveValue('Title from device A');
  await editorB2.locator('.lpe-sale').fill('700');
  await editorB2.locator('.lpe-save').click();
  await expect(pageB.locator('#toast')).toContainText('Listing updated');
  expect(backend.products.get('NEW-1').sale_price).toBe('700');
  await contextA.close();await contextB.close();
});

test('a full browser storage still saves work to shared storage',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  await startShipmentFromDashboard(page);
  await flushShared(page,'baseline');

  // Simulate QuotaExceededError for every Premier key from now on.
  await page.evaluate(()=>{
    const original=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
      if(String(key).startsWith('premier-')){const error=new Error('QuotaExceededError');error.name='QuotaExceededError';throw error;}
      return original.call(this,key,value);
    };
  });
  await page.evaluate(()=>{show('prices');});
  const price=page.locator('.sf-price-input[data-model="WRT518SZFM"]');
  await price.fill('777');
  await expect(page.locator('#toast')).toContainText('storage is full');
  const result=await flushShared(page,'quota');
  expect(result.manifestId).toBeTruthy();
  expect(backend.shipments.get(result.manifestId).snapshot.units[0].premier).toBe(777);
  expect(await page.evaluate(()=>window.premierLocalStorageWriteFailed())).toBe(true);
  await context.close();
});

test('typing a price does not rewrite the whole history store on every keystroke',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  await startShipmentFromDashboard(page);
  await page.evaluate(()=>{
    window.__writes={active:0,history:0};
    const original=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
      if(key==='premier-dynamic-demo-v1')window.__writes.active+=1;
      if(key==='premier-intake-manifest-history-v1')window.__writes.history+=1;
      return original.call(this,key,value);
    };
    show('prices');
  });
  const price=page.locator('.sf-price-input[data-model="WRT518SZFM"]');
  await price.pressSequentially('1299');
  await page.waitForTimeout(700);
  const writes=await page.evaluate(()=>window.__writes);
  expect(writes.active).toBeGreaterThanOrEqual(4);
  expect(writes.history).toBeLessThanOrEqual(2);
  // The debounced write still landed with the final value.
  const row=await page.evaluate(()=>JSON.parse(localStorage.getItem('premier-intake-manifest-history-v1'))[0]);
  expect(row.snapshot.units[0].premier).toBe(1299);
  await context.close();
});

test('typing a price does not read or copy History until typing pauses',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  await startShipmentFromDashboard(page);
  await page.evaluate(()=>show('prices'));
  const price=page.locator('.sf-price-input[data-model="WRT518SZFM"]');
  await expect(price).toBeVisible();
  await page.waitForTimeout(600);
  const historyLabel=await page.locator('#manifestHistoryButton').textContent();

  // Count History reads and whole-shipment copies made while typing.
  await page.evaluate(()=>{
    window.__typing={historyReads:0,stateCopies:0};
    const originalGet=Storage.prototype.getItem;
    Storage.prototype.getItem=function(key){
      if(key==='premier-intake-manifest-history-v1')window.__typing.historyReads+=1;
      return originalGet.call(this,key);
    };
    const originalClone=window.cloneJson;
    window.cloneJson=value=>{if(value===state)window.__typing.stateCopies+=1;return originalClone(value);};
  });
  await price.pressSequentially('1299');
  expect(await page.evaluate(()=>window.__typing)).toEqual({historyReads:0,stateCopies:0});

  // Once typing pauses, History holds the final price and its label is intact.
  await page.waitForTimeout(700);
  const row=await page.evaluate(()=>JSON.parse(localStorage.getItem('premier-intake-manifest-history-v1'))[0]);
  expect(row.snapshot.units[0].premier).toBe(1299);
  await expect(page.locator('#manifestHistoryButton')).toHaveText(historyLabel);
  await context.close();
});

test('typing a price does not redraw the hidden Shipment screen, which is current when opened',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  await startShipmentFromDashboard(page);
  await page.evaluate(()=>show('prices'));
  const price=page.locator('.sf-price-input[data-model="WRT518SZFM"]');
  await expect(price).toBeVisible();
  await page.waitForTimeout(600);

  await page.evaluate(()=>{
    window.__redraws=0;
    const original=window.renderGuidedDashboard;
    window.renderGuidedDashboard=function(){window.__redraws+=1;return original.apply(this,arguments);};
  });
  await price.pressSequentially('1299');
  expect(await page.evaluate(()=>window.__redraws)).toBe(0);

  // Opening the Shipment screen draws it with the new price.
  await page.evaluate(()=>show('home'));
  await expect(page.locator('#guidedDashboard')).toContainText('1/1 models priced');
  await context.close();
});

test('a price typed just before another shipment opens still reaches History',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  await startShipmentFromDashboard(page);
  const firstId=await page.evaluate(()=>{
    const id=state.manifestId;
    // A price edit is still waiting for the typing pause...
    state.units[0].premier=555;save({reason:'price-change'});
    // ...when a different shipment becomes active and saves.
    const next=cloneJson(state);delete next.manifestId;next.shipmentName='Next shipment';next.units.forEach(unit=>{unit.premier=null;});
    state=next;save({reason:'autosave'});
    return id;
  });
  await page.waitForTimeout(700);
  const row=await page.evaluate(id=>JSON.parse(localStorage.getItem('premier-intake-manifest-history-v1')).find(item=>item.id===id),firstId);
  expect(row?.snapshot?.units?.[0]?.premier).toBe(555);
  await context.close();
});

test('a stale device is told which of its edits the merge did not keep',async({browser})=>{
  const backend=new MockPremierBackend();
  const contextA=await browser.newContext(),contextB=await browser.newContext();
  await installMockRoutes(contextA,backend);await installMockRoutes(contextB,backend);
  const pageA=await contextA.newPage(),pageB=await contextB.newPage();
  await waitForApp(pageA);
  await startShipmentFromDashboard(pageA);
  await pageA.evaluate(()=>{state.units.forEach(u=>{u.premier=600;});});
  const a=await flushShared(pageA,'device-a-price');
  expect(backend.shipments.get(a.manifestId).snapshot.units[0].premier).toBe(600);

  await waitForApp(pageB);
  await pageB.locator('#dv2Actions [data-go="history"]').click();
  await pageB.locator('.mh-open').click();
  await expect(pageB.locator('#home')).toHaveClass(/active/);
  expect(await pageB.evaluate(()=>state.units[0].premier)).toBe(600);

  // A moves on; B still holds the old revision and changes the same price.
  await pageA.evaluate(()=>{state.units.forEach(u=>{u.premier=650;});});
  await flushShared(pageA,'device-a-newer');
  await pageB.evaluate(()=>{state.units.forEach(u=>{u.premier=500;});});
  await flushShared(pageB,'device-b-stale');

  const toast=await pageB.evaluate(()=>document.getElementById('toast')?.textContent||'');
  expect(toast).toContain('not applied');
  expect(toast).toContain('Premier price 500');
  expect(toast).not.toContain('Combined');
  expect(backend.shipments.get(a.manifestId).snapshot.units[0].premier).toBe(650);
  expect(await pageB.evaluate(()=>state.units[0].premier)).toBe(650);
  await contextA.close();await contextB.close();
});

test('work that never reached shared storage can still be reopened from History',async({browser})=>{
  const backend=new MockPremierBackend();
  backend.shipmentFailuresRemaining=50;
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  await startShipmentFromDashboard(page);
  const id=await page.evaluate(async()=>{await saveFinishLater();return state?.manifestId||'';});
  expect(backend.shipments.size).toBe(0);
  await page.evaluate(()=>show('history'));
  await expect(page.locator('#manifestHistoryList .mh-card')).toHaveCount(1);
  await expect(page.locator('.mh-open')).toHaveText('Open');
  await page.evaluate(()=>{window.__toasts=[];const original=toast;toast=message=>{window.__toasts.push(String(message));return original(message);};});
  await page.locator('.mh-open').click();
  await expect(page.locator('#home')).toHaveClass(/active/);
  expect(await page.evaluate(()=>window.__toasts.some(t=>t.includes('saved on this device')))).toBe(true);
  expect(await page.evaluate(()=>state?.units?.length)).toBe(1);
  // Storage recovers: the next save pushes it.
  backend.shipmentFailuresRemaining=0;
  const result=await flushShared(page,'recovered');
  expect(backend.shipments.has(result.manifestId)).toBe(true);
  await context.close();
});

// The photo step auto-advances between units, so pin the unit explicitly and
// wait for that unit's own flag rather than whatever unitIndex points at.
async function uploadMainPhoto(page,index=0){
  await page.evaluate(i=>{unitIndex=i;renderUnit();},index);
  await page.waitForFunction(i=>document.getElementById('unitId')?.textContent===state.units[i].unitId,index);
  await page.locator('#frontPhoto').setInputFiles({name:`unit-${index+1}.png`,mimeType:'image/png',buffer:PIXEL_PNG});
  await page.waitForFunction(i=>Boolean(state?.units?.[i]?.photos?.front),index);
  await page.waitForTimeout(300);
}

test('a removed intake photo stays removed after a reload',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  await startShipmentFromDashboard(page);
  await page.evaluate(()=>show('photos'));
  await uploadMainPhoto(page,0);
  await page.evaluate(()=>{unitIndex=0;renderUnit();});
  await page.locator('#frontPreview .remove-photo').click();
  await expect(page.locator('#toast')).toContainText('Photo removed');
  await page.waitForTimeout(300);

  await page.reload();
  await page.waitForFunction(()=>document.body.classList.contains('auth-locked')===false&&typeof window.premierRuntime==='object');
  await page.waitForTimeout(800);
  const after=await page.evaluate(()=>({flag:state?.units?.[0]?.photos?.front||0,record:Boolean(getPhoto(state?.units?.[0]?.unitId,'front'))}));
  expect(after.flag).toBeFalsy();
  expect(after.record).toBe(false);
  await context.close();
});

test('photos from every physical unit are published, not only the first',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  await page.evaluate(()=>show('landing'));
  await page.locator('#landing [data-go="upload"]').click();
  await page.locator('#manifestFile').setInputFiles({name:'two-units.csv',mimeType:'text/csv',buffer:Buffer.from(
    'Brand,Item,Description,Model Number,MSRP,Cost\n'+
    'Whirlpool,Refrigerator,Top freezer refrigerator,WRT518SZFM,899,510\n'+
    'Whirlpool,Refrigerator,Top freezer refrigerator,WRT518SZFM,899,510\n'
  )});
  await page.locator('#processManifest').click();
  await page.waitForSelector('#home.active');
  await page.waitForFunction(()=>state?.enrichment?.WRT518SZFM?.status==='found'&&researchRunning===false);
  expect(await page.evaluate(()=>state.units.length)).toBe(2);

  await page.evaluate(()=>show('photos'));
  await uploadMainPhoto(page,0);
  await uploadMainPhoto(page,1);
  expect(await page.evaluate(()=>state.units.map(u=>Boolean(getPhoto(u.unitId,'front'))))).toEqual([true,true]);
  await markReadyToSync(page);
  page.on('dialog',dialog=>dialog.accept());
  await page.locator('#gdContinue').click();
  await expect(page.locator('#history')).toHaveClass(/active/,{timeout:20000});

  expect(backend.imageImports).toHaveLength(2);
  expect(backend.wooCalls).toHaveLength(1);
  expect(backend.wooCalls[0].images).toHaveLength(2);
  expect(new Set(backend.wooCalls[0].images).size).toBe(2);
  await context.close();
});

async function publishOneUnitWithPhoto(page){
  await waitForApp(page);
  await startShipmentFromDashboard(page);
  await page.waitForFunction(()=>state?.enrichment?.WRT518SZFM?.status==='found'&&researchRunning===false);
  await page.evaluate(()=>show('photos'));
  await uploadMainPhoto(page,0);
  await markReadyToSync(page);
  page.on('dialog',dialog=>dialog.accept());
  await page.locator('#gdContinue').click();
  await expect(page.locator('#history')).toHaveClass(/active/,{timeout:20000});
}

test('a new listing is created first and its photos are attached in a second step',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await publishOneUnitWithPhoto(page);

  const product=backend.products.get('WRT518SZFM');
  expect(backend.wooCalls).toHaveLength(1);
  expect(backend.attachCalls).toHaveLength(1);
  expect(backend.attachCalls[0].product_id).toBe(product.id);
  expect(backend.attachCalls[0].model).toBe('WRT518SZFM');
  expect(backend.attachCalls[0].images[0]).toMatch(/^https:\/\/images\.test\/media\/[0-9a-f]{32}\.jpg$/);
  expect(product.images).toEqual(backend.attachCalls[0].images);
  await expect(page.locator('#toast')).not.toContainText("photos didn't attach");
  await context.close();
});

test('Dad is told when photos do not attach, and the shipment still completes',async({browser})=>{
  const backend=new MockPremierBackend();
  backend.attachImagesError='WooCommerce 400: Error getting remote image';
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await publishOneUnitWithPhoto(page);

  expect(backend.products.get('WRT518SZFM').images).toEqual([]);
  await expect(page.locator('#toast')).toContainText("photos didn't attach for WRT518SZFM");
  await expect(page.locator('#toast')).toContainText('Website Inventory');
  await context.close();
});

test('a main photo is used exactly as taken: one preview, no showroom copy, and that photo is published',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  await startShipmentFromDashboard(page);
  await page.waitForFunction(()=>state?.enrichment?.WRT518SZFM?.status==='found'&&researchRunning===false);
  await page.evaluate(()=>show('photos'));
  // No background-removal stub: the real flow must not need one.
  await page.locator('#frontPhoto').setInputFiles({name:'dad-dishwasher.png',mimeType:'image/png',buffer:PIXEL_PNG});
  await page.waitForFunction(()=>Boolean(state?.units?.[0]?.photos?.front));

  await expect(page.locator('#frontPreview img')).toHaveCount(1);
  await expect(page.locator('#frontPreview')).not.toContainText(/showroom/i);
  const record=await page.evaluate(()=>{const r=getPhoto(state.units[0].unitId,'front');return {original:r.originalUrl,processed:r.processedUrl||'',listing:listingPhotoUrl(r)};});
  expect(record.processed).toBe('');
  expect(record.listing).toBe(record.original);

  await markReadyToSync(page);
  page.on('dialog',dialog=>dialog.accept());
  await page.locator('#gdContinue').click();
  await expect(page.locator('#history')).toHaveClass(/active/,{timeout:20000});
  expect(backend.imageImports).toHaveLength(1);
  expect(backend.attachCalls[0].images[0]).toMatch(/^https:\/\/images\.test\/media\/[0-9a-f]{32}\.jpg$/);
  await context.close();
});

test('an older saved photo with a showroom copy publishes the original instead',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  await waitForApp(page);
  expect(await page.evaluate(()=>listingPhotoUrl({originalUrl:'blob:original',processedUrl:'blob:showroom'}))).toBe('blob:original');
  expect(await page.evaluate(()=>listingPhotoUrl({processedUrl:'blob:showroom-only'}))).toBe('blob:showroom-only');
  expect(await page.evaluate(()=>listingPhotoUrl(null))).toBe('');
  await context.close();
});
