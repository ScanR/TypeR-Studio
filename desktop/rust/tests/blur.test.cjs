"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("Gaussian and motion blur at the boundary, in selections and on transparency",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const source=fs.readFileSync(path.resolve(__dirname,"../../../web/photoshop.js"),"utf8");
  fs.writeFileSync(path.join(dir,"photoshop.js"),source.replace("    renderGradient,","    renderGradient, blurPlane, motionKernel, blurVariance, blurImage, blurOf,"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.waitForFunction(()=>TypeRDesktop.chamfer(new Uint16Array(1),1,1,false));
  await app.evaluate(()=>{
    const native=TypeRDesktop.blurPixels;
    const {blurPlane,motionKernel,blurVariance,blurImage,blurOf}=TypeRPhotoshop;
    window.compareBlur=spec=>{
      const filter=Array.isArray(spec)?motionKernel(...spec):blurVariance(spec);
      let count=0,runs=0;
      const check=(input,run,label)=>{
        const expected=input.slice(),actual=input.slice();
        try{
          TypeRDesktop.blurPixels=null;
          run(expected);
          let called=false;
          TypeRDesktop.blurPixels=(...args)=>{called=native(...args);return called;};
          run(actual);
          if(!called)throw Error("Native path skipped "+label);
        }finally{TypeRDesktop.blurPixels=native;}
        const at=actual.findIndex((v,i)=>!Object.is(v,expected[i]));
        if(at>=0)throw Error(JSON.stringify({spec,label,at,expected:expected[at],actual:actual[at],length:actual.length}));
        count+=actual.length;runs++;
      };
      for(const [w,h] of [[1,1],[1,137],[113,1],[2,3],[7,4],[12,21],[127,181],[257,253]]){
        let s=3275;const byte=()=>((s=Math.imul(s,1664525)+1013904223>>>0)>>>24);
        const n=w*h;
        const alpha=Float32Array.from({length:n},(_,i)=>i<n/4?0:(byte()-121)*1.482);
        for(const clamp of Array.isArray(spec)?[true]:[false,true]){
          check(alpha,a=>typeof filter==="number"?blurPlane(a,w,h,filter,clamp):filter.plane(a,w,h),[w,h,clamp]);
        }
        const rgba=Uint8ClampedArray.from({length:4*n},byte);
        for(let i=0;i<Math.floor(n/3);i++)rgba[4*i+3]=0;
        for(const mode of [0,1,2,3,4,5]){
          const inset=mode>=3&&Math.min(w,h)>5?2:0;
          const out={left:inset,top:inset,right:w-inset,bottom:h-inset};
          const weight=mode>=3?Uint8Array.from({length:(w-2*inset)*(h-2*inset)},byte):null;
          const how=mode>=3?blurOf(filter):filter;
          check(rgba,a=>blurImage(new ImageData(a,w,h),how,out,weight,mode%3===0,mode%3===2),[w,h,mode]);
        }
      }
      return {count,runs};
    };
  });
  const fixtures=[0.2,0.3,0.5,1,1.3,2.7,2.999,3.8,4,17.2,95,1000,
    [0,1],[0,38],[15,4],[30.5,81],[-75,2],[90,13],[89,2000],[180,143],[270,4.5],[45,3],[-45,3],[135.3,120.4]];
  for(const spec of fixtures)await t.test(JSON.stringify(spec),async()=>{
    const result=await app.evaluate(s=>compareBlur(s),spec);
    assert.ok(result.count>2000000 && result.runs>=56);
  });
  assert.deepEqual(app.problems,[]);
});
