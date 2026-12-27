"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {build}=require("./indesign-spreads.cjs");

async function compare(){
  const [handle]=await showOpenFilePicker(),file=await TypeRDesktop.openSource(handle);
  const api=TypeRDesktop,ID=TypeRInDesign;
  const get=api.packageLayout;
  const run=async native=>{
    let indexed=0;
    api.packageLayout=f=>{
      const plan=get(f);
      if(!native)return;
      if(!plan)throw Error("Spread not supported");
      indexed++;
      return plan;
    };
    const t=performance.now(),read=await ID.read(file),model=performance.now();
    const {pages,missing,previewed}=await ID.pages(read,null);
    const end=performance.now();
    const data={links:read.links,embedded:read.embedded,missing,previewed,frames:read.pkg.frames};
    data.pages=[];
    for(const p of pages){
      const layers=[];
      for(const layer of p.layers){
        if(!layer.params)continue;
        layers.push({name:layer.name,visible:layer.visible,spin:layer.spin,
          frame:layer.idml.frame,params:layer.params,stroke:layer.stroke});
      }
      const pic=p.layers[0].bitmap;
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
        pic.getContext("2d").getImageData(0,0,pic.width,pic.height).data)),n=>n.toString(16).padStart(2,"0")).join("");
      data.pages.push({w:p.width,h:p.height,res:p.resolution,fonts:p.fontNames,layers,hash});
    }
    const names=Object.keys(read.pkg.files);
    data.metadata=[...names.sort(),read.model.pages.size,read.model.stories.size];
    return {data,ms:[model-t,end-model],indexed};
  };
  let fast,slow;
  try{fast=await run(true);slow=await run(false);}
  finally{api.packageLayout=get;}
  const diff=[];
  const walk=(x,y,k)=>{
    if(diff.length>=5||x===y)return;
    if(typeof x==="number"&&typeof y==="number"&&Math.abs(x-y)<1e-8)return;
    if(x&&y&&typeof x==="object"&&typeof y==="object"){
      for(const key of new Set([...Object.keys(x),...Object.keys(y)]))walk(x[key],y[key],k+"/"+key);
    }else diff.push([k,String(x).slice(0,160),String(y).slice(0,160)]);
  };
  walk(fast.data,slow.data,"");
  return {diff,native:fast.ms,web:slow.ms,indexed:fast.indexed,count:fast.data.pages.length,embedded:fast.data.embedded,
    missing:fast.data.missing.length,lines:fast.data.pages.map(p=>p.layers.length),
    ranges:fast.data.pages.flatMap(p=>p.layers).reduce((a,l)=>a+l.params.layerText.textStyleRange.length,0)};
}
test("InDesign spreads with inherited styles, vertical pairs and nested graphics",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  for(const options of [
    {art:true,linked:true,spreads:3,columns:7},
    {art:false,linked:false,spreads:5,columns:16},
    {art:false,linked:false,spreads:1,columns:1,stress:process.env.TYPER_LARGE_TESTS?2400:140},
  ])await t.test(JSON.stringify(options),async t=>{
    const f=path.join(work.dir,"Spread-"+options.spreads+".idml");
    fs.writeFileSync(f,build(options));
    await app.pick(f);
    const r=await app.evaluate(compare,undefined,90000);
    t.diagnostic(JSON.stringify(r));
    assert.deepEqual(r.diff,[]);
    assert.equal(r.indexed,1);
    assert.equal(r.count,options.spreads*2);
    assert.equal(r.embedded,options.art?options.spreads:0);
    assert.equal(r.missing,options.linked?options.spreads:0);
    assert.ok(r.lines.every(n=>n===options.columns));
    assert.ok(r.ranges>options.columns*options.spreads*2);
  });
  assert.deepEqual(app.problems,[]);
});
