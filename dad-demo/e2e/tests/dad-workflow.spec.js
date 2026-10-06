const {test,expect}=require('@playwright/test');
const {
  MockPremierBackend,
  installMockRoutes,
  waitForApp,
  startShipmentFromDashboard,
  PIXEL_PNG
}=require('../mock-premier');

test('Dad happy path: manifest to WooCommerce to closed documentation record',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();

  const pageErrors=[];
  const browserWarnings=[];
  page.on('pageerror',error=>pageErrors.push(error.message));
  page.on('console',message=>{
    if(['warning','error'].includes(message.type()))browserWarnings.push(message.text());
  });

  await waitForApp(page);
  await expect(page.locator('#dv2Dashboard')).toBeVisible();
  await expect(page.locator('#dv2Refresh')).toHaveCount(0);
  await expect(page.locator('#dv2Metrics')).toContainText('On sale');
  await expect(page.locator('#dv2Dashboard')).not.toContainText(/Low stock|low or out of stock/i);
  expect(await page.locator('#dv2Actions').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length)).toBe(4);
  await startShipmentFromDashboard(page);

  await expect(page.locator('#gdContinue')).toContainText('Review Product Details');
  await page.locator('#gdContinue').click();
  await expect(page.locator('#catalog')).toHaveClass(/active/);
  await expect(page.locator('#catalogProgress')).toContainText('1 of 1');

  await page.locator('#createWebsiteDrafts').click();
  await expect(page.locator('#review')).toHaveClass(/active/);
  await page.locator('.wf-review-complete').click();

  await expect(page.locator('#prices')).toHaveClass(/active/);
  const price=page.locator('.sf-price-input[data-model="WRT518SZFM"]');
  await price.fill('699');
  await expect(page.locator('#sfPriceContinue')).toBeEnabled();
  await page.locator('#sfPriceContinue').click();

  await expect(page.locator('#photos')).toHaveClass(/active/);
  // The smoke test exercises the real uploader/compositor flow while stubbing
  // only the heavy ML model. Browser-side background-removal integration is
  // covered without downloading a model during every CI run.
  await page.evaluate(()=>{
    bgRemovalModulePromise=Promise.resolve({
      default:async blob=>blob,
      removeBackground:async blob=>blob
    });
  });
  await page.locator('#frontPhoto').setInputFiles({
    name:'dad-fridge.png',
    mimeType:'image/png',
    buffer:PIXEL_PNG
  });
  await page.waitForTimeout(1200);
  const photoResult=await page.evaluate(()=>({
    ready:Boolean(state?.units?.[0]?.photos?.front),
    status:document.getElementById('frontStatus')?.textContent||'',
    toast:document.getElementById('toast')?.textContent||'',
    sessionPhoto:Boolean(getPhoto(state?.units?.[0]?.unitId,'front')),
    fileCount:document.getElementById('frontPhoto')?.files?.length||0
  }));
  if(!photoResult.ready){
    throw new Error('Main photo did not become ready: '+JSON.stringify({photoResult,browserWarnings,pageErrors}));
  }
  await page.locator('#nextUnit').click();

  await expect(page.locator('#home')).toHaveClass(/active/);
  await expect(page.locator('#gdContinue')).toHaveText('Finish & Sync Website');

  page.once('dialog',dialog=>dialog.accept());
  await page.locator('#gdContinue').click();

  await expect(page.locator('#history')).toHaveClass(/active/);
  await page.waitForFunction(()=>state===null);
  const syncedProduct=backend.products.get('WRT518SZFM');
  expect(syncedProduct.condition).toBe('new');
  expect(syncedProduct.categories.map(category=>category.name)).toEqual(expect.arrayContaining([
    'New Appliances',
    'Whirlpool',
    'Refrigerator'
  ]));
  await expect(page.locator('.mh-card')).toContainText('Complete');
  await expect(page.locator('.mh-complete-check')).toHaveText('✓');
  await expect(page.locator('.mh-open')).toHaveText('View Record');

  await page.evaluate(()=>show('dashboard'));
  await expect(page.locator('#dashboard')).toHaveClass(/active/);
  await expect(page.locator('#dv2Actions [data-go="history"] .dv2-action-check')).toHaveText('✓');
  await expect(page.locator('#dv2Actions [data-go="history"] small')).toContainText('1 complete');
  await expect(page.locator('#dv2Recent [data-manifest] .dv2-activity-check')).toHaveText('✓');

  await page.evaluate(()=>show('history'));
  await expect(page.locator('#history')).toHaveClass(/active/);
  await expect(page.locator('.mh-group[data-kind="manifest"]')).toHaveCount(1);
  await expect(page.locator('.mh-group[data-kind="item"]')).toHaveCount(0);

  const completed=[...backend.shipments.values()][0]?.snapshot;
  expect(completed?.status).toBe('Complete');
  expect(completed?.workflow?.completedAt).toBeTruthy();
  expect(completed?.enrichment?.WRT518SZFM?.status).toBe('found');

  const liveProduct=backend.products.get('WRT518SZFM');
  expect(liveProduct).toBeTruthy();
  expect(liveProduct.name).toContain('Whirlpool WRT518SZFM');
  expect(liveProduct.name).not.toMatch(/Plesser|AJ Madison|Home Depot|Lowes|Best Buy/i);
  expect(liveProduct.description.length).toBeGreaterThan(40);
  expect(liveProduct.categories.map(category=>category.name)).toEqual([
    'New Appliances',
    'Whirlpool',
    'Refrigerator'
  ]);
  expect(backend.wooCalls).toHaveLength(1);

  await page.locator('.mh-open').click();
  await expect(page.locator('#history-record')).toHaveClass(/active/);
  await expect(page.locator('.mh-record-check')).toHaveText('✓');
  await expect(page.locator('#historyRecordBody')).toContainText('Complete · read only');
  await expect(page.locator('#historyRecordBody')).toContainText('Whirlpool WRT518SZFM');
  await expect(page.locator('#historyRecordBody')).toContainText('Shipment record locked');
  expect(await page.evaluate(()=>state)).toBeNull();

  await page.locator('#historyRecordWebsite').click();
  await expect(page.locator('#inventory-browser')).toHaveClass(/active/);
  await expect(page.locator('.ib-card')).toHaveCount(1);

  const editor=page.locator('.lpe-editor');
  await editor.locator('summary').click();
  await expect(editor.locator('.lpe-brand')).toHaveValue('Whirlpool');
  await expect(editor.locator('.lpe-appliance-category')).toHaveValue('Refrigerator');
  await expect(editor.locator('.lpe-condition')).toHaveCount(0);
  await expect(editor.locator('input[aria-label="Inventory category"]')).toHaveValue('New Appliances');
  await editor.locator('.lpe-title').fill('Whirlpool WRT518SZFM Top Freezer Refrigerator');
  await editor.locator('.lpe-brand').fill('Whirlpool Test');
  await editor.locator('.lpe-appliance-category').fill('Top Freezer Refrigerator');
  await editor.locator('.lpe-description').fill('Updated customer-facing description for the exact Whirlpool WRT518SZFM refrigerator.');
  await editor.locator('.lpe-save').click();
  await expect(page.locator('#toast')).toContainText('Listing updated');

  expect(backend.products.get('WRT518SZFM').name).toBe('Whirlpool WRT518SZFM Top Freezer Refrigerator');
  expect(backend.products.get('WRT518SZFM').categories.map(category=>category.name)).toEqual([
    'New Appliances',
    'Whirlpool Test',
    'Top Freezer Refrigerator'
  ]);
  expect(await page.evaluate(()=>state)).toBeNull();
  expect([...backend.shipments.values()][0]?.snapshot?.status).toBe('Complete');

  expect(pageErrors).toEqual([]);
  await context.close();
});


