const {test,expect}=require('@playwright/test');
const {MockPremierBackend,installMockRoutes,waitForApp,PIXEL_PNG}=require('../mock-premier');

function addInventory(backend){
  const recent=new Date().toISOString();
  backend.products.set('NEW-1',{id:3101,sku:'NEW-1',name:'New Refrigerator',overview:'Original overview',description:'Original overview',regular_price:'900',sale_price:'750',status:'publish',images:['https://images.test/new.png'],stock_quantity:2,manage_stock:true,categories:[{id:1,name:'New Appliances'}],date_created:recent});
  backend.products.set('USED-1',{id:3102,sku:'USED-1',name:'Used Washer',overview:'Used overview',description:'Used overview',regular_price:'500',sale_price:'',status:'publish',images:[],stock_quantity:1,manage_stock:true,categories:[{id:2,name:'Used Appliances'}],date_created:recent});
  backend.products.set('DENT-1',{id:3103,sku:'DENT-1',name:'Dent Range',overview:'Dent overview',description:'Dent overview',regular_price:'700',sale_price:'600',status:'publish',images:[],stock_quantity:1,manage_stock:true,categories:[{id:3,name:'Scratch & Dent'}],date_created:'2026-01-01T00:00:00'});
  backend.products.set('DRAFT-1',{id:3104,sku:'DRAFT-1',name:'Draft Dishwasher',overview:'Draft overview',description:'Draft overview',regular_price:'650',sale_price:'',status:'draft',images:[],stock_quantity:4,manage_stock:true,categories:[{id:1,name:'New Appliances'}],date_created:recent});
}

async function openAllInventory(page){
  await page.waitForFunction(()=>typeof window.openInventoryBrowser==='function');
  await page.evaluate(()=>window.openInventoryBrowser('all',{refresh:true}));
  await expect(page.locator('#inventory-browser')).toHaveClass(/active/);
  await expect(page.locator('.ib-card')).not.toHaveCount(0);
}

test('all inventory entry points and stale aliases converge on the canonical screen',async({browser})=>{
  const backend=new MockPremierBackend();addInventory(backend);
  const context=await browser.newContext({viewport:{width:1280,height:900}});
  await installMockRoutes(context,backend);
  const page=await context.newPage();await waitForApp(page);
  await page.waitForFunction(()=>inventoryProducts({status:'publish'}).length===3);

  const entries=[
    ['#dv2Actions [data-inventory-view="all"]','Inventory'],
    ['#dv2Metrics [data-inventory-view="all"]','Inventory'],
    ['#dv2Overview [data-inventory-view="new"]','New Inventory'],
    ['#dv2Overview [data-inventory-view="used"]','Used Inventory'],
    ['#dv2Overview [data-inventory-view="scratch"]','Scratch & Dent'],
    ['#dv2Metrics [data-inventory-view="week"]','Added This Week'],
    ['#diMore [data-inventory-view="all"]','Inventory'],
    ['#dv2MobileNav [data-route="inventory-browser"]','Inventory']
  ];
  for(const [selector,title] of entries){
    await page.evaluate(()=>show('dashboard'));
    await page.locator(selector).first().evaluate(element=>element.click());
    await expect(page.locator('#inventory-browser')).toHaveClass(/active/);
    await expect(page.locator('#inventoryBrowserTitle')).toHaveText(title);
  }

  for(const route of ['live-prices','price-manager']){
    await page.evaluate(value=>show(value),route);
    await expect(page.locator('#inventory-browser')).toHaveClass(/active/);
    await expect(page.locator('#inventoryBrowserTitle')).toHaveText('Inventory');
  }
  await expect(page.locator('#live-prices')).toHaveCount(0);
  await expect(page.getByText('Update Website',{exact:true})).toHaveCount(0);
  await context.close();
});

