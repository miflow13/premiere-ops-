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
