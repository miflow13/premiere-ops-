const {test,expect}=require('@playwright/test');
const {
  MockPremierBackend,
  installMockRoutes,
  waitForApp,
  startShipmentFromDashboard
}=require('../mock-premier');

async function flushShared(page,reason){
  return await page.evaluate(async reason=>{
    save({reason,shared:false});
    await window.premierRuntime.emitAsync('shipment:flush',{reason,manifestId:state.manifestId});
    return {
      manifestId:state.manifestId,
      revision:state.sharedRevision||'',
      status:state.status||'',
      enrichment:state.enrichment?.WRT518SZFM?.status||''
    };
  },reason);
}

test('two devices cannot regress newer research or reopen a completed shipment',async({browser})=>{
  const backend=new MockPremierBackend();

  const contextA=await browser.newContext();
  const contextB=await browser.newContext();
  await installMockRoutes(contextA,backend);
  await installMockRoutes(contextB,backend);

  const pageA=await contextA.newPage();
  const pageB=await contextB.newPage();

  await waitForApp(pageA);
  await startShipmentFromDashboard(pageA);

  const aInitial=await flushShared(pageA,'device-a-initial');
  expect(aInitial.enrichment).toBe('found');
  expect(backend.shipments.has(aInitial.manifestId)).toBe(true);

  await waitForApp(pageB);
  await pageB.locator('#dv2Actions [data-go="history"]').click();
  await expect(pageB.locator('#manifestHistoryList .mh-card')).toHaveCount(1);
  await pageB.locator('.mh-open').click();
  await expect(pageB.locator('#home')).toHaveClass(/active/);

  const bInitial=await pageB.evaluate(()=>({
    manifestId:state.manifestId,
    revision:state.sharedRevision,
    enrichment:state.enrichment.WRT518SZFM.status
  }));
  expect(bInitial.manifestId).toBe(aInitial.manifestId);
  expect(bInitial.enrichment).toBe('found');

  // Device B becomes stale and thinks research is still running, but does not
  // write yet. Device A then saves a newer valid change.
  await pageB.evaluate(()=>{
    state.enrichment.WRT518SZFM={
      ...state.enrichment.WRT518SZFM,
      status:'searching',
      researchStartedAt:new Date().toISOString()
    };
    save({reason:'device-b-stale-search',shared:false});
  });

  await pageA.evaluate(()=>{
    state.titleOverrides=state.titleOverrides||{};
    state.titleOverrides.WRT518SZFM='Whirlpool WRT518SZFM Refrigerator';
  });
  const aNewer=await flushShared(pageA,'device-a-newer-edit');
  expect(aNewer.revision).not.toBe(bInitial.revision);

  // The stale write must hit a revision conflict. The client merge should keep
  // the server's stable found result rather than reintroducing "searching".
  await pageB.evaluate(async()=>{
    await window.premierRuntime.emitAsync('shipment:flush',{
      reason:'device-b-stale-conflict',
      manifestId:state.manifestId
    });
  });
  await pageB.waitForFunction(()=>state?.enrichment?.WRT518SZFM?.status==='found');
  const afterConflict=await pageB.evaluate(()=>({
    enrichment:state.enrichment.WRT518SZFM.status,
    title:state.titleOverrides?.WRT518SZFM||'',
    revision:state.sharedRevision||''
  }));
  expect(afterConflict.enrichment).toBe('found');
  expect(afterConflict.title).toBe('Whirlpool WRT518SZFM Refrigerator');
  expect(afterConflict.revision).toBe(aNewer.revision);

  // Capture Device B's now-current snapshot before Device A completes. The
  // client may automatically observe completion before we get to the stale
  // write attempt, so keep this explicit stale copy for the regression check.
  const staleSnapshot=await pageB.evaluate(()=>cloneJson(state));

  // Device A closes the shipment. This makes the server record immutable.
  await pageA.evaluate(()=>{
    state.workflow=state.workflow||{};
    const completedAt=new Date().toISOString();
    state.workflow.detailsReviewed=true;
    state.workflow.reviewed=true;
    state.workflow.photosSkipped=true;
    state.workflow.syncedAt=completedAt;
    state.workflow.completedAt=completedAt;
    state.status='Complete';
    state.completedAt=completedAt;
  });
  const aComplete=await flushShared(pageA,'device-a-complete');
  expect(aComplete.status).toBe('Complete');

  // Device B is now stale again and tries to reopen the workflow. The mock
  // server returns the immutable completed snapshot, which the client must
  // adopt instead of overwriting.
  const staleAttempt=await pageB.evaluate(async stale=>{
    stale.workflow=stale.workflow||{};
    stale.workflow.syncedAt=null;
    stale.workflow.completedAt=null;
    stale.status='In progress';
    stale.enrichment.WRT518SZFM={
      ...stale.enrichment.WRT518SZFM,
      status:'searching',
      researchStartedAt:new Date().toISOString()
    };
    const response=await fetch('/api/shipments',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({snapshot:stale,base_revision:stale.sharedRevision||''}),
      cache:'no-store'
    });
    const result=await response.json();
    if(response.ok&&result.immutable&&result.shipment?.snapshot){
      await sharedApplyRemoteSnapshot(result.shipment,{notify:false,preservePhotos:true});
    }
    return {status:response.status,immutable:Boolean(result.immutable)};
  },staleSnapshot);
  expect(staleAttempt.status).toBe(200);
  expect(staleAttempt.immutable).toBe(true);

  await pageB.waitForFunction(()=>state===null);
  await expect(pageB.locator('#history')).toHaveClass(/active/);
  await expect(pageB.locator('#manifestHistoryList .mh-card')).toContainText('Complete');
  await expect(pageB.locator('.mh-open')).toHaveText('View Record');
  await pageB.locator('.mh-open').click();
  await expect(pageB.locator('#history-record')).toHaveClass(/active/);
  await expect(pageB.locator('#historyRecordBody')).toContainText('Manifest record locked');
  expect(await pageB.evaluate(()=>state)).toBeNull();

  const server=backend.shipments.get(aInitial.manifestId).snapshot;
  expect(server.status).toBe('Complete');
  expect(server.workflow.completedAt).toBeTruthy();
  expect(server.enrichment.WRT518SZFM.status).toBe('found');

  await contextA.close();
  await contextB.close();
});