test('search, category, status filters and inline editor stay on one route',async({browser})=>{
  const backend=new MockPremierBackend();addInventory(backend);
  const context=await browser.newContext({viewport:{width:1280,height:900}});
  await installMockRoutes(context,backend);
  const page=await context.newPage();await waitForApp(page);await openAllInventory(page);

  await expect(page.locator('.ib-card')).toHaveCount(3);
  await page.locator('#inventoryBrowserSearch').fill('washer');
  await expect(page.locator('.ib-card')).toHaveCount(1);
  await expect(page.locator('.ib-card')).toContainText('Used Washer');
  await page.locator('#inventoryBrowserSearch').fill('');
  await page.locator('#inventoryBrowserTabs [data-view="scratch"]').click();
  await expect(page.locator('.ib-card')).toHaveCount(1);
  await expect(page.locator('.ib-card')).toContainText('Dent Range');

  const historyBefore=await page.evaluate(()=>history.length);
  await page.locator('#inventoryBrowserTabs [data-view="all"]').click();
  await page.locator('#inventoryBrowserStatus').selectOption('draft');
  await expect(page.locator('.ib-card')).toHaveCount(1);
  await expect(page.locator('.ib-card')).toContainText('Draft Dishwasher');
  expect(await page.evaluate(()=>history.length)).toBe(historyBefore);

  await page.locator('.ib-edit').click();
  await expect(page.locator('.lpe-editor')).toHaveAttribute('open','');
  expect(await page.evaluate(()=>currentScreen)).toBe('inventory-browser');
  await expect(page.locator('.lpe-save')).toHaveCount(1);
  await context.close();
});

test('one dirty-field update saves copy, prices and quantity and trusts Woo response',async({browser})=>{
  const backend=new MockPremierBackend();addInventory(backend);
  backend.productUpdateTransform=(body)=>({
    name:Object.hasOwn(body,'name')?'Woo normalized title':undefined,
    regular_price:Object.hasOwn(body,'regular_price')?'1000.00':undefined,
    sale_price:Object.hasOwn(body,'sale_price')?'800.00':undefined,
    stock_quantity:Object.hasOwn(body,'stock_quantity')?5:undefined
  });
  backend.productUpdateDelayMs=100;
  const context=await browser.newContext({viewport:{width:1280,height:900}});
  await installMockRoutes(context,backend);
  const page=await context.newPage();await waitForApp(page);await openAllInventory(page);

  const card=page.locator('.ib-card[data-product-id="3101"]');
  await card.locator('.ib-edit').click();
  const editor=card.locator('.lpe-editor');
  await editor.locator('.lpe-title').fill('Draft title');
  await editor.locator('.lpe-description').fill('A revised, safe customer overview.');
  await editor.locator('.lpe-regular').fill('999.99');
  await editor.locator('.lpe-sale').fill('799.99');
  await editor.locator('.lpe-quantity').fill('3');
  await editor.locator('.lpe-brand').fill('Whirlpool');
  await editor.locator('.lpe-appliance-category').fill('Refrigerator');
  await editor.locator('.lpe-save').evaluate(button=>{button.click();button.click();});
  await expect(page.locator('#toast')).toContainText('Listing updated');

  expect(backend.productUpdateCalls).toHaveLength(1);
  expect(backend.productUpdateCalls[0]).toEqual({
    product_id:3101,
    model:'NEW-1',
    expected_date_modified:expect.any(String),
    name:'Draft title',
    description:'A revised, safe customer overview.',
    regular_price:'999.99',
    sale_price:'799.99',
    stock_quantity:3,
    brand:'Whirlpool',
    appliance_category:'Refrigerator'
  });
  expect(backend.products.get('NEW-1').categories.map(category=>category.name)).toEqual([
    'New Appliances',
    'Whirlpool',
    'Refrigerator'
  ]);
  await expect(card).toContainText('Woo normalized title');
  await expect(editor.locator('.lpe-regular')).toHaveValue('1000.00');
  await expect(editor.locator('.lpe-sale')).toHaveValue('800.00');
  await expect(editor.locator('.lpe-quantity')).toHaveValue('5');
  await expect(editor.locator('.lpe-save-status')).toHaveText('Listing updated ✓');
  await expect(editor.locator('.lpe-save')).toHaveText('Listing updated ✓');
  await context.close();
});

