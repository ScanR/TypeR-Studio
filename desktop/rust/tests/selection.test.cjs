"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
test("Quick Selection matches the existing editor on windows, bands and fine edges",async t=>{
  const work=workspace(),page=await launch(work);
  t.after(async()=>{try{await page.close();}finally{work.remove();}});
  await page.evaluate(()=>{
    let next=0;
    const rust=TypeRDesktop.createSelectionWorker();
    const reference=new Worker("quick-select-worker.js");
    const request=(worker,type,payload)=>new Promise((resolve,reject)=>{
      const id=++next;
      worker.onerror=e=>reject(Error(e.message));
      worker.onmessage=({data})=>{
        if(data.id!==id)return;
        if(data.error)reject(Error(data.error));
        else resolve(data.result);
      };
      worker.postMessage({id,type,payload});
    });
    const check=async(type,payload)=>{
      const [a,b]=await Promise.all([rust,reference].map(worker=>request(worker,type,payload)));
      if(rust.backend!=="rust")throw Error("Fell back to the web worker");
      if(!a?.mask||!b?.mask){
        if(JSON.stringify(a)!==JSON.stringify(b))throw Error("Unexpected "+type+": "+a+" vs "+b);
        return 0;
      }
      for(const field of ["left","top","width","height","rough"]){
        if(a[field]!==b[field])throw Error(field+" "+a[field]+" vs "+b[field]);
      }
      const i=a.mask.findIndex((v,i)=>v!==b.mask[i]);
      if(i!==-1||a.mask.length!==b.mask.length)throw Error("Mask "+i+" ("+a.mask[i]+" vs "+b.mask[i]+")");
      return a.mask.length;
    };
    window.checkSelection=async([width,height,style])=>{
      const data=new Uint8ClampedArray(width*height*4);
      const key=style+width;
      let seed=34188919;
      const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>24);
      const x0=width/2,y0=height/2,r=Math.min(x0,y0)*.62;
      for(let y=0;y<height;y++)for(let x=0;x<width;x++){
        const d=Math.hypot(x-x0,y-y0);
        const tone=(x%7<3&&y%7<3)?107:224;
        const line=Math.abs(d-r)<3;
        let v=line?0:d>r?248:style==="screen"?tone:207;
        if(style==="noise")v=random();
        if(style==="gradient")v=line?8:Math.round((x+y)/(width+height)*237);
        if(style==="blank")v=255;
        const i=(y*width+x)*4;
        data[i]=v;data[i+1]=style==="noise"?random():v;data[i+2]=style==="noise"?random():v;
        data[i+3]=style==="noise"?random():255;
      }
      const cases=[
        [[x0+.2,y0-.7],1,false,true],
        [[x0+1,y0,x0+1.01,y0+.3,x0+4,y0+3],17,true,true],
        [[x0-r,y0+1,x0+r,y0],22,true,false],
        [[-2,-1,Math.min(width,26),Math.min(14,height)],6,true,true],
        [[width-1,height-1],8,true,true],
        [[-100,-100],2,true,true]
      ];
      let n=0;
      await check("page",{width,height,key,data:data.buffer});
      for(const [coords,size,final,enhance] of cases){
        try{n+=await check("select",{key,size,points:Float32Array.from(coords),final,enhance});}
        catch(error){throw Error(error.message+" on "+JSON.stringify(coords));}
      }
      await check("select",{key:"other",size:5,points:new Float32Array([0,0])});
      await check("clear",null);
      await check("select",{key,size:5,points:new Float32Array([0,0])});
      return n;
    };
  });
  for(const dims of [[1,1,"blank"],[1,852,"gradient"],[293,257,"blank"],[193,157,"noise"],[223,213,"screen"],
    [577,521,"noise"],[721,599,"screen"],[1218,871,"gradient"],[1575,1813,"screen"],[1701,1309,"noise"]]){
    await t.test(dims.join(" "),async()=>{
      assert.ok(await page.evaluate(dims=>checkSelection(dims),dims,65000)>0);
    });
  }
});
