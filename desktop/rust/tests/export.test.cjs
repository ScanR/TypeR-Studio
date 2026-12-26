"use strict";
const path=require("node:path");
const test=require("node:test");
const assert=require("node:assert/strict");
// Compare unpremultiplied samples, outside CoreGraphics / ImageDecoder. Its
// RGBA copy may color manage low-alpha indexed colors during playback.
const {PNG,jpegjs}=require(path.resolve(path.dirname(require.resolve("playwright-core/package.json")),"lib/utilsBundle.js"));
const {launch,workspace}=require("./driver.cjs");
test("Repacking the editor's canvas files keeps their original samples and DPI",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await t.test("abort returns the original, even without the native encoder",async()=>{
    assert.deepEqual(await app.evaluate(async()=>{
      const original=await new Promise(r=>TypeRPhotoshop.newCanvas(170,220).toBlob(r));
      const ctrl=new AbortController();
      const p=TypeRPhotoshop.optimizeImage(original,ctrl.signal);ctrl.abort();
      const aborted=await p;
      const native=TypeRDesktop.optimizePng,worker=Worker;
      let fallback;
      try{
        TypeRDesktop.optimizePng=undefined;
        window.Worker=class{constructor(){throw Error("offline");}};
        fallback=await TypeRPhotoshop.optimizeImage(original);
      }finally{window.Worker=worker;TypeRDesktop.optimizePng=native;}
      return [original===aborted,original===fallback];
    }),[true,true]);
  });
  const cases=[
    ...[1,2,4,8].flatMap(d=>[["gray",0,d],["palette",3,d]]),
    ["gray alpha",4,8],["one tint",2,8],["RGBA",6,8],["gradient",2,8],
    ...[1,60,92,100].flatMap(q=>[["JPEG text",null,q],["JPEG color",null,q]])
  ];
  for(const [kind,format,depth] of cases){
    await t.test(kind+" "+depth,async()=>{
      const [original,encoded,saved,resolution,direct,readback]=await app.evaluate(async ([kind,depth])=>{
        const w=513,h=197,ps=TypeRPhotoshop;
        const canvas=ps.newCanvas(w,h);
        const ctx=canvas.getContext("2d");
        const image=ctx.createImageData(w,h);
        let seed=41;
        const rnd=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>24);
        for(let i=0;i<w*h;i++){
          const r=rnd(),g=(r%(1<<depth))*255/((1<<depth)-1);
          const pixel=kind==="gray"?[g,g,g,255]:kind==="palette"?[255,0,0,1+r%Math.min(255,1<<depth)]:
            kind==="gray alpha"?[r,r,r,rnd()]:kind==="one tint"?(i===w*h-1?[1,1,2,255]:[r,r,r,255]):
            kind==="gradient"?[(i%w)>>1,Math.floor(i/w),64,255]:
            kind==="RGBA"?[r,i%256,rnd(),rnd()]:[r,rnd(),rnd(),255];
          image.data.set(pixel,i*4);
        }
        ctx.putImageData(image,0,0);
        const jpeg=kind.startsWith("JPEG");
        if(kind==="JPEG text"){
          ctx.fillStyle="white";ctx.fillRect(0,0,w,h);ctx.fillStyle="black";
          ctx.font="bold 42px sans-serif";ctx.fillText("TypeR Studio",20,92);
        }
        const original=await ps.withResolution(await new Promise(resolve=>canvas.toBlob(resolve,jpeg?"image/jpeg":"image/png",depth/100)),300);
        let encoded;
        if(!jpeg){
          const result=await __typerTestCall("encode/png",{inspect:true},await original.arrayBuffer());
          if(!result)throw Error("PNG input rejected");
          encoded=new Blob([result],{type:original.type});
        }else{
          const worker=new Worker("image-export-worker.js");
          try{
            encoded=await new Promise((resolve,reject)=>{
              worker.onmessage=e=>resolve(e.data);worker.onerror=e=>reject(Error(e.message));
              worker.postMessage(original);
            });
          }finally{worker.terminate();}
        }
        if(!encoded||encoded.type!==original.type)throw Error("Missing encoder for "+kind);
        const b64=blob=>new Promise((resolve,reject)=>{
          const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(",")[1]);
          reader.onerror=reject;reader.readAsDataURL(blob);
        });
        const saved=await ps.optimizeImage(original);
        const direct=await ps.withResolution(await TypeRDesktop.encodeImage(canvas,original.type,depth),300);
        if(!direct || direct.type!==original.type)throw Error("Missing direct encoder");
        return [await b64(original),await b64(encoded),await b64(saved),
          await Promise.all([original,encoded,saved,direct].map(blob=>ps.imageResolution(blob))),
          await b64(direct),!jpeg?await b64(new Blob([ctx.getImageData(0,0,w,h).data])):null];
      },[kind,depth]);
      const [a,b,c]=[original,encoded,saved].map(s=>Buffer.from(s,"base64"));
      const decode=format===null?data=>jpegjs.decode(data,{useTArray:true}):data=>PNG.sync.read(data);
      const left=decode(a),right=decode(b);
      assert.deepEqual(resolution,[300,300,300,300]);
      const directPixels=decode(Buffer.from(direct,"base64"));
      assert.deepEqual([directPixels.width,directPixels.height],[513,197]);
      if(readback){
        const src=Buffer.from(readback,"base64");
        const mismatch=directPixels.data.findIndex((v,i)=>v!==src[i]);
        assert.equal(mismatch,-1,"Direct changed byte "+mismatch+" from "+src[mismatch]+" to "+directPixels.data[mismatch]);
      }
      assert.deepEqual([left.width,left.height,right.width,right.height],[513,197,513,197]);
      if(format!==null)assert.deepEqual([b[24],b[25]],[depth,format]);
      const at=left.data.findIndex((v,i)=>right.data[i]!==v);
      assert.equal(at,-1,"Changed byte "+at+" from "+left.data[at]+" to "+right.data[at]);
      assert.equal(c.length,Math.min(a.length,b.length));
      assert.ok(c.equals(a)||c.equals(b));
      if(kind==="gray")assert.ok(c.length<a.length*.8);
      if(kind==="JPEG text"&&depth===92)assert.ok(c.length<a.length);
    });
  }

});