test('unified editor researches copy and batches gallery reorder, removal and uploads',async({browser})=>{
  const backend=new MockPremierBackend();addInventory(backend);
  const product=backend.products.get('NEW-1');
  product.images=['https://images.test/a.png','https://images.test/b.png','https://images.test/c.png'];
  const context=await browser.newContext({viewport:{width:1280,height:900}});
  await installMockRoutes(context,backend);
  const page=await context.newPage();await waitForApp(page);await openAllInventory(page);

  const card=page.locator('.ib-card[data-product-id="3101"]');
  await card.locator('.ib-edit').click();
  let editor=card.locator('.lpe-editor');
  await editor.locator('.lpe-photo').nth(2).locator('.lpe-main-photo').click();
  editor=card.locator('.lpe-editor');
  await editor.locator('.lpe-photo').nth(1).locator('.lpe-remove-image').click();
  editor=card.locator('.lpe-editor');
  await editor.locator('.lpe-autofill-description').click();
  await expect(editor.locator('.lpe-description')).toHaveValue(/verified exact-model/);

  await editor.locator('.lpe-photo-input[data-mode="original"]').setInputFiles({name:'new-range.png',mimeType:'image/png',buffer:PIXEL_PNG});
  await expect(card.locator('.lpe-save-status')).toContainText('Photo added');
  // Background removal was taken out: there is one way to add a photo.
  await expect(card.locator('.lpe-photo-input')).toHaveCount(1);
  await expect(card.locator('.lpe-editor')).not.toContainText(/remove background|showroom/i);
  await card.locator('.lpe-photo-input[data-mode="original"]').setInputFiles({name:'new-range-side.png',mimeType:'image/png',buffer:PIXEL_PNG});
  await expect(card.locator('.lpe-save-status')).toContainText('Photo added');
  await card.locator('.lpe-save').click();
  await expect(page.locator('#toast')).toContainText('Listing updated');

  expect(backend.imageImports).toHaveLength(2);
  expect(backend.productUpdateCalls).toHaveLength(1);
  const update=backend.productUpdateCalls[0];
  expect(Object.keys(update).sort()).toEqual(['description','expected_date_modified','images','model','product_id']);
  expect(update.images).toHaveLength(4);
  expect(update.images[0].src).toBe('https://images.test/c.png');
  expect(update.images[1].src).toBe('https://images.test/b.png');
  expect(update.description).toContain('verified exact-model');
  await context.close();
});

test('quantity validation, stock-management guard, failure retry and dirty payloads are safe',async({browser})=>{
  const backend=new MockPremierBackend();addInventory(backend);
  backend.products.set('NO-STOCK',{id:3105,sku:'NO-STOCK',name:'Externally Managed Oven',overview:'Overview',description:'Overview',regular_price:'800',sale_price:'',status:'publish',images:[],stock_quantity:null,manage_stock:false,categories:[{id:1,name:'New Appliances'}]});
  const context=await browser.newContext({viewport:{width:1280,height:900}});
  await installMockRoutes(context,backend);
  const page=await context.newPage();await waitForApp(page);await openAllInventory(page);

  const card=page.locator('.ib-card[data-product-id="3101"]');
  await card.locator('.ib-edit').click();
  const editor=card.locator('.lpe-editor');
  for(const invalid of ['', 'abc', '1.5', '-1']){
    await editor.locator('.lpe-quantity').fill(invalid);
    await editor.locator('.lpe-save').click();
    await expect(editor.locator('.lpe-save-status')).toContainText('whole-number quantity');
  }
  expect(backend.productUpdateCalls).toHaveLength(0);

  backend.productUpdateFailuresRemaining=1;
  await editor.locator('.lpe-quantity').fill('0');
  await editor.locator('.lpe-save').click();
  await expect(editor.locator('.lpe-save-status')).toContainText('Temporary WooCommerce update failure');
  await expect(editor).toHaveAttribute('open','');
  await expect(editor.locator('.lpe-quantity')).toHaveValue('0');
  await editor.locator('.lpe-save').click();
  await expect(page.locator('#toast')).toContainText('Listing updated');
  expect(backend.productUpdateCalls).toHaveLength(2);
  expect(backend.productUpdateCalls[1]).toEqual({product_id:3101,model:'NEW-1',expected_date_modified:expect.any(String),stock_quantity:0});

  await page.reload();await waitForApp(page);await openAllInventory(page);
  const persisted=page.locator('.ib-card[data-product-id="3101"]');
  await expect(persisted).toContainText('0 in stock');
  await persisted.locator('.ib-edit').click();
  await expect(persisted.locator('.lpe-quantity')).toHaveValue('0');

  const noStock=page.locator('.ib-card[data-product-id="3105"]');
  await noStock.locator('.ib-edit').click();
  await expect(noStock.locator('.lpe-quantity')).toBeDisabled();
  await expect(noStock.locator('.lpe-stock-note')).toContainText('stock management is off');
  const direct=await page.evaluate(async()=>{
    const response=await fetch('/api/product',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({product_id:3105,stock_quantity:2})});
    return {status:response.status,body:await response.json()};
  });
  expect(direct.status).toBe(409);
  expect(direct.body.error).toContain('stock management is off');
  await context.close();
});

