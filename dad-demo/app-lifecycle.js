(function(global){
  const registry=new Map();

  function handlers(name){
    if(!registry.has(name))registry.set(name,[]);
    return registry.get(name);
  }

  function on(name,handler,options={}){
    if(typeof handler!=='function')throw new TypeError('PremierHooks handler must be a function');
    const entry={
      handler,
      priority:Number(options.priority)||0,
      once:Boolean(options.once)
    };
    const list=handlers(name);
    list.push(entry);
    list.sort((a,b)=>b.priority-a.priority);
    return ()=>off(name,handler);
  }

  function off(name,handler){
    const list=registry.get(name);
    if(!list)return;
    const next=list.filter(entry=>entry.handler!==handler);
    if(next.length)registry.set(name,next);
    else registry.delete(name);
  }

  function emit(name,payload={}){
    const list=[...(registry.get(name)||[])];
    for(const entry of list){
      try{
        entry.handler(payload);
      }catch(error){
        console.error(`Premier hook "${name}" failed`,error);
      }
      if(entry.once)off(name,entry.handler);
    }
  }

  function pipe(name,value,context={}){
    const list=[...(registry.get(name)||[])];
    let current=value;
    for(const entry of list){
      try{
        const next=entry.handler(current,context);
        if(next!==undefined)current=next;
      }catch(error){
        console.error(`Premier hook "${name}" failed`,error);
      }
      if(entry.once)off(name,entry.handler);
    }
    return current;
  }

  function count(name){
    return (registry.get(name)||[]).length;
  }

  global.PremierHooks={on,off,emit,pipe,count};
})(window);