test('Dad can close a manifest without syncing and clear dashboard attention',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();

  await waitForApp(page);
  await startShipmentFromDashboard(page);

  await expect(page.locator('#sfCloseManifest')).toBeHidden();
  await page.locator('#sfMoreOptions summary').click();
  await expect(page.locator('#sfCloseManifest')).toBeVisible();
  await expect(page.locator('#sfCloseManifest')).toHaveText('Close Without Publishing');
  expect(backend.wooCalls).toHaveLength(0);

  page.once('dialog',dialog=>{
    expect(dialog.message()).toContain('without putting it on the website');
    expect(dialog.message()).toContain('Nothing will be published');
    dialog.accept();
  });
  await page.locator('#sfCloseManifest').click();

  await expect(page.locator('#dashboard')).toHaveClass(/active/);
  await page.waitForFunction(()=>state===null);
  await expect(page.locator('#opsContinueShipment')).toBeHidden();
  await expect(page.locator('#diToday')).toContainText('No active shipment is blocking you right now.');
  await expect(page.locator('#diToday')).not.toContainText('saved shipment still in progress');

  const completed=[...backend.shipments.values()][0]?.snapshot;
  expect(completed?.status).toBe('Complete');
  expect(completed?.workflow?.completedAt).toBeTruthy();
  expect(completed?.workflow?.syncedAt).toBeFalsy();
  expect(completed?.workflow?.completionMode).toBe('manual-close');
  expect(completed?.workflow?.closedWithoutSync).toBe(true);
  expect(backend.wooCalls).toHaveLength(0);

  await page.evaluate(()=>show('history'));
  await expect(page.locator('.mh-open')).toHaveText('View Record');
  await page.locator('.mh-open').click();
  await expect(page.locator('#historyRecordBody')).toContainText('Closed manually · Website not synced by completion');
  expect(await page.evaluate(()=>state)).toBeNull();

  await context.close();
});


