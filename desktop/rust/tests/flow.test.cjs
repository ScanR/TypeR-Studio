"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {launch,workspace} = require("./driver.cjs");
const {sample,xmp}=require("./psd-fixture.cjs");

test("Direct chapter previews read only the PSD composite",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate(async()=>{
    const worker=new Worker("flow-worker.js");
    await new Promise((ok,no)=>{worker.onmessage=({data})=>data.ready&&ok();worker.onerror=e=>no(Error(e.message));});
    let id=0;
    window.askFlow=(ask,file,longest)=>new Promise((resolve,reject)=>{
      worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data);
      worker.postMessage({id:++id,ask,file,longest},ask==="composite"?[file]:[]);
    });
  });
  const fixtures=[
    {w:93,h:71,pack:true},{w:151,h:133},{w:135,h:201,mode:1,depth:16},
    {w:475,h:381,depth:16,pack:true,big:true},{w:421,h:523,mode:4,depth:16},
    {w:461,h:981,mode:4,pack:true,big:true},{w:501,h:4113,mode:1,pack:true,big:true},
    {w:4119,h:133,mode:4,pack:true},{w:201,h:6177,mode:3,depth:16,pack:true},
    {w:173,h:6231,depth:8,pack:true},{w:267,h:9131,mode:4,depth:16,big:true},
    {w:169,h:11436,mode:1,depth:16,pack:true,big:true},
  ];
  for (const [i,meta] of fixtures.entries()) await t.test(JSON.stringify(meta),async()=>{
    const file=path.join(work.profile,"test"+i+(meta.big?".psb":".psd"));
    sample(file,meta);
    await app.pick(file);
    const data=await app.evaluate(async()=>{
      const [handle]=await showOpenFilePicker(),file=await handle.getFile(),preview=TypeRDesktop.pagePreview;
      const {size}=await preview("size",handle);
      const {margins}=await preview("margins",handle);
      const expected=(await askFlow("margins",file)).margins;
      const rgba=made=>{
        const {bitmap}=made,c=document.createElement("canvas");
        c.width=bitmap.width;c.height=bitmap.height;
        const ctx=c.getContext("2d",{willReadFrequently:true});
        ctx.drawImage(bitmap,0,0);
        bitmap.close();
        return ctx.getImageData(0,0,c.width,c.height).data;
      };
      const cases=[];
      for (const name of ["reading","picture"]){
        const longest=name==="reading"?1500:169;
        const packet=await preview(name,name==="reading"?null:handle,name==="reading"?file:null,longest);
        if(!(packet instanceof ArrayBuffer))throw Error("Missing native response");
        const a=await askFlow(name,file,longest),b=await askFlow("composite",packet);
        const info=v=>[v.width,v.height,v.bitmap.width,v.bitmap.height,v.tones,v.xmp];
        const src=info(a),out=info(b),x=rgba(a),y=rgba(b);
        const diff=x.findIndex((v,i)=>y[i]!==v);
        cases.push({src,out,diff,first:[x[diff],y[diff]]});
      }
      window.lastRead=file;
      return {size,margins,expected,cases};
    });
    assert.deepEqual(data.size,[meta.w,meta.h]);
    assert.deepEqual(data.margins,data.expected);
    for(const c of data.cases){
      assert.deepEqual(c.out,c.src);
      assert.equal(c.diff,-1,JSON.stringify(c));
    }
    assert.equal(data.cases[0].out[5],xmp.toString());
    fs.truncateSync(file,5);
    assert.equal(await app.evaluate(async()=>{
      try{await TypeRDesktop.pagePreview("reading",null,lastRead,128);return false;}
      catch{return true;}
    }),true);
  });
  await t.test("5 GiB of layers, no snapshot and a full 64-bit seek",{skip:process.platform==="win32"},async()=>{
    const file=path.join(work.profile,"sparse.psb");
    sample(file,{w:113,h:85,big:true,pack:true,layers:5*1024**3+872});
    await app.pick(file);
    const result=await app.evaluate(async()=>{
      const [handle]=await showOpenFilePicker();
      const p=await TypeRDesktop.pagePreview("picture",handle,null,512);
      return [p.byteLength,...new Uint32Array(p,0,6)];
    });
    assert.deepEqual(result,[24+113*85*4,113,85,113,85,1,0]);
  });
  await t.test("Reject merged data disabled by Photoshop",async()=>{
    const file=path.join(work.profile,"no-merged.psd");
    sample(file,{w:78,h:122,hidden:true});
    await app.pick(file);
    assert.equal(await app.evaluate(async()=>{
      const [handle]=await showOpenFilePicker();
      try{await TypeRDesktop.pagePreview("picture",handle,null,120);return false;}
      catch{return true;}
    }),true);
  });
});

