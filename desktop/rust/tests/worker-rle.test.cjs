"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {layered}=require("./psd-fixture.cjs");

async function compare(){
  const init=async worker=>{
    await new Promise((resolve,reject)=>{
      worker.onerror=e=>reject(Error(e.message));
      worker.onmessage=({data})=>{if(data.ready)resolve();};
    });
    let count=0;
    return buffer=>new Promise((resolve,reject)=>{
      const id=++count;
      worker.onmessage=({data})=>{if(data.id===id)data.error?reject(Error(data.error)):resolve(data);};
      worker.postMessage({id,type:"read",payload:{buffer}},[buffer]);
    });
  };
  const handles=await showOpenFilePicker({multiple:true});
  await TypeRDesktop.rasterReady;
  const native=TypeRDesktop.createPsdWorker(),legacy=new Worker("psd-worker.js"),scalar=new Worker("psd-worker.js");
  try{
    const [rust,web,plain]=await Promise.all([init(native),init(legacy),init(scalar)]);
    const payload=await __typerTestCall("raster",{scalar:true});
    scalar.postMessage({type:"raster",payload});
    const samples=[];
    for(const handle of handles){
      const file=await handle.getFile(),bytes=await file.arrayBuffer();
      const [a,b,c]=await Promise.all([rust(bytes.slice(0)),web(bytes.slice(0)),plain(bytes)]);
      if(a.packedLayers!==c.packedLayers)throw Error(file.name+" scalar route changed");
      const row=a.result.children[0],base=b.result.children[0];
      const check=(first,second)=>{
        if(first?.width!==second?.width||first?.height!==second?.height)throw Error(file.name+" dimensions");
        if(!first)return 0;
        if(first.data.length!==second.data.length)throw Error(file.name+" length");
        for(let i=0;i<first.data.length;i++)
          if(first.data[i]!==second.data[i])throw Error(file.name+" "+i+" "+first.data[i]+" vs "+second.data[i]);
        return first.data.length;
      };
      check(row.imageData,c.result.children[0].imageData);
      samples.push([file.name,check(row.imageData,base.imageData),a.packedLayers||0,check(row.mask?.imageData,base.mask?.imageData)]);
    }
    return samples;
  }finally{native.terminate();legacy.terminate();scalar.terminate();}
}

test("Worker PackBits decode matches ag-psd on mixed channels, odd and narrow stripes, PSD and PSB",
  async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const cases=[];
  for(const big of [false,true])for(const mode of [1,3])for(const alpha of [false,true]){
    cases.push({w:359,h:489,big,mode,alpha});
    cases.push({w:680,h:473,big,mode,alpha,flat:true});
  }
  cases.push({w:257,h:257,compression:id=>id===0?0:1},
    {w:800,h:860,compression:id=>id===0?1:0,big:true},
    {w:1,h:42007,mode:1,big:true},{w:51776,h:5,big:true},
    {w:256,h:128},{w:127,h:300,flat:true,alpha:false});
  const accelerated=cases.length;
  cases.push({w:256,h:127},{w:320,h:300,compression:0},{w:321,h:289,mask:true},
    {w:513,h:210,depth:16,big:true},{w:635,h:190,compression:3});
  const files=cases.map((options,i)=>{
    const file=path.join(work.dir,i+(options.big?".psb":".psd"));
    fs.writeFileSync(file,layered(options));
    return file;
  });
  await app.pick(...files);
  const rows=await app.evaluate(compare,null,60000);
  assert.equal(rows.length,cases.length);
  for(const [file,count,hit,mask]of rows){
    const i=Number.parseInt(file,10),{w,h}=cases[i];
    assert.equal(count,w*h*4,file);
    assert.equal(hit,i<accelerated?1:0,file);
    assert.equal(mask>0,!!cases[i].mask,file);
  }
  t.diagnostic(JSON.stringify({layers:rows.length,accelerated,channels:rows.reduce((n,r)=>n+r[1]+r[3],0)}));
  assert.deepEqual(app.problems,[]);
});