test('closed listing editors are only built when opened',async({browser})=>{
  const backend=new MockPremierBackend();
  for(const [index,sku] of ['LAZY-1','LAZY-2','LAZY-3'].entries()){
    backend.products.set(sku,{id:3201+index,sku,name:`Lazy Range ${index+1}`,overview:'Overview',description:'Overview',regular_price:'900',sale_price:'750',status:'publish',images:[`https://images.test/${sku}-main.png`,`https://images.test/${sku}-gallery.png`],stock_quantity:1,manage_stock:true,categories:[{id:1,name:'New Appliances'}]});
  }
  const context=await browser.newContext({viewport:{width:1280,height:900}});
  await installMockRoutes(context,backend);
  const page=await context.newPage();
  const galleryRequests=[];
  page.on('request',request=>{if(/-gallery\.png$/.test(request.url()))galleryRequests.push(request.url());});
  await waitForApp(page);await openAllInventory(page);
  await expect(page.locator('.ib-card')).toHaveCount(3);
  await page.waitForTimeout(500);

  // Folded editors carry only their summary: no form, no draft, no photos.
  await expect(page.locator('.lpe-editor')).toHaveCount(3);
  await expect(page.locator('.lpe-body')).toHaveCount(0);
  await expect(page.locator('.lpe-photo img')).toHaveCount(0);
  expect(galleryRequests).toEqual([]);
  expect(await page.evaluate(()=>lpeDrafts.size)).toBe(0);

  const card=page.locator('.ib-card[data-product-id="3202"]');
  await card.locator('.lpe-editor > summary').click();
  await expect(card.locator('.lpe-editor')).toHaveAttribute('open','');
  await expect(card.locator('.lpe-title')).toHaveValue('Lazy Range 2');
  await expect(card.locator('.lpe-photo img')).toHaveCount(2);
  await expect(page.locator('.lpe-body')).toHaveCount(1);
  // Keyboard and screen-reader users stay on the summary they activated.
  expect(await page.evaluate(()=>document.activeElement?.closest('.ib-card')?.dataset.productId)).toBe('3202');

  // Unsaved typing survives closing and reopening the editor.
  await card.locator('.lpe-title').fill('Typed but not saved');
  await card.locator('.lpe-editor > summary').click();
  await expect(card.locator('.lpe-editor')).not.toHaveAttribute('open','');
  await page.evaluate(()=>renderInventoryBrowser());
  await expect(card.locator('.lpe-body')).toHaveCount(0);
  await card.locator('.lpe-editor > summary').click();
  await expect(card.locator('.lpe-title')).toHaveValue('Typed but not saved');
  await context.close();
});