test("Reading View reduces large composites without changing pixels, dimensions or XMP",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate(async()=>{
    const worker=new Worker("flow-worker.js");
    await new Promise((ok,no)=>{worker.onmessage=({data})=>data.ready&&ok();worker.onerror=e=>no(Error(e.message));});
    let id=0;
    window.askFlow=(ask,file,longest)=>new Promise((resolve,reject)=>{
      worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data);
      worker.postMessage({id:++id,ask,file,longest},ask==="composite"?[file]:[]);
    });
  });
  for(const [index,meta] of [
    {w:3000,h:171},
    {w:3001,h:271,pack:true,mode:1,depth:16,big:true},
    {w:3002,h:173,pack:true,depth:16},
    {w:3999,h:289,mode:4},
    {w:4096,h:311,mode:4,pack:true},
    {w:6000,h:373,pack:true,big:true},
    {w:3584,h:310,mode:4,pack:true,depth:16},
    {w:6143,h:319,pack:true,big:true,mode:4},
    {w:6103,h:321,mode:1,depth:16},
    {w:6144,h:701,mode:3,pack:true}
  ].entries()){
    const src=path.join(work.dir,"large"+index+(meta.big?".psb":".psd"));
    sample(src,meta);
    await app.pick(src);
    const result=await app.evaluate(async()=>{
      const [handle]=await showOpenFilePicker();
      const worker=await askFlow("reading",await handle.getFile(),1500);
      const old=await TypeRDesktop.pagePreview("reading",handle,null,1500);
      const packet=await TypeRDesktop.pagePreview("reading",handle,null,1500,true);
      const direct=TypeRDesktop.readingImage(packet,true);
      const reduced=packet.byteLength<old.byteLength;
      const fallback=direct?null:await askFlow("composite",packet);
      const w=worker.bitmap.width,h=worker.bitmap.height;
      const canvas=document.createElement("canvas");
      canvas.width=w;canvas.height=h;
      const ctx=canvas.getContext("2d",{willReadFrequently:true});
      const rgba=made=>{
        ctx.clearRect(0,0,w,h);
        if(made.paint)made.paint(ctx);
        else{ctx.drawImage(made.bitmap,0,0);made.bitmap.close();}
        return ctx.getImageData(0,0,w,h).data;
      };
      const made=direct||fallback;
      const size=[made.width,made.height,direct?made.paintWidth:made.bitmap.width,direct?made.paintHeight:made.bitmap.height];
      const a=rgba(worker),b=rgba(made);
      return {same:a.every((v,i)=>b[i]===v),size,
        xmp:made.xmp,expected:[worker.width,worker.height,w,h],reduced,direct:!!direct};
    },null,25000);
    assert.deepEqual(result.size,result.expected);
    assert.equal(result.xmp,xmp.toString());
    assert.equal(result.same,true,JSON.stringify(meta));
    assert.equal(result.direct,true,JSON.stringify(meta));
    const step=Math.max(1,Math.floor(meta.w/2048));
    assert.equal(result.reduced,Math.floor(meta.w/1500/step)===2,JSON.stringify(meta));
  }
  // Cropping an odd row cannot hide a truncated last channel.
  const truncated=path.join(work.dir,"truncated.psd");
  sample(truncated,{w:3001,h:115});
  const data=fs.readFileSync(truncated);
  const bytes=3001*115;
  fs.truncateSync(truncated,data.length-bytes-1);
  await app.pick(truncated);
  assert.equal(await app.evaluate(async()=>{
    const [handle]=await showOpenFilePicker();
    try{await TypeRDesktop.pagePreview("reading",handle,null,1500,true);return false;}
    catch{return true;}
  }),true);
  assert.deepEqual(app.problems,[]);
});
