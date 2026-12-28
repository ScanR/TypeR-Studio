"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const make=require("./prediction.cjs");
const {launch,workspace}=require("./driver.cjs");
test("Desktop model workers and segmentation masks",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const read=name=>fs.readFileSync(path.resolve(__dirname,"../../../web/"+name+".js"),"utf8");
  const adapter=read("onnx-worker").split("self.initVision = ")[1];
  if(!adapter)throw Error("Missing Wasm adapter");
  const measured=adapter.replace("if (!api.model_segment) return;",
    "if (!api.model_segment) return; self.workingBytes=()=>api.memory.buffer.byteLength;");
  const fixture="self.initVision = "+measured+"\nconst prediction="+make+";\n";
  const worker=read("textmask-worker").replace('importScripts("onnx-worker.js");',fixture);
  fs.writeFileSync(path.join(dir,"textmask-worker.js"),worker+"\nself.onmessage = "+(async({data})=>{
    try{
      self.initVision(data.wasmKernels);
      const native=self.TypeRVision,tag=data.tag;
      if(!native)throw Error("Raster kernel not received");
      const same=(what,a,b)=>{
        if(a===b)return;
        if(!a||!b||typeof a!=="object"||typeof b!=="object")throw Error(what+": "+a+" vs "+b);
        if(ArrayBuffer.isView(a)){
          if(a.length!==b.length)throw Error(what+" length");
          const a8=new Uint8Array(a.buffer,a.byteOffset,a.byteLength),b8=new Uint8Array(b.buffer,b.byteOffset,b.byteLength);
          for(let i=0;i<a8.length;i++)if(a8[i]!==b8[i])throw Error(what+" byte "+i+" "+a8[i]+" vs "+b8[i]);
          return;
        }
        if(Array.isArray(a)&&a.length!==b.length)throw Error(what+" array");
        for(const k of Object.keys(a))same(what+"."+k,a[k],b[k]);
      };
      if(tag==="tensor"){
        const n=data.n,mono=!!data.grey;
        const rgba=new Uint8ClampedArray(n*4),hole=new Uint8Array(n),predicted=new Float32Array(n*3);
        const expected=new Float32Array(n*3),holes=new Float32Array(n);
        const pixels=new Uint8ClampedArray(n*4);
        for(let i=0;i<n;i++){
          hole[i]=i%9===2?255:i%2;
          holes[i]=hole[i]?1:0;
          for(let k=0;k<3;k++){
            const v=rgba[4*i+k]=(i*103+(mono?0:k*34))%256;
            expected[k*n+i]=v/255;
            const y=predicted[k*n+i]=((i*71+k*99)%422-61)/255;
            pixels[4*i+k]=hole[i]?Math.round(y*255):v;
          }
          if(mono&&hole[i]){
            const j=i*4;
            pixels[j]=pixels[j+1]=pixels[j+2]=Math.round(.299*pixels[j]+.587*pixels[j+1]+.114*pixels[j+2]);
          }
          pixels[i*4+3]=255;
        }
        const {grey,rgb,holes:channels}=native.rgb(rgba,hole);
        same("greyscale",grey,mono);same("rgb",rgb,expected);same("holes",channels,holes);
        same("tensor",native.rgb(rgba).rgb,expected);
        same("lama",native.restore(rgba,hole,predicted,mono),pixels);
        // The inference backend may take ownership after another tensor
        // has already been prepared or restored.
        same("rgb after restore",rgb,expected);same("holes after restore",channels,holes);
        structuredClone(null,{transfer:[rgb.buffer,channels.buffer]});
        if(mono&&n===65537){
          const color=rgba.length-2;
          rgba[color]^=1;
          same("last pixel",native.rgb(rgba).grey,false);
          rgba[color]^=1;rgba[0]^=1;
          same("first pixel",native.rgb(rgba).grey,false);
          rgba[0]^=1;
          same("after transfer",native.rgb(rgba,hole).rgb,expected);
        }
        postMessage({n});return;
      }
      if(tag==="stream"){
        const {tile,boxes,proto,threshold}=prediction(32,1,true);
        const {width:w,height:h,inputW,inputH}=tile;
        tile.y=2;
        const dst=new Uint8Array(w*(h+4));
        for(let i=0;i<dst.length;i+=7)dst[i]=23;
        const expected=dst.slice();
        same("no survivors",native.detect(dst,w,tile,boxes,proto,2,1,null),0);
        same("unchanged",expected,dst);
        const ref=blocksOf(boxes,proto,threshold,1,inputW,inputH);
        const hits=paint(expected,w,tile,ref,null);
        same("hits",native.detect(dst,w,tile,boxes,proto,threshold,1,null),hits);
        same("full-width tile",expected,dst);
        const scratch=self.workingBytes(),source=boxes.data.byteLength+proto.data.byteLength;
        postMessage({scratch,source,hits});return;
      }
      if(tag==="crowded"){
        // The two overlapping boxes exceed the working set for streamed
        // projections. No pixel from that attempt may reach the caller.
        const boxes={dims:[1,6,2],data:Float32Array.from([336,624,480,480,672,672,960,960,1,1,1,-1])};
        const proto={dims:[1,1,1024,1024],data:new Float32Array(1024*1024)};
        for(let i=0;i<proto.data.length;i++)proto.data[i]=(i%11)-5;
        const tile={x:1,y:3,width:120,height:120,inputW:960,inputH:960,padX:0,padY:0,sx:8,sy:8};
        const mask=new Uint8Array(127*124).fill(17),target=mask.slice();
        const ref=blocksOf(boxes,proto,.3,1,960,960);
        const hits=paint(target,127,tile,ref,null);
        same("overlap count",native.detect(mask,127,tile,boxes,proto,.3,1,null),hits);
        same("overlap mask",target,mask);
        postMessage({hits});return;
      }
      if(tag==="screen"){
        const w=800,h=1392,rgba=new Uint8ClampedArray(w*h*4);
        for(let y=0;y<h;y++)for(let x=0;x<w;x++){
          const i=(y*w+x)*4;
          const line=y>400&&y<600&&x%80>34&&x%80<45;
          const grey=line?19:(x+y)%2?180:125;
          rgba[i]=rgba[i+1]=rgba[i+2]=grey;rgba[i+3]=255;
        }
        const pages=[];
        for(const {tile,ctx}of inputs(rgba,w,h,true,0)){
          const {inputW:iw,inputH:ih}=tile;
          const page=ctx.getImageData(0,0,iw,ih).data;
          if(tile.detail){
            let black=0,light=0,dark=0;
            for(let i=0;i<page.length;i+=4){
              if(page[i]!==page[i+1]||page[i]!==page[i+2]||page[i+3]!==255)throw Error("Detail colour or alpha");
              if(page[i]<100)black++;
              if(page[i]>175)light++;
              if(page[i]<40)dark++;
            }
            pages.push([ih,black,light,dark,iw*ih]);
          }else pages.push([ih]);
        }
        postMessage({pages});return;
      }
      if(tag==="merge"){
        const blocks=[];
        const tiles=Array.from({length:9},(_,i)=>({detail:i%2===1}));
        for(let i=0;i<803;i++){
          const tile=tiles[i%9],l=i*137%280,t=i*171%97,w=i%5+30,h=i%6+15;
          const score=(i%7)/8;
          const mask=Uint8Array.from({length:w*h},(_,p)=>p%6===i%7?0:1);
          const item={left:l,right:l+w,top:t,bottom:t+h,type:i%4,score,tile,mask,clipped:i%11===4};
          blocks.push(item);
          if(i%3===0)blocks.push({...item,tile:tiles[(i+1)%9],score:.65});
        }
        const expected=mergeBlocks(blocks.slice());
        const found=native.merge(blocks);
        same("merged",expected,found);
        postMessage({kept:found.length});return;
      }
      const {mask,stride,tile,boxes,proto,classes,threshold}=prediction(data.seed,data.classes,data.full);
      const {inputW,inputH}=tile;
      const expected=classes>1?[]:null,result=classes>1?[]:null;
      const ref=blocksOf(boxes,proto,threshold,classes,inputW,inputH);
      const target=mask.slice();
      const hits=paint(target,stride,tile,ref,expected);
      const got=native.detect(mask,stride,tile,boxes,proto,threshold,classes,result);
      same("candidates",hits,got);
      same("blocks",expected,result);
      same("mask",target,mask);
      if(result){
        const online=[];
        const padded=ref.filter(b=>b.w>0&&b.h>0);
        const count=native.paint(tile,padded,online);
        same("online",expected,online);
        same("rows",count,padded.length);
        same("deduplicate",mergeBlocks(expected),native.merge(result));
      }
      postMessage({hits,bytes:result?result.reduce((s,b)=>s+b.mask.length,0):mask.length});
    }catch(error){postMessage({error:error.message+" "+String(error.stack).split("\n")[0]});}
  })+";");
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate(()=>{
    const worker=TypeRDesktop.createVisionWorker("typer");
    window.runTest=params=>new Promise((resolve,reject)=>{
      worker.onerror=e=>reject(Error(e.message));
      worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data);
      worker.postMessage(params);
    });
  });
  const run=args=>app.evaluate(q=>runTest(q),args);
  await t.test("one prototype plane at a time, including a full-width mask with nonzero rows above and below",async()=>{
    const {scratch,source,hits}=await run({tag:"stream"});
    assert.ok(hits>0);
    t.diagnostic(JSON.stringify({scratch,source,hits}));
    assert.ok(scratch<source,"the worker must not retain an entire second prediction");
  });
  await t.test("fall back before overlapping prototypes exhaust the projection budget",async()=>{
    assert.equal((await run({tag:"crowded"})).hits,2);
  });
  await t.test("screened pages keep the contrast pass in a worker",async()=>{
    const {pages}=await run({tag:"screen"});
    assert.equal(pages.length,2);
    const [size,black,light,dark,n]=pages[1];
    t.diagnostic(JSON.stringify({size,black,light,dark,n}));
    assert.equal(pages[0][0],1280);assert.equal(size,864);
    assert.ok(black>500&&light>n*.25&&dark>500);
  });
  await t.test("group masks and prioritise complete detections before fragments",async()=>{
    const {kept}=await run({tag:"merge"});
    assert.ok(kept>1&&kept<800);
  });
  for(const n of [1039,32768,65537,262144])for(const grey of [true,false]){
    await t.test("LaMa and normalized RGB "+n+" grey="+grey,async()=>{
      assert.deepEqual(await run({tag:"tensor",n,grey}),{n});
    });
  }
  let candidates=0,total=0;
  const large=!!process.env.TYPER_LARGE_TESTS;
  for(const classes of [1,4])for(let i=0;i<(large?67:12);i++){
    await t.test((classes===4?"Moji":"SafInk")+" "+i,async()=>{
      const {hits,bytes}=await run({classes,seed:i*71+32,full:i===0});
      assert.ok(hits>0&&bytes>0);
      candidates+=hits;total+=bytes;
    });
  }
  t.diagnostic(JSON.stringify({candidates,total}));
  assert.deepEqual(app.problems,[]);
});
