const assert=require('node:assert/strict');

global.window=global;
require('../runtime.js');

(async()=>{
  assert.equal(window.premierRuntime.version,1);

  let calls=0;
  const stop=window.premierRuntime.on('route:after',payload=>{
    calls+=1;
    assert.equal(payload.to,'dashboard');
  });
  window.premierRuntime.emit('route:after',{to:'dashboard'});
  assert.equal(calls,1);
  stop();
  window.premierRuntime.emit('route:after',{to:'dashboard'});
  assert.equal(calls,1);

  let onceCalls=0;
  window.premierRuntime.once('app:ready',()=>{onceCalls+=1;});
  window.premierRuntime.emit('app:ready',{screen:'landing'});
  window.premierRuntime.emit('app:ready',{screen:'landing'});
  assert.equal(onceCalls,1);

  const order=[];
  window.premierRuntime.on('shipment:flush',async()=>{
    await Promise.resolve();
    order.push('shared');
    return true;
  });
  window.premierRuntime.on('shipment:flush',()=>{order.push('after');});
  const results=await window.premierRuntime.emitAsync('shipment:flush',{reason:'test'});
  assert.deepEqual(order,['shared','after']);
  assert.deepEqual(results,[true,undefined]);

  window.premierRuntime.aliasRoute('live-prices','inventory-browser');
  window.premierRuntime.aliasRoute('price-manager','live-prices');
  assert.equal(window.premierRuntime.resolveRoute('live-prices'),'inventory-browser');
  assert.equal(window.premierRuntime.resolveRoute('price-manager'),'inventory-browser');
  assert.equal(window.premierRuntime.resolveRoute('dashboard'),'dashboard');

  console.log('Premier runtime smoke test passed');
})().catch(error=>{
  console.error(error);
  process.exitCode=1;
});