test('History separates individual items from shipment manifests',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext({viewport:{width:1280,height:900}});
  await installMockRoutes(context,backend);
  const page=await context.newPage();

  await waitForApp(page);
  await page.locator('#dv2Actions [data-action="manual-item"]').click();
  await expect(page.locator('#miCondition')).toHaveCount(0);
  await expect(page.locator('#miModal input[aria-label="Inventory category"]')).toHaveValue('New Appliances');
  await page.locator('#miModel').fill('WRT518SZFM');
  await page.locator('#miBrand').fill('Whirlpool');
  await page.locator('#miItem').fill('Refrigerator');
  await page.locator('#miSubmit').click();

  await page.waitForFunction(()=>state?.manualEntry===true&&state?.enrichment?.WRT518SZFM?.status==='found'&&researchRunning===false);
  await page.evaluate(async()=>{await saveFinishLater();});
  await page.evaluate(()=>show('history'));

  await expect(page.locator('.mh-group[data-kind="item"]')).toHaveCount(1);
  await expect(page.locator('.mh-group[data-kind="manifest"]')).toHaveCount(0);
  await expect(page.locator('.mh-group[data-kind="item"] .mh-type-pill')).toHaveText('Individual Item');
  await expect(page.locator('.mh-card[data-entry-kind="item"]')).toContainText('Individual · Whirlpool WRT518SZFM');

  await page.evaluate(()=>show('dashboard'));
  await expect(page.locator('#dv2Actions [data-go="history"] small')).toContainText('1 individual item');
  await expect(page.locator('#dv2Recent [data-manifest] .dv2-activity-check')).toHaveCount(0);

  await context.close();
});


test('individual item can search for a missing photo without rewriting product copy',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext({viewport:{width:1280,height:900}});
  await installMockRoutes(context,backend);
  const page=await context.newPage();

  await waitForApp(page);
  await page.locator('#dv2Actions [data-action="manual-item"]').click();
  await expect(page.locator('#miModal')).toHaveClass(/open/);
  await page.locator('#miModel').fill('WRT518SZFM');
  await page.locator('#miBrand').fill('Whirlpool');
  await page.locator('#miItem').fill('Refrigerator');
  await page.locator('#miSubmit').click();

  await expect(page.locator('#catalog')).toHaveClass(/active/);
  await page.waitForFunction(()=>state?.manualEntry===true&&state?.enrichment?.WRT518SZFM?.status==='found'&&researchRunning===false);

  const before=await page.evaluate(()=>{
    const current=state.enrichment.WRT518SZFM;
    const copy={title:current.title,description:current.description};
    state.enrichment.WRT518SZFM={
      ...current,
      selected_image:'',
      image_url:'',
      image:'',
      images:[],
      image_candidates:[]
    };
    save({reason:'e2e-clear-manual-photo',shared:false});
    renderCatalog();
    return copy;
  });

  await expect(page.locator('.pi-photo-search')).toBeVisible();
  await expect(page.locator('.pd-detail-image')).toContainText('No verified image yet');

  await page.locator('.pi-photo-search').click();

  await expect(page.locator('.pi-stock-choice')).toHaveCount(1);
  await expect(page.locator('.pd-detail-image img')).toBeVisible();
  const result=await page.evaluate(()=>({
    title:state.enrichment.WRT518SZFM.title,
    description:state.enrichment.WRT518SZFM.description,
    imageUrl:state.enrichment.WRT518SZFM.image_url,
    candidateCount:state.enrichment.WRT518SZFM.image_candidates?.length||0
  }));
  expect(result.title).toBe(before.title);
  expect(result.description).toBe(before.description);
  expect(result.imageUrl).toContain('images.test/WRT518SZFM.png');
  expect(result.candidateCount).toBeGreaterThan(0);

  await context.close();
});


