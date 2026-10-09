const fs=require('node:fs');
const path=require('node:path');

const XLSX_BUNDLE=fs.readFileSync(require.resolve('xlsx/dist/xlsx.full.min.js'),'utf8');
const PIXEL_PNG=Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABgCAYAAACtxXToAAABX0lEQVR4nO2cMQ6CQBAAV+MDbWx8DAWPsbHxh1pp0IZF1HHvZioLQobJEsmhFyEiPbNZcvD+cLx+S+TTXM6n1LVtsyesdPERed9UpenJxnF81+lnDMPw+Dw3CbMTUO3iI5495yYhfQtUufg7Wd90gFYxAC1AYwBagMYAtACNAWgBmh0t8Ammz/4Ry55au58AA9ACNAagBWgMQAvQGIAWoOk+QBOPwmsWbLufAAPQAjQGoAVo0t8Cr4sOreAEZA+s9nI0Ije13U+AAWgBGgPQAjQGoAVoDEAL0HQfoIklMd8Or8AAtACNAWgBGgPQAjQGoAVoDEAL0BiAFqAxAC1AYwBagMYAtACNAWgBmu4DNLEs7i9FV2AAWoDGALQAjQFoARoD0AI0BqAFaAxAC9AYgBagMQAtQJMOUO1fY1nf2QDTPTmrRFiyp2h6W91qu8pG5LbWTd8C2X16/4VqviIQNxGjOUIWhIJxAAAAAElFTkSuQmCC',
  'base64'
);

function json(route,status,payload){
  return route.fulfill({
    status,
    contentType:'application/json',
    headers:{'access-control-allow-origin':'*','cache-control':'no-store'},
    body:JSON.stringify(payload)
  });
}

function productView(product){
  const images=(product.images||[]).map((src,index)=>typeof src==='string'?{id:null,src,name:'',alt:''}:{...src});
  const brand=String(product.brand||'').trim();
  const applianceCategory=String(product.appliance_category||'').trim();
  const attributes=product.attributes||[
    ...(brand?[{name:'Brand',visible:true,variation:false,options:[brand]}]:[]),
    ...(applianceCategory?[{name:'Appliance Type',visible:true,variation:false,options:[applianceCategory]}]:[])
  ];
  return {
    id:product.id,
    name:product.name,
    sku:product.sku,
    status:product.status||'publish',
    permalink:product.permalink||`https://store.test/product/${product.sku.toLowerCase()}`,
    regular_price:String(product.regular_price??''),
    sale_price:String(product.sale_price??''),
    price:String(product.sale_price||product.regular_price||''),
    on_sale:Boolean(product.sale_price),
    stock_status:'instock',
    stock_quantity:product.stock_quantity??1,
    manage_stock:product.manage_stock!==false,
    categories:product.categories||[{id:1,name:'New Appliances',slug:'new-appliances'}],
    condition:product.condition||'new',
    attributes,
    brand,
    appliance_category:applianceCategory,
    description:product.description||'',
    short_description:product.short_description||'',
    overview:product.overview||product.description||'',
    images,
    image:images[0]?.src||'',
    date_created:product.date_created||'2026-09-18T12:00:00',
    date_modified:product.date_modified||'2026-09-18T12:00:00'
  };
}

class MockPremierBackend{
  constructor(){
    this.shipments=new Map();
    this.products=new Map();
    this.deleted=new Set();
    this.revision=0;
    this.productId=1000;
    this.wooCalls=[];
    this.attachCalls=[];
    this.attachImagesError='';
    this.productUpdateCalls=[];
    this.imageImports=[];
    this.imageCounter=0;
    this.shipmentFailuresRemaining=0;
    this.productUpdateFailuresRemaining=0;
    this.productUpdateDelayMs=0;
    this.wooDelayMs=0;
    this.enrichDelayMs=0;
    this.productUpdateTransform=null;
  }

  nextRevision(){
    this.revision+=1;
    return new Date(Date.UTC(2026,8,18,20,0,this.revision)).toISOString();
  }

