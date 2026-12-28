"use strict";
const {launch,workspace}=require("./driver.cjs");
const assert=require("node:assert/strict"),test=require("node:test");
test("Decoded scan pixels stay identical through CPU layers, masks, resizing and undo",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const D=TypeRDesktop,PS=TypeRPhotoshop;
    await D.rasterReady;
    const hash=async image=>{
      const bytes=image.getContext("2d").getImageData(0,0,image.width,image.height).data;
      return [...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].map(x=>x.toString(16).padStart(2,"0")).join("");
    };
    const prepare=async(alpha)=>{
      const w=1632,h=1808;
      const canvas=document.createElement("canvas");
      canvas.width=w;canvas.height=h;
      const ctx=canvas.getContext("2d",{willReadFrequently:true});
      const pixels=ctx.createImageData(w,h),p=new Uint32Array(pixels.data.buffer);
      for(let i=0;i<p.length;i++){
        const x=i%w,y=i/w|0;
        p[i]=alpha?(x*4439163)^(y*9123565):((x+3*y)%17<6?0xff222222:0xfffdfdfd);
      }
      ctx.putImageData(pixels,0,0);
      const blob=await new Promise(r=>canvas.toBlob(r));
      canvas.width=0;
      return new File([blob],"scan.png",{type:"image/png"});
    };
    const test=async(file,cpu)=>{
      D.cacheScan=cpu?current:null;
      const doc=await PS.ops.openBlob(file,file.name,"new://scan"+(+cpu));
      try{
        const layer=doc.state.layers[0],bitmap=layer.bitmap;
        const read=PS.offCard(bitmap);
        const first=await hash(bitmap);
        const blended=[];
        // Rendering a regular scan must keep accelerated round-off even
        // when a white background is painted into a software export.
        const lower=PS.newCanvas(bitmap.width,bitmap.height),base=lower.getContext("2d");
        base.fillStyle="#a5af67";base.fillRect(0,0,lower.width,lower.height);
        const layers=[{...layer,id:PS.newId(),bitmap:lower,isBackground:true},{...layer,isBackground:false,opacity:.55}];
        PS.ops.setLayers(layers,"Opacity",{activeIds:[layer.id]});
        for(const sw of [false,true]){
          const target=PS.newCanvas(bitmap.width,bitmap.height);
          const ctx=target.getContext("2d",{willReadFrequently:sw});
          PS.paintDoc(doc,ctx);
          blended.push(await hash(target));
          // The lower-level rectangle path is used by shortcuts and the
          // thumbnails when the active patch is very small.
          PS.paintDoc(doc,ctx,{rect:{left:11,top:21,right:89,bottom:112}});
          blended.push(await hash(target));
          target.width=0;
        }
        const backing=PS.newCanvas(bitmap.width,bitmap.height).getContext("2d",{willReadFrequently:true});
        backing.drawImage(lower,0,0);
        if(!D.composeLayer(backing,bitmap,0,0,"source-over",.55))throw Error("No alpha blend");
        blended.push(await hash(backing.canvas));
        lower.width=backing.canvas.width=0;
        const mask=PS.newCanvas(bitmap.width,bitmap.height);
        mask.getContext("2d").drawImage(bitmap,0,0);
        const masked={...layer,mask:{canvas:mask,left:0,top:0,right:mask.width,bottom:mask.height,defaultColor:0}};
        PS.ops.setLayers([masked],"Mask",{activeIds:[masked.id]});
        PS.ops.resizeImage(816,904,300);
        const next=doc.state.layers[0];
        const scaled=await hash(next.bitmap),maskedHash=await hash(next.mask.canvas);
        PS.ops.undo();
        if(first!==await hash(doc.state.layers[0].bitmap))throw Error("Changed source");
        PS.ops.redo();
        if(scaled!==await hash(doc.state.layers[0].bitmap))throw Error("Changed resize");
        return {hashes:[first,scaled,maskedHash],read,blended};
      }finally{PS.ops.closeDoc(doc);}
    };
    const current=D.cacheScan,arrays=[];
    let decodes=0;
    const native=D.readPicture;
    D.readPicture=async(...args)=>{const pixels=await native(...args);if(pixels)decodes++;return pixels;};
    try{
      for(const alpha of [false,true]){
        const source=await prepare(alpha);
        arrays.push([await test(source,false),await test(source,true)]);
      }
    }finally{D.cacheScan=current;D.readPicture=native;}
    return {arrays,decodes,small:PS.offCard(PS.pixelCanvas(170,170)),mac:D.platform==="mac"};
  },null,90000);
  assert.equal(report.decodes,4);
  assert.equal(report.small,false);
  for(const [gpu,cpu]of report.arrays){
    assert.equal(gpu.read,false);assert.equal(cpu.read,report.mac);
    assert.deepEqual(cpu.hashes,gpu.hashes);
    assert.deepEqual(cpu.blended,gpu.blended);
    assert.equal(cpu.hashes[1],cpu.hashes[2]);
    assert.notEqual(cpu.hashes[0],cpu.hashes[1]);
  }
  assert.deepEqual(app.problems,[]);
});
test("An autosaved scan does not become a software brush on reopening",async t=>{
  const work=workspace();
  let app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const inspect=async()=>{
    const PS=TypeRPhotoshop,doc=PS.app.doc;
    const target=PS.newCanvas(doc.width,doc.height);
    const ctx=target.getContext("2d",{willReadFrequently:true});
    PS.paintDoc(doc,ctx);
    const image=ctx.getImageData(0,0,target.width,target.height);
    return {read:PS.offCard(doc.state.layers[1].bitmap),mac:TypeRDesktop.platform==="mac",
      digest:[...new Uint8Array(await crypto.subtle.digest("SHA-256",image.data))]};
  };
  await app.evaluate(()=>{
    const PS=TypeRPhotoshop,w=1050,h=1030;
    const pixels=PS.pixelCanvas(w,h),ctx=pixels.getContext("2d");
    const content=ctx.createImageData(w,h),word=new Uint32Array(content.data.buffer);
    for(let i=0;i<word.length;i++)word[i]=(Math.imul(i,75679319)>>>0);
    ctx.putImageData(content,0,0);
    const scan=PS.newRaster("Scan",{bitmap:pixels,opacity:.55});
    const doc=PS.ops.newDocument({name:"opacity",width:w,height:h,resolution:300,background:"#8ccdb5"});
    PS.ops.setLayers([...doc.state.layers,scan],"Add artwork",{activeIds:[scan.id]});
    TypeRSession.flush();
  });
  await app.waitForFunction(()=>TypeRSession.isKept(TypeRPhotoshop.app.doc));
  const before=await app.evaluate(inspect);
  assert.equal(before.read,before.mac);
  assert.deepEqual(app.problems,[]);
  await app.close({flush:true});
  app=await launch(work);
  assert.deepEqual(await app.evaluate(inspect),before);
  assert.deepEqual(app.problems,[]);
});
test("Large scan bands reproduce the full decoded PNG without an RGBA staging copy",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const D=TypeRDesktop,PS=TypeRPhotoshop;
    await D.rasterReady;
    const cases=[];
    for(const n of [1,2,3,4]){
      const width=1403,height=803,pixels=new Uint8ClampedArray(width*height*4);
      for(let i=0;i<width*height;i++){
        const red=i*101%247;
        pixels[i*4]=red;pixels[i*4+1]=n<3?red:i*11%173;
        pixels[i*4+2]=n<3?red:i*91%141;
        pixels[i*4+3]=n%2?255:i*17%251;
      }
      const raw=await __typerTestCall("encode/canvas",{width,height},pixels);
      const file=new File([raw],"alpha.png",{type:"image/png"});
      const decoded=await D.readPicture(file,{layer:true});
      const canvas=PS.pixelCanvas(width,height),ctx=canvas.getContext("2d");
      const writes=[];
      const put=ctx.putImageData.bind(ctx);
      ctx.putImageData=(p,x,y)=>{writes.push([x,y,p.width,p.height]);put(p,x,y);};
      if(decoded.draw){
        const copy=PS.pixelCanvas(width,height);
        if(!decoded.draw(copy,28)||!decoded.draw(canvas,28))throw Error("Direct copy failed");
        copy.width=0;
        decoded.release();
        decoded.release();
        if(decoded.draw(canvas,28))throw Error("Released packet reused");
        if(!(await file.arrayBuffer()).byteLength)throw Error("Input detached");
      }else ctx.putImageData(decoded.image,0,0);
      if(n!==4&&D.platform==="mac"){
        const long=Math.max(width,height),side=28;
        const tw=Math.max(1,Math.round(side*width/long)),th=Math.max(1,Math.round(side*height/long));
        const get=ctx.getImageData.bind(ctx);let reads=0;
        ctx.getImageData=(...args)=>{reads++;return get(...args);};
        const thumb=()=>{
          const target=PS.newCanvas(tw,th);
          if(!D.layerThumb(target,canvas,0,0,long,side))throw Error("Thumbnail rejected");
          return target.getContext("2d").getImageData(0,0,tw,th).data;
        };
        const before=thumb(),first=reads,after=thumb();
        if((n===2?first===0:first!==0)||reads<=first)throw Error("Unexpected readback "+[n,first,reads]);
        if(!before.every((x,i)=>x===after[i]))throw Error("Thumbnail changed "+n);
        ctx.getImageData=get;
      }
      const output=ctx.getImageData(0,0,width,height).data;
      put(new ImageData(pixels,width,height),0,0);
      const reference=ctx.getImageData(0,0,width,height).data;
      let y=0;
      for(const [x,top,w,h]of writes){
        if(x||y!==top||w!==width||h<=0)throw Error("Discontinuous band");
        if(decoded.draw&&w*h>524288)throw Error("Backing store too large");
        y+=h;
      }
      if(y!==height||!output.every((v,i)=>v===reference[i]))throw Error("Changed samples "+n);
      cases.push([!!decoded.draw,!!decoded.image,writes.length]);
      canvas.width=0;
    }
    return {cases,mac:D.platform==="mac"};
  },null,90000);
  const single=[false,true,1],bands=report.mac?[true,false,3]:single;
  assert.deepEqual(report.cases,[bands,bands,bands,bands]);
  assert.deepEqual(app.problems,[]);
});
