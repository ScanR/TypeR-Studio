"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
test("The same layer thumbnail after a full or incremental render",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async large=>{
    const D=TypeRDesktop,PS=TypeRPhotoshop;
    await D.rasterReady;
    // Enable the adapter for this suite even on Chromium.
    const save=D.pixelUndo;
    try{
      D.pixelUndo=true;
      let changes=0,comparisons=0,peak=0,calls=0,bands=0;
      const cases=[[18,23,20,-7,4],[33,27,84,11,-9],[231,227,44,0,0],[271,937,132,71,81],[663,1311,20,-15,2],[1340,1781,28,5,11]];
      if(large)cases.push([2400,3500,56,-121,-30],[3,16380,20,0,-1]);
      let seed=33917;
      const rand=n=>(seed=(Math.imul(seed,1664525)+1013904223)>>>0)%n;
      function read(dst){
        return dst.getContext("2d").getImageData(0,0,dst.width,dst.height).data;
      }
      for(const [w,h,pix,x,y] of cases){
        const source=PS.newCanvas(w,h),ctx=source.getContext("2d",{willReadFrequently:true});
        const data=ctx.createImageData(w,h);
        for(let i=0;i<data.data.length;i++)data.data[i]=rand(393)%256;
        ctx.putImageData(data,0,0);
        const long=Math.max(w,h);
        const make=()=>PS.newCanvas(Math.round(pix*w/long),Math.round(pix*h/long));
        const first=make(),current=make(),check=make();
        const original=ctx.getImageData.bind(ctx);
        let previous;
        ctx.getImageData=function(...args){
          calls++;peak=Math.max(peak,args[2]*args[3]);
          if(previous?.byteLength)throw Error("Thumbnail held the previous band");
          const block=original(...args);
          if(block.data.byteLength>=262144){
            bands++;
            previous=block.data;
          }
          return block;
        };
        if(!D.layerThumb(current,source,x,y,long,pix))return {unsupported:[w,h,x,y]};
        if(previous?.byteLength||data.data.byteLength!==4*w*h)throw Error("Unexpected buffer lifetime");
        if(D.layerThumb(first,source,x+.1,y,long,pix))throw Error("Nonintegral origin not guarded");
        for(let k=0;k<8;k++){
          const left=rand(w),top=rand(h),right=Math.min(w,left+1+rand(173)),bottom=Math.min(h,top+1+rand(151));
          const before=read(current);
          if(k%2)ctx.clearRect(left,top,right-left,bottom-top);
          else{
            ctx.fillStyle="rgba(14,113,218,.77)";
            ctx.fillRect(left,top,right-left,bottom-top);
          }
          D.layerThumb(current,source,x,y,long,pix,{left,top,right,bottom});
          if(!D.layerThumb(check,source,x,y,long,pix))throw Error("No full render");
          const a=read(current),b=read(check);
          const diff=a.findIndex((v,i)=>v!==b[i]);
          if(diff!==-1)return {diff,w,h,k,actual:a[diff],expected:b[diff],x,y,left,top,right,bottom};
          if(a.some((v,i)=>v!==before[i]))changes++;
          comparisons+=a.length;
        }
      }
      return {changes,comparisons,calls,peak,bands};
    }finally{D.pixelUndo=save;}
  },!!process.env.TYPER_LARGE_TESTS,90000);
  t.diagnostic(JSON.stringify(report));
  assert.equal(report.diff,undefined);
  assert.equal(report.unsupported,undefined);
  assert.ok(report.calls>60);
  assert.ok(report.bands>4);
  assert.ok(report.peak<=524288);
  assert.ok(report.changes>24);
  assert.deepEqual(app.problems,[]);
});
