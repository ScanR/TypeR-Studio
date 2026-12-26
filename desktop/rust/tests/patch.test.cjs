"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
test("Native Patch Tool matches the editor's membrane solver",async t=>{
  const work=workspace(),page=await launch(work);
  t.after(async()=>{try{await page.close();}finally{work.remove();}});
  await page.evaluate(()=>{
    let seed=781034;
    const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed>>>24;};
    window.checkPatch=async([width,height,shape,mode,alpha,diffusion])=>{
      const n=width*height;
      const source=new Uint8ClampedArray(n*4),target=new Uint8ClampedArray(n*4);
      const mask=new Uint8Array(n);
      for(let i=0;i<n;i++){
        const x=i%width,y=Math.floor(i/width);
        for(let c=0;c<4;c++){
          source[4*i+c]=!alpha&&c===3?255:random();
          target[4*i+c]=!alpha&&c===3?255:random();
        }
        const ring=Math.hypot(x-width*.46,y-height*.62)/Math.min(width,height);
        mask[i]=shape==="full"?255:shape==="rng"?random()%3?random():0:
          shape==="ring"?ring<.36&&ring>.12?255:0:
          shape==="column"?x===width>>1&&y>0?255:0:shape==="edge"?x<width*.82&&y<height*.6?254:0:0;
      }
      const payload={width,height,mask,source,target,mode,diffusion};
      let progress=0;
      const native=await TypeRDesktop.patchBlend(payload,v=>progress=v);
      if(!native)throw Error("Fell back to the worker");
      const original=TypeRPatchBlend.blend(payload);
      if(native.length!==original.length)throw Error("Length");
      const mismatch=original.findIndex((v,i)=>native[i]!==v);
      if(mismatch!==-1)throw Error("Byte "+mismatch+" was "+original[mismatch]+", got "+native[mismatch]);
      return [native.length,progress];
    };
  });
  for(const [w,h,shape] of [[1,1,"full"],[1,77,"column"],[17,20,"empty"],[25,21,"rng"],[25,21,"full"],[195,129,"ring"],[150,117,"edge"],[201,201,"rng"],[89,1211,"column"],[511,512,"ring"]]){
    for(const mode of ["normal","transparent"]){
      for(const alpha of [false,true]){
        const diff=alpha?(mode==="transparent"?7:1):(mode==="transparent"?4:6);
        const data=[w,h,shape,mode,alpha,diff];
        await t.test(data.join(" "),async()=>{
          const [length,progress]=await page.evaluate(opts=>checkPatch(opts),data,60000);
          assert.equal(length,w*h*4);
          if(w>400)assert.ok(progress>0);
        });
      }
    }
  }
});
