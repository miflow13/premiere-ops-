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
