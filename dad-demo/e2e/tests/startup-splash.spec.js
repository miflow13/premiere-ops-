const {test,expect}=require('@playwright/test');
const {MockPremierBackend,installMockRoutes}=require('../mock-premier');

test('Premier Ops startup splash plays once then fades into Dashboard',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext({viewport:{width:1280,height:900}});
  await installMockRoutes(context,backend);
  const page=await context.newPage();

  await page.goto('/');
  await page.waitForFunction(()=>document.body.classList.contains('auth-locked')===false);
  await page.waitForFunction(()=>typeof window.premierRuntime==='object'&&document.getElementById('dashboard'));

  const splash=page.locator('#premierStartupSplash');
  await expect(splash).toBeVisible();
  await expect(splash).toContainText('Premier Appliance Solutions');
  await expect(splash).toContainText('PREMIER');
  await expect(splash).toContainText('OPS');
  await expect(splash).toContainText('Workspace ready');
  await expect(page.locator('#dashboard')).toHaveClass(/active/);

  await page.waitForFunction(()=>!document.getElementById('premierStartupSplash'),null,{timeout:5000});
  await expect(page.locator('#dashboard')).toHaveClass(/active/);
  expect(await page.evaluate(()=>sessionStorage.getItem('premier-ops-startup-seen-v1'))).toBe('1');

  await page.reload();
  await page.waitForFunction(()=>document.body.classList.contains('auth-locked')===false);
  await page.waitForFunction(()=>typeof window.premierRuntime==='object'&&document.getElementById('dashboard'));
  await page.waitForTimeout(250);
  await expect(page.locator('#premierStartupSplash')).toHaveCount(0);
  await expect(page.locator('#dashboard')).toHaveClass(/active/);

  await context.close();
});

test('reduced motion startup uses the short path and still reaches Dashboard',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext({
    viewport:{width:390,height:844},
    reducedMotion:'reduce'
  });
  await installMockRoutes(context,backend);
  const page=await context.newPage();

  await page.goto('/');
  await page.waitForFunction(()=>document.body.classList.contains('auth-locked')===false);
  await page.waitForFunction(()=>document.getElementById('premierStartupSplash'));
  await expect(page.locator('#premierStartupSplash')).toBeVisible();
  await page.waitForFunction(()=>!document.getElementById('premierStartupSplash'),null,{timeout:1800});
  await expect(page.locator('#dashboard')).toHaveClass(/active/);

  await context.close();
});