test('Website Inventory can search and publish a photo without changing listing copy or prices',async({browser})=>{
  const backend=new MockPremierBackend();
  backend.products.set('WRT518SZFM',{
    id:1201,
    sku:'WRT518SZFM',
    name:'Whirlpool WRT518SZFM Existing Website Title',
    description:'Existing website description that must stay exactly the same when only the photo is changed.',
    overview:'Existing website description that must stay exactly the same when only the photo is changed.',
    regular_price:'899',
    sale_price:'699',
    status:'publish',
    images:[],
    stock_quantity:1,
    categories:[{id:1,name:'New Appliances'}]
  });

  const context=await browser.newContext({viewport:{width:1280,height:900}});
  await installMockRoutes(context,backend);
  const page=await context.newPage();

  await waitForApp(page);
  await page.locator('#dv2Actions [data-inventory-view="all"]').click();
  await expect(page.locator('#inventory-browser')).toHaveClass(/active/);
  await expect(page.locator('.ib-card')).toHaveCount(1);
  await expect(page.locator('.ib-image img')).toHaveCount(0);

  const editor=page.locator('.lpe-editor');
  await editor.locator('summary').click();
  await expect(editor.locator('.lpe-search-photo')).toHaveText('🔎 Search Photo');

  const before=structuredClone(backend.products.get('WRT518SZFM'));
  await editor.locator('.lpe-search-photo').click();

  await expect(editor.locator('.lpe-photo-candidate')).toHaveCount(1);
  await expect(editor.locator('.lpe-photo-candidate img')).toBeVisible();
  await editor.locator('.lpe-photo-candidate').click();
  await expect(page.locator('#toast')).toContainText('Photo ready');
  await editor.locator('.lpe-save').click();
  await expect(page.locator('#toast')).toContainText('Listing updated');
  await expect(page.locator('.ib-image img')).toBeVisible();
  await expect(page.locator('.lpe-search-photo')).toHaveText('🔄 Find Replacement');

  const after=backend.products.get('WRT518SZFM');
  expect(backend.imageImports).toHaveLength(1);
  expect(backend.productUpdateCalls).toHaveLength(1);
  expect(Object.keys(backend.productUpdateCalls[0]).sort()).toEqual(['expected_date_modified','images','model','product_id']);
  expect(backend.imageImports[0].source_url).toBe('https://images.test/WRT518SZFM.png');
  expect(after.images[0]).toMatch(/^https:\/\/images\.test\/media\/[0-9a-f]{32}\.jpg$/);
  expect(new URL(after.images[0]).pathname).toMatch(/\.(?:jpe?g|png|webp)$/i);
  expect(after.name).toBe(before.name);
  expect(after.description).toBe(before.description);
  expect(after.regular_price).toBe(before.regular_price);
  expect(after.sale_price).toBe(before.sale_price);

  await context.close();
});


