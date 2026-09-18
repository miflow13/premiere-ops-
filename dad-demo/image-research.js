const PREMIER_IMAGE_RESEARCH_VERSION=1;

function premierNormalizeImageCandidate(candidate){
  if(typeof candidate==='string')return {url:candidate,auto_select:false,reason:'',source_host:'',source_kind:''};
  if(!candidate||typeof candidate!=='object')return null;
  const url=String(candidate.url||candidate.src||'').trim();
  if(!url)return null;
  return {
    ...candidate,
    url,
    auto_select:candidate.auto_select===true,
    reason:String(candidate.reason||''),
    source_host:String(candidate.source_host||''),
    source_kind:String(candidate.source_kind||'')
  };
}

async function premierResearchExactModelImages({model,brand='',item='',description='',hint=''}={}){
  model=String(model||'').trim().toUpperCase();
  if(!model)throw new Error('This item needs a model / SKU before photo search.');

  const response=await fetch('/api/enrich5',{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({
      model,
      brand:String(brand||'').trim(),
      item:String(item||'').trim(),
      description:String(description||'').trim(),
      hint:String(hint||[brand,item,description].filter(Boolean).join(' ')).trim()
    })
  });
  const result=await response.json();
  if(!response.ok||result.error)throw new Error(result.error||`Photo search failed (${response.status})`);

  const seen=new Set(),candidates=[];
  for(const raw of (Array.isArray(result.image_candidates)?result.image_candidates:[])){
    const candidate=premierNormalizeImageCandidate(raw);
    if(!candidate||!/^https?:\/\//i.test(candidate.url)||seen.has(candidate.url))continue;
    seen.add(candidate.url);candidates.push(candidate);
  }
  for(const raw of (Array.isArray(result.images)?result.images:[])){
    const candidate=premierNormalizeImageCandidate(raw);
    if(!candidate||!/^https?:\/\//i.test(candidate.url)||seen.has(candidate.url))continue;
    seen.add(candidate.url);candidates.push(candidate);
  }
  const imageUrl=String(result.image_url||result.image||'').trim();
  if(/^https?:\/\//i.test(imageUrl)&&!seen.has(imageUrl)){
    candidates.unshift({url:imageUrl,auto_select:true,reason:'selected',source_host:'',source_kind:''});
  }

  return {
    model,
    status:result.status||'',
    candidates:candidates.slice(0,10),
    imageUrl:/^https?:\/\//i.test(imageUrl)?imageUrl:'',
    providers:result.research_providers||null,
    sourceUrl:String(result.source_url||'').trim()
  };
}

window.premierResearchExactModelImages=premierResearchExactModelImages;