test('stale device completion reaches shared storage before local archival',async({browser})=>{
  const backend=new MockPremierBackend();
  const contextA=await browser.newContext();
  const contextB=await browser.newContext();
  await installMockRoutes(contextA,backend);
  await installMockRoutes(contextB,backend);

  const pageA=await contextA.newPage();
  const pageB=await contextB.newPage();
  await waitForApp(pageA);
  await startShipmentFromDashboard(pageA);

  const initial=await flushShared(pageA,'device-a-initial');
  await waitForApp(pageB);
  await pageB.locator('#dv2Actions [data-go="history"]').click();
  await pageB.locator('.mh-open').click();
  await expect(pageB.locator('#home')).toHaveClass(/active/);

  // Move the server revision forward after Device B has loaded its copy.
  await pageA.evaluate(()=>{
    state.titleOverrides=state.titleOverrides||{};
    state.titleOverrides.WRT518SZFM='Whirlpool WRT518SZFM Refrigerator';
  });
  await flushShared(pageA,'device-a-newer-edit');

  // Device B completes from its stale revision. Completion is monotonic, so
  // the conflict merge must be retried against the latest server revision
  // before the browser clears the active shipment.
  await pageB.evaluate(async()=>{
    const completedAt=new Date().toISOString();
    state.workflow=state.workflow||{};
    state.workflow.completedAt=completedAt;
    state.workflow.completionMode='manual-close';
    state.status='Complete';
    state.completedAt=completedAt;
    save({reason:'device-b-stale-complete',shared:false});
    await window.premierRuntime.emitAsync('shipment:flush',{
      reason:'device-b-stale-complete',
      manifestId:state.manifestId
    });
  });

  await expect.poll(()=>Boolean(backend.shipments.get(initial.manifestId)?.snapshot?.workflow?.completedAt)).toBe(true);
  expect(backend.shipments.get(initial.manifestId)?.snapshot?.status).toBe('Complete');

  await contextA.close();
  await contextB.close();
});

test('offline local edits survive reload and resume shared synchronization',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();

  await waitForApp(page);
  await startShipmentFromDashboard(page);
  const initial=await flushShared(page,'initial-shared-save');

  await page.evaluate(()=>{
    state.titleOverrides=state.titleOverrides||{};
    state.titleOverrides.WRT518SZFM='Offline Whirlpool Refrigerator Edit';
    // Simulate an edit made while the shared request is unavailable. The
    // local snapshot is durable, but no in-memory retry survives a reload.
    save({reason:'offline-title-edit',shared:false});
  });
  expect(backend.shipments.get(initial.manifestId).snapshot.titleOverrides?.WRT518SZFM).not.toBe('Offline Whirlpool Refrigerator Edit');

  await page.reload();
  await page.waitForFunction(()=>document.body.classList.contains('auth-locked')===false);
  await expect.poll(()=>backend.shipments.get(initial.manifestId)?.snapshot?.titleOverrides?.WRT518SZFM).toBe('Offline Whirlpool Refrigerator Edit');

  await context.close();
});

test('failed completion save remains recoverable and retries after reload',async({browser})=>{
  const backend=new MockPremierBackend();
  const context=await browser.newContext();
  await installMockRoutes(context,backend);
  const page=await context.newPage();

  await waitForApp(page);
  await startShipmentFromDashboard(page);
  const initial=await flushShared(page,'initial-shared-save');
  backend.shipmentFailuresRemaining=1;

  const failed=await page.evaluate(async()=>{
    const completedAt=new Date().toISOString();
    state.workflow=state.workflow||{};
    state.workflow.completedAt=completedAt;
    state.workflow.completionMode='manual-close';
    state.status='Complete';
    state.completedAt=completedAt;
    save({reason:'manual-complete',shared:false});
    const results=await window.premierRuntime.emitAsync('shipment:flush',{
      reason:'manual-complete',
      manifestId:state.manifestId
    });
    return {saved:!results.some(result=>result===false),active:Boolean(state?.units?.length)};
  });
  expect(failed).toEqual({saved:false,active:true});
  expect(backend.shipments.get(initial.manifestId).snapshot.workflow?.completedAt).toBeFalsy();

  await page.reload();
  await page.waitForFunction(()=>document.body.classList.contains('auth-locked')===false);
  await expect.poll(()=>Boolean(backend.shipments.get(initial.manifestId)?.snapshot?.workflow?.completedAt)).toBe(true);
  await page.waitForFunction(()=>typeof state!=='undefined'&&state===null);
  await expect(page.locator('#manifestHistoryList')).toContainText('Complete');

  await context.close();
});