test('Inventory Browser reuses one page for all condition and recent inventory views',async({browser})=>{
  const backend=new MockPremierBackend();
  const recent=new Date(Date.now()-2*24*60*60*1000).toISOString();
  const old=new Date(Date.now()-14*24*60*60*1000).toISOString();

  backend.products.set('NEW100',{
    id:2101,sku:'NEW100',name:'New Refrigerator 100',description:'New refrigerator',
    regular_price:'899',sale_price:'749',status:'publish',images:['https://images.test/new100.png'],
    stock_quantity:1,categories:[{id:1,name:'New Appliances'}],date_created:recent
  });
  backend.products.set('NEWOLD',{
    id:2102,sku:'NEWOLD',name:'New Range Older',description:'Older new range',
    regular_price:'699',sale_price:'',status:'publish',images:[],
    stock_quantity:1,categories:[{id:1,name:'New Appliances'}],date_created:old
  });
  backend.products.set('USED100',{
    id:2103,sku:'USED100',name:'Used Washer 100',description:'Used washer',
    regular_price:'399',sale_price:'329',status:'publish',images:['https://images.test/used100.png'],
    stock_quantity:1,categories:[{id:2,name:'Used Appliances'}],date_created:recent
  });
  backend.products.set('SCR100',{
    id:2104,sku:'SCR100',name:'Scratch Dent Dryer 100',description:'Scratch and dent dryer',
    regular_price:'549',sale_price:'449',status:'publish',images:[],
    stock_quantity:1,categories:[{id:3,name:'Scratch & Dent'}],date_created:old
  });

  const context=await browser.newContext({viewport:{width:1280,height:900}});
  await installMockRoutes(context,backend);
  const page=await context.newPage();

  await waitForApp(page);
  await page.waitForFunction(()=>inventoryProducts({status:'publish'}).length===4);

  await expect(page.locator('#dv2Overview [data-inventory-view="new"]')).toContainText('2');
  await expect(page.locator('#dv2Overview [data-inventory-view="used"]')).toContainText('1');
  await expect(page.locator('#dv2Overview [data-inventory-view="scratch"]')).toContainText('1');

  await page.locator('#dv2Metrics [data-inventory-view="all"]').first().click();
  await expect(page.locator('#inventory-browser')).toHaveClass(/active/);
  await expect(page.locator('#inventoryBrowserTitle')).toHaveText('Inventory');
  await expect(page.locator('.ib-card')).toHaveCount(4);

  await page.locator('#inventoryBrowserBack').click();
  await expect(page.locator('#dashboard')).toHaveClass(/active/);
  await page.locator('#dv2Overview [data-inventory-view="scratch"]').click();
  await expect(page.locator('#inventoryBrowserTitle')).toHaveText('Scratch & Dent');
  await expect(page.locator('.ib-card')).toHaveCount(1);
  await expect(page.locator('.ib-card')).toContainText('Scratch Dent Dryer 100');

  await page.locator('#inventoryBrowserTabs [data-view="new"]').click();
  await expect(page.locator('#inventoryBrowserTitle')).toHaveText('New Inventory');
  await expect(page.locator('.ib-card')).toHaveCount(2);
  await expect(page.locator('#inventoryBrowserGrid')).toContainText('New Refrigerator 100');
  await expect(page.locator('#inventoryBrowserGrid')).toContainText('New Range Older');

  await page.locator('#inventoryBrowserTabs [data-view="used"]').click();
  await expect(page.locator('#inventoryBrowserTitle')).toHaveText('Used Inventory');
  await expect(page.locator('.ib-card')).toHaveCount(1);
  await expect(page.locator('.ib-card')).toContainText('Used Washer 100');

  await page.locator('#inventoryBrowserTabs [data-view="week"]').click();
  await expect(page.locator('#inventoryBrowserTitle')).toHaveText('Added This Week');
  await expect(page.locator('.ib-card')).toHaveCount(2);
  await expect(page.locator('#inventoryBrowserGrid')).toContainText('New Refrigerator 100');
  await expect(page.locator('#inventoryBrowserGrid')).toContainText('Used Washer 100');
  await expect(page.locator('#inventoryBrowserGrid')).not.toContainText('New Range Older');

  await page.locator('#inventoryBrowserSearch').fill('USED100');
  await expect(page.locator('.ib-card')).toHaveCount(1);
  await expect(page.locator('.ib-card')).toContainText('Used Washer 100');

  await page.locator('.ib-edit').click();
  await expect(page.locator('#inventory-browser')).toHaveClass(/active/);
  await expect(page.locator('#inventoryBrowserSearch')).toHaveValue('USED100');
  await expect(page.locator('.ib-card')).toHaveCount(1);
  await expect(page.locator('.ib-card .lpe-editor')).toHaveAttribute('open','');

  await context.close();
});


test('Dashboard separates completed and in-progress saved manifests',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();

  await waitForApp(page);
  await page.evaluate(()=>{
    const completedSnapshot={
      manifestId:'status-complete',
      shipmentName:'Completed Shipment',
      sourceFilename:'completed.csv',
      status:'Complete',
      units:[{model:'DONE-1',msrp:500}],
      workflow:{completedAt:'2026-09-19T10:00:00.000Z'}
    };
    const pendingSnapshot={
      manifestId:'status-pending',
      shipmentName:'Pending Shipment',
      sourceFilename:'pending.csv',
      status:'In progress',
      units:[{model:'TODO-1',msrp:700}],
      workflow:{}
    };
    saveManifestHistory([
      {
        id:'status-pending',
        shipmentName:'Pending Shipment',
        sourceFilename:'pending.csv',
        savedAt:'2026-09-19T11:00:00.000Z',
        status:'In progress',
        units:1,
        models:1,
        totalMsrp:700,
        progress:{done:2,total:4,label:'2/4 steps'},
        snapshot:pendingSnapshot
      },
      {
        id:'status-complete',
        shipmentName:'Completed Shipment',
        sourceFilename:'completed.csv',
        savedAt:'2026-09-19T10:00:00.000Z',
        status:'Complete',
        units:1,
        models:1,
        totalMsrp:500,
        progress:{done:4,total:4,label:'Complete'},
        snapshot:completedSnapshot
      }
    ]);
    state=null;
    window.premierRuntime?.emit('render:operations-dashboard:after',{});
  });

  await expect(page.locator('#dv2Today')).toContainText('1 thing needs attention');
  await expect(page.locator('#dv2Attention')).toContainText('saved shipment still in progress');
  await expect(page.locator('#dv2Actions [data-go="history"] small')).toContainText('1 in progress · 1 complete');
  await expect(page.locator('#dv2Actions [data-go="history"] .dv2-action-check.pending')).toHaveText('1');

  await context.close();
});
