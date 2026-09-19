const {test,expect}=require('@playwright/test');
const {MockPremierBackend,installMockRoutes,waitForApp}=require('../mock-premier');

test('browser Back/Forward and in-app back button follow Premier route history',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext({viewport:{width:1280,height:900}});
  await installMockRoutes(context,backend);
  const page=await context.newPage();

  await waitForApp(page);
  await page.waitForFunction(()=>history.state?.premierRoute===true);

  await page.evaluate(()=>show('dashboard'));
  await expect(page.locator('#dashboard')).toHaveClass(/active/);

  await page.evaluate(()=>show('history'));
  await expect(page.locator('#history')).toHaveClass(/active/);
  let routeState=await page.evaluate(()=>history.state);
  expect(routeState.premierScreen).toBe('history');
  expect(routeState.premierDepth).toBeGreaterThan(0);

  await page.evaluate(()=>history.back());
  await expect(page.locator('#dashboard')).toHaveClass(/active/);
  routeState=await page.evaluate(()=>history.state);
  expect(routeState.premierScreen).toBe('dashboard');

  await page.evaluate(()=>history.forward());
  await expect(page.locator('#history')).toHaveClass(/active/);
  routeState=await page.evaluate(()=>history.state);
  expect(routeState.premierScreen).toBe('history');

  await page.locator('#historyBack').click();
  await expect(page.locator('#dashboard')).toHaveClass(/active/);
  routeState=await page.evaluate(()=>history.state);
  expect(routeState.premierScreen).toBe('dashboard');

  await context.close();
});

test('repeated rendering of the same screen does not create duplicate history entries',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext({viewport:{width:390,height:844}});
  await installMockRoutes(context,backend);
  const page=await context.newPage();

  await waitForApp(page);
  await page.waitForFunction(()=>history.state?.premierRoute===true);

  await page.evaluate(()=>show('dashboard'));
  const before=await page.evaluate(()=>({length:history.length,depth:history.state.premierDepth}));
  await page.evaluate(()=>show('dashboard'));
  await page.evaluate(()=>show('dashboard'));
  const after=await page.evaluate(()=>({length:history.length,depth:history.state.premierDepth}));

  expect(after.length).toBe(before.length);
  expect(after.depth).toBe(before.depth);

  await context.close();
});

test('inventory uses route history while tab changes remain local view state',async({browser})=>{
  const backend=new MockPremierBackend();
  backend.products.set('HISTORY-1',{id:4101,sku:'HISTORY-1',name:'History Range',description:'Range',overview:'Range',regular_price:'700',sale_price:'600',status:'publish',images:[],stock_quantity:1,categories:[{id:1,name:'New Appliances'}],date_created:new Date().toISOString()});
  const context=await browser.newContext({viewport:{width:1280,height:900}});
  await installMockRoutes(context,backend);
  const page=await context.newPage();

  await waitForApp(page);
  await page.waitForFunction(()=>typeof window.openInventoryBrowser==='function');
  await page.evaluate(()=>show('dashboard'));
  await page.evaluate(()=>window.openInventoryBrowser('all',{refresh:true}));
  await expect(page.locator('#inventory-browser')).toHaveClass(/active/);
  const beforeTabs=await page.evaluate(()=>({length:history.length,depth:history.state.premierDepth}));

  await page.locator('#inventoryBrowserTabs [data-view="new"]').click();
  await page.locator('#inventoryBrowserTabs [data-view="week"]').click();
  const afterTabs=await page.evaluate(()=>({length:history.length,depth:history.state.premierDepth}));
  expect(afterTabs).toEqual(beforeTabs);

  await page.evaluate(()=>history.back());
  await expect(page.locator('#dashboard')).toHaveClass(/active/);
  await page.evaluate(()=>history.forward());
  await expect(page.locator('#inventory-browser')).toHaveClass(/active/);
  expect(await page.evaluate(()=>history.state.premierScreen)).toBe('inventory-browser');

  await page.evaluate(()=>show('history'));
  await page.evaluate(()=>window.openInventoryBrowser('all'));
  await page.locator('#inventoryBrowserBack').click();
  await expect(page.locator('#history')).toHaveClass(/active/);
  await context.close();
});
