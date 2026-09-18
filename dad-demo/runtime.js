const PREMIER_RUNTIME_VERSION=1;

(function(){
  const listeners=new Map();
  const routeAliases=new Map();

  function on(event,handler,{once=false}={}){
    if(typeof handler!=='function')throw new TypeError('Premier runtime handler must be a function');
    const bucket=listeners.get(event)||[];
    const entry={handler,once};
    bucket.push(entry);
    listeners.set(event,bucket);
    return ()=>off(event,handler);
  }

  function once(event,handler){return on(event,handler,{once:true});}

  function off(event,handler){
    const bucket=listeners.get(event);
    if(!bucket)return;
    const next=bucket.filter(entry=>entry.handler!==handler);
    if(next.length)listeners.set(event,next);
    else listeners.delete(event);
  }

  function emit(event,payload={}){
    const bucket=[...(listeners.get(event)||[])];
    for(const entry of bucket){
      try{entry.handler(payload);}
      catch(error){console.error(`Premier runtime hook failed: ${event}`,error);}
      if(entry.once)off(event,entry.handler);
    }
  }

  async function emitAsync(event,payload={}){
    const bucket=[...(listeners.get(event)||[])];
    const results=[];
    for(const entry of bucket){
      try{results.push(await entry.handler(payload));}
      catch(error){
        console.error(`Premier async runtime hook failed: ${event}`,error);
        throw error;
      }finally{
        if(entry.once)off(event,entry.handler);
      }
    }
    return results;
  }

  function check(event,payload={}){
    const bucket=[...(listeners.get(event)||[])];
    for(const entry of bucket){
      try{
        if(entry.handler(payload)===false)return false;
      }catch(error){
        console.error(`Premier runtime guard failed: ${event}`,error);
        return false;
      }finally{
        if(entry.once)off(event,entry.handler);
      }
    }
    return true;
  }

  function pipe(event,value,payload={}){
    const bucket=[...(listeners.get(event)||[])];
    let current=value;
    for(const entry of bucket){
      try{
        const next=entry.handler(current,payload);
        if(next!==undefined)current=next;
      }catch(error){
        console.error(`Premier runtime transform failed: ${event}`,error);
      }finally{
        if(entry.once)off(event,entry.handler);
      }
    }
    return current;
  }

  function aliasRoute(from,to){
    if(!from||!to)return;
    routeAliases.set(String(from),String(to));
  }

  function resolveRoute(route){
    let current=String(route||'landing');
    const seen=new Set();
    while(routeAliases.has(current)&&!seen.has(current)){
      seen.add(current);
      current=routeAliases.get(current);
    }
    return current;
  }

  function listenerCount(event){return (listeners.get(event)||[]).length;}

  window.premierRuntime={
    version:PREMIER_RUNTIME_VERSION,
    on,once,off,emit,emitAsync,check,pipe,aliasRoute,resolveRoute,listenerCount
  };
})();