  shipmentRow(snapshot,savedAt,includeSnapshot=true){
    const models=new Set((snapshot.units||[]).map(unit=>unit.model));
    const complete=Boolean(snapshot.workflow?.completedAt||snapshot.workflow?.syncedAt);
    const row={
      id:snapshot.manifestId,
      shipmentName:snapshot.shipmentName||snapshot.sourceFilename||'Shipment',
      sourceFilename:snapshot.sourceFilename||'',
      importedAt:snapshot.importedAt||snapshot.createdAt||savedAt,
      savedAt,
      status:complete?'Complete':snapshot.status||'In progress',
      units:(snapshot.units||[]).length,
      models:models.size,
      totalMsrp:(snapshot.units||[]).reduce((sum,unit)=>sum+(Number(unit.msrp)||0),0),
      progress:{done:complete?4:0,total:4,label:complete?'Complete':'In progress'}
    };
    if(includeSnapshot)row.snapshot=structuredClone(snapshot);
    return row;
  }

  listShipments(){
    return [...this.shipments.values()]
      .sort((a,b)=>String(b.savedAt).localeCompare(String(a.savedAt)))
      .map(row=>this.shipmentRow(row.snapshot,row.savedAt,false));
  }

  async handle(route){
    const request=route.request();
    const url=new URL(request.url());
    const method=request.method();

    if(url.pathname==='/api/auth'){
      if(method==='DELETE')return json(route,200,{authenticated:false});
      return json(route,200,{configured:true,authenticated:true,user:'Premier Staff'});
    }

    if(url.pathname==='/api/enrich5'||url.pathname==='/api/enrich'){
      const body=JSON.parse(request.postData()||'{}');
      if(this.enrichDelayMs>0)await new Promise(resolve=>setTimeout(resolve,this.enrichDelayMs));
      const model=String(body.model||'WRT518SZFM').toUpperCase();
      return json(route,200,{
        status:'found',
        model,
        title:`Whirlpool ${model} 28 Inch 17.66 Cu. Ft. Top Freezer Refrigerator`,
        description:'A verified exact-model top-freezer refrigerator with flexible storage, bright interior lighting, and practical everyday capacity.',
        about_product:'A verified exact-model top-freezer refrigerator with flexible storage, bright interior lighting, and practical everyday capacity for a busy household.',
        brand:'Whirlpool',
        confidence:'high',
        features:['Adjustable glass shelves','LED interior lighting','Humidity-controlled crispers'],
        specs:{'Total Capacity':'17.66 cu. ft.','Width':'28 in.','Height':'67.4 in.','Depth':'31.6 in.'},
        images:['https://images.test/WRT518SZFM.png'],
        image_candidates:['https://images.test/WRT518SZFM.png'],
        image_url:'https://images.test/WRT518SZFM.png',
        selected_image:'https://images.test/WRT518SZFM.png',
        source_url:`https://manufacturer.test/${model}`,
        detail_sources:[`https://manufacturer.test/${model}`]
      });
    }

    if(url.pathname==='/api/market_price'){
      return json(route,200,{
        status:'found',
        current_price:749,
        sale_price:749,
        regular_price:899,
        source_url:'https://retailer.test/WRT518SZFM',
        source_host:'retailer.test',
        confidence:'high'
      });
    }

    if(url.pathname==='/api/shipments'){
      const id=url.searchParams.get('id')||'';
      if(method==='GET'&&id){
        if(this.deleted.has(id))return json(route,410,{deleted:true,id});
        const current=this.shipments.get(id);
        if(!current)return json(route,404,{error:'Shipment not found'});
        return json(route,200,{configured:true,shipment:this.shipmentRow(current.snapshot,current.savedAt,true)});
      }
      if(method==='GET'){
        return json(route,200,{
          configured:true,
          shipments:this.listShipments(),
          deleted_ids:[...this.deleted]
        });
      }
      if(method==='DELETE'){
        this.shipments.delete(id);
        this.deleted.add(id);
        return json(route,200,{configured:true,deleted:true,id});
      }
      if(method==='POST'){
        if(this.shipmentFailuresRemaining>0){
          this.shipmentFailuresRemaining-=1;
          return json(route,503,{configured:true,error:'Temporary shared storage failure'});
        }
        const body=JSON.parse(request.postData()||'{}');
        const snapshot=structuredClone(body.snapshot||{});
        const manifestId=String(snapshot.manifestId||'');
        if(!manifestId)return json(route,400,{error:'Missing manifest id'});
        const current=this.shipments.get(manifestId);
        if(current?.snapshot?.workflow?.completedAt||current?.snapshot?.workflow?.syncedAt){
          return json(route,200,{
            configured:true,
            saved:true,
            immutable:true,
            shipment:this.shipmentRow(current.snapshot,current.savedAt,true)
          });
        }
        const base=String(body.base_revision||'');
        if(current&&base!==current.savedAt){
          return json(route,409,{
            configured:true,
            conflict:true,
            shipment:this.shipmentRow(current.snapshot,current.savedAt,true)
          });
        }
        const savedAt=this.nextRevision();
        snapshot.savedAt=savedAt;
        this.shipments.set(manifestId,{snapshot,savedAt});
        return json(route,200,{
          configured:true,
          saved:true,
          shipment:this.shipmentRow(snapshot,savedAt,true)
        });
      }
    }

    if(url.pathname==='/api/woo'&&method==='POST'){
      const body=JSON.parse(request.postData()||'{}');
      if(body.action==='repair_categories'){
        return json(route,200,{live:true,action:'repair_categories',checked:this.products.size,managed:0,moved:0,unchanged:0,errors:[],category:{id:1,name:'New Appliances',slug:'new-appliances'}});
      }
      if(body.action==='attach_images'){
        // Mirrors api/woo.py: fill a listing that has no photos, never replace.
        this.attachCalls.push(structuredClone(body));
        const target=[...this.products.values()].find(item=>item.id===Number(body.product_id));
        if(!target)return json(route,404,{error:'Listing not found.'});
        if(this.attachImagesError)return json(route,502,{error:`WooCommerce could not add the photos. ${this.attachImagesError}`});
        if(!body.check_only&&!target.images?.length&&body.images?.length){
          target.images=[...body.images];
          target.date_modified=this.nextRevision();
        }
        const count=target.images?.length||0;
        return json(route,200,{live:true,action:'attach_images',id:target.id,sku:target.sku,pending:false,attached:body.check_only?0:count,image_count:count});
      }
      const sku=String(body.model||'').toUpperCase();
      this.wooCalls.push(structuredClone(body));
      if(this.wooDelayMs>0)await new Promise(resolve=>setTimeout(resolve,this.wooDelayMs));
      const imageUrls=[body.image_url,...(body.images||[])].filter((src,index,all)=>/^https?:\/\//.test(String(src||''))&&all.indexOf(src)===index).slice(0,8);
      let product=this.products.get(sku);
      if(product){
        const pendingImages=product.images?.length?[]:imageUrls;
        // Existing SKU: additive, idempotent restock. Nothing else changes.
        const token=String(body.sync_token||'');
        if(token&&product.sync_token===token){
          return json(route,200,{...productView(product),live:true,action:'already-synced',added_quantity:0,previous_stock_quantity:product.stock_quantity,pending_images:pendingImages});
        }
        const previous=Number(product.stock_quantity)||0;
        product={...product,stock_quantity:previous+(Number(body.quantity)||0),status:product.status==='draft'?'publish':product.status,sync_token:token||product.sync_token||'',date_modified:this.nextRevision()};
        this.products.set(sku,product);
        return json(route,200,{...productView(product),live:true,action:'restocked',previous_stock_quantity:previous,added_quantity:Number(body.quantity)||0,pending_images:pendingImages});
      }
      product={id:++this.productId,sku,date_created:'2026-09-18T12:00:00',sync_token:String(body.sync_token||'')};
      product={
        ...product,
        name:body.title||sku,
        description:body.description||'',
        overview:body.description||'',
        regular_price:body.regular_price??'',
        sale_price:body.sale_price??'',
        status:'publish',
        // Created without photos; the client attaches them with action=attach_images.
        images:[],
        stock_quantity:Number(body.quantity)||1,
        condition:'new',
        brand:String(body.brand||'').trim(),
        appliance_category:String(body.item||body.appliance_category||'').trim(),
        categories:[
          {id:1,name:'New Appliances',slug:'new-appliances'},
          ...(body.brand?[{id:2,name:String(body.brand).trim(),slug:String(body.brand).trim().toLowerCase().replace(/[^a-z0-9]+/g,'-')}]:[]),
          ...((body.item||body.appliance_category)?[{id:3,name:String(body.item||body.appliance_category).trim(),slug:String(body.item||body.appliance_category).trim().toLowerCase().replace(/[^a-z0-9]+/g,'-')}]:[])
        ],
        permalink:`https://store.test/product/${sku.toLowerCase()}`
      };
      this.products.set(sku,product);
      return json(route,200,{...productView(product),live:true,created:true,action:'created',added_quantity:Number(body.quantity)||1,previous_stock_quantity:null,pending_images:imageUrls});
    }

    if(url.pathname==='/api/products'&&method==='GET'){
      const search=String(url.searchParams.get('search')||'').trim().toLowerCase();
      const status=String(url.searchParams.get('status')||'publish').toLowerCase();
      let rows=[...this.products.values()].map(productView);
      if(status!=='any')rows=rows.filter(product=>product.status===status);
      if(search)rows=rows.filter(product=>[product.name,product.sku,...product.categories.map(category=>category.name)].filter(Boolean).join(' ').toLowerCase().includes(search));
      return json(route,200,{
        configured:true,
        writable:true,
        shipment_writable:true,
        products:rows,
        total:rows.length,
        total_pages:1,
        page:1
      });
    }

    if(url.pathname==='/api/product'&&method==='POST'){
      const body=JSON.parse(request.postData()||'{}');
      this.productUpdateCalls.push(structuredClone(body));
      if(this.productUpdateDelayMs>0)await new Promise(resolve=>setTimeout(resolve,this.productUpdateDelayMs));
      if(this.productUpdateFailuresRemaining>0){
        this.productUpdateFailuresRemaining-=1;
        return json(route,503,{error:'Temporary WooCommerce update failure'});
      }
      const product=[...this.products.values()].find(p=>Number(p.id)===Number(body.product_id))||this.products.get(String(body.model||'').toUpperCase());
      if(!product)return json(route,404,{error:'Product not found'});
      if(body.expected_date_modified&&String(body.expected_date_modified)!==productView(product).date_modified){
        return json(route,409,{error:'This listing was changed on another device after you opened it. The newest version is shown; re-enter your change.',conflict:true,product:productView(product)});
      }
      for(const key of ['regular_price','sale_price']){
        if(!Object.hasOwn(body,key))continue;
        const value=String(body[key]??'').trim();
        if(value!==''&&(!Number.isFinite(Number(value))||Number(value)<0))return json(route,400,{error:`${key==='regular_price'?'Regular':'Sale'} price must be blank or a non-negative number.`});
      }
      if(Object.hasOwn(body,'stock_quantity')){
        if(product.manage_stock===false)return json(route,409,{error:'Quantity cannot be changed because WooCommerce stock management is off for this product.'});
        if(!Number.isInteger(body.stock_quantity)||body.stock_quantity<0)return json(route,400,{error:'Quantity must be a non-negative whole number.'});
      }
      if(Array.isArray(body.images)){
        const invalid=body.images.find(image=>{
          const src=String(image?.src||'').trim();
          if(!src)return false;
          try{return !/\.(?:jpe?g|png|webp)$/i.test(new URL(src).pathname);}
          catch{return true;}
        });
        if(invalid)return json(route,400,{error:'WooCommerce 400: Invalid image URL'});
      }
      if(Object.hasOwn(body,'name'))product.name=String(body.name||'').trim();
      if(Object.hasOwn(body,'description')){product.description=String(body.description||'');product.overview=product.description;}
      if(Object.hasOwn(body,'regular_price'))product.regular_price=String(body.regular_price??'');
      if(Object.hasOwn(body,'sale_price'))product.sale_price=String(body.sale_price??'');
      if(Object.hasOwn(body,'stock_quantity'))product.stock_quantity=body.stock_quantity;
      if(Object.hasOwn(body,'brand')||Object.hasOwn(body,'appliance_category')){
        product.condition='new';
        if(Object.hasOwn(body,'brand'))product.brand=String(body.brand||'').trim();
        if(Object.hasOwn(body,'appliance_category'))product.appliance_category=String(body.appliance_category||'').trim();
        product.categories=[
          {id:1,name:'New Appliances',slug:'new-appliances'},
          ...(product.brand?[{id:2,name:product.brand,slug:product.brand.toLowerCase().replace(/[^a-z0-9]+/g,'-')}]:[]),
          ...(product.appliance_category?[{id:3,name:product.appliance_category,slug:product.appliance_category.toLowerCase().replace(/[^a-z0-9]+/g,'-')}]:[])
        ];
        product.attributes=[
          ...(product.brand?[{name:'Brand',visible:true,variation:false,options:[product.brand]}]:[]),
          ...(product.appliance_category?[{name:'Appliance Type',visible:true,variation:false,options:[product.appliance_category]}]:[])
        ];
      }
      if(Array.isArray(body.images))product.images=body.images.map(image=>image.src||image).filter(Boolean);
      if(typeof this.productUpdateTransform==='function')Object.assign(product,this.productUpdateTransform(structuredClone(body),structuredClone(product))||{});
      product.date_modified=this.nextRevision();
      this.products.set(product.sku,product);
      return json(route,200,{live:true,product:productView(product)});
    }

    if(url.pathname==='/api/images'&&method==='POST'){
      const body=JSON.parse(request.postData()||'{}');
      this.imageImports.push(body);
      const imageId=(++this.imageCounter).toString(16).padStart(32,'0');
      return json(route,200,{id:imageId,url:`https://images.test/media/${imageId}.jpg`,content_type:'image/jpeg',bytes:128});
    }
    if(url.pathname==='/api/images'&&method==='DELETE'){
      return json(route,200,{deleted:true,id:url.searchParams.get('id')||''});
    }

    if(url.pathname==='/api/public_inventory'){
      const rows=[...this.products.values()].map(productView);
      return json(route,200,{products:rows,total:rows.length});
    }

    return json(route,200,{ok:true,configured:true,writable:true,shipment_writable:true});
  }
}

async function installMockRoutes(context,backend){
  await context.route('**/xlsx.full.min.js',route=>route.fulfill({
    status:200,
    contentType:'application/javascript',
    headers:{'access-control-allow-origin':'*'},
    body:XLSX_BUNDLE
  }));
  await context.route('**/@imgly/background-removal@1.7.0/+esm',route=>route.fulfill({
    status:200,
    contentType:'application/javascript',
    headers:{'access-control-allow-origin':'*'},
    body:'export async function removeBackground(blob){ return blob; } export default removeBackground;'
  }));
  await context.route('https://images.test/**',route=>route.fulfill({
    status:200,
    contentType:'image/png',
    headers:{'access-control-allow-origin':'*'},
    body:PIXEL_PNG
  }));
  await context.route('https://manufacturer.test/**',route=>route.fulfill({status:200,body:'verified product source'}));
  await context.route('https://retailer.test/**',route=>route.fulfill({status:200,body:'retailer source'}));
  await context.route('**/api/**',route=>backend.handle(route));
}

async function waitForApp(page,{skipStartupSplash=true}={}){
  if(skipStartupSplash){
    await page.addInitScript(key=>{
      try{sessionStorage.setItem(key,'1');}catch{}
    },'premier-ops-startup-seen-v1');
  }
  await page.goto('/');
  await page.waitForFunction(()=>document.body.classList.contains('auth-locked')===false);
  await page.waitForFunction(()=>typeof window.premierRuntime==='object'&&document.getElementById('dashboard'));
  if(skipStartupSplash)await page.waitForFunction(()=>!document.getElementById('premierStartupSplash'));
}

async function startShipmentFromDashboard(page){
  await page.locator('#dv2Actions [data-go="landing"]').click();
  await page.locator('#landing [data-go="upload"]').click();
  await page.locator('#manifestFile').setInputFiles({
    name:'dad-smoke-manifest.csv',
    mimeType:'text/csv',
    buffer:Buffer.from(
      'Brand,Item,Description,Model Number,MSRP,Cost\n'+
      'Whirlpool,Refrigerator,Top freezer refrigerator,WRT518SZFM,899,510\n'
    )
  });
  await page.locator('#processManifest').click();
  await page.waitForSelector('#home.active');
  await page.waitForFunction(()=>state?.enrichment?.WRT518SZFM?.status==='found'&&researchRunning===false);
}

module.exports={MockPremierBackend,installMockRoutes,waitForApp,startShipmentFromDashboard,PIXEL_PNG};
