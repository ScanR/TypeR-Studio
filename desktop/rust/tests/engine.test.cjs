"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
test("Native image filters vs shipping worker",async t=>{
  const work=workspace();
  let page;
  t.after(async()=>{try{await page?.close();}finally{work.remove();}});
  page=await launch(work);
  await page.evaluate(()=>{
    let seed=4441;
    const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed>>>24;};
    const image=(w,h)=>{
      const result=new ImageData(w,h),p=result.data;
      for(let i=0;i<p.length;i++){
        p[i]=random();
        if(i%4===3)p[i]=[0,255,255,0,1,random(),127,254][p[i]&7];
      }
      return result;
    };
    const worker=new Worker("studio-worker.js");
    const reference=payload=>new Promise((resolve,reject)=>{
      worker.onmessage=e=>resolve(e.data);
      worker.onerror=e=>reject(Error(e.message));
      worker.postMessage(payload);
    });
    window.compareNative=async(mode,v,dims)=>{
      let bytes=0;
      for(const [w,h] of dims){
        const pixels=image(w,h);
        if(mode==="subject" && w>20) {
          pixels.data.fill(255);
          for(let x=3;x<w-3;x++)for(let y=3;y<h-3;y++){
            if(x===3||x===w-4||y===3||y===h-4)pixels.data.set([0,0,0,255],(y*w+x)*4);
          }
        }
        if(mode==="deform" && v.mesh){
          const pts=Array.from({length:25},(_,i)=>[(i%5)/4,Math.floor(i/5)/4]);
          pts[12]=[0.2,0.6];
          v={map:TypeRDeform.mesh(pts)};
        } else if(mode==="deform" && v.liquid) {
          const map=TypeRDeform.field(w,h);
          TypeRDeform.dab(map,.6,.4,-.23,.1,.51,.44,.7,false);
          v={map};
        }
        for(const mask of [null,image(w,h)]){
          const payload={mode,v,pixels,mask};
          const [ref,rust]=await Promise.all([reference(payload),TypeRDesktop.filter(payload)]);
          if (rust.width!==w || rust.height!==h) throw Error("wrong size");
          for(let i=0;i<ref.data.length;i++) if(ref.data[i]!==rust.data[i]){
            throw Error([mode,w,h,!!mask,"byte",i,ref.data[i],rust.data[i]].join(" "));
          }
          bytes+=ref.data.length;
        }
      }
      return bytes;
    };
  });
  const matrix=[1.05,0.02,-0.05,0.01,.91,.2,.04,.05];
  for(const [mode,v] of [
    ["median",{radius:1}],["median",{radius:32}],["dust",{radius:5,threshold:17}],
    ["sharp",{radius:0.2,threshold:0,strength:500}],["sharp",{radius:1.75,threshold:0,strength:100}],
    ["sharp",{radius:6,threshold:19,strength:121}],["sharp",{radius:100,threshold:50,strength:198}],
    ...["rgb","0","1","2","3"].flatMap(channel=>[false,true].map(inverse=>["channel",{channel,inverse}])),
    ...[0,25,255].map(tolerance=>["subject",{tolerance}]),
    ["deform",{matrix}],["deform",{matrix:Array(8).fill(0)}],["deform",{mesh:true}],["deform",{liquid:true}],
  ]) {
    await t.test(mode+" "+JSON.stringify(v),async()=>{
      const count=await page.evaluate(([mode,v])=>window.compareNative(mode,v,[[1,1],[1,11],[6,1],[17,19],[91,126]]),[mode,v]);
      assert.equal(count,(1+11+6+17*19+91*126)*8);
    });
  }
  await t.test("Noise preserves alpha, transparent pixels, masks and monochrome",async()=>{
    assert.deepEqual(await page.evaluate(async()=>{
      const pixels=new ImageData(512,200),mask=new ImageData(512,200);
      pixels.data.fill(128);
      mask.data.fill(255);
      pixels.data[3]=0;mask.data[7]=0;
      for(const gray of [true,false]){
        const {data}=await TypeRDesktop.filter({mode:"noise",v:{strength:15,gray},pixels,mask});
        if(Array.from(data.slice(0,8)).join()!==Array.from(pixels.data.slice(0,8)).join())return "transparency";
        let sum=0,same=0;
        for(let i=8;i<data.length;i+=4){
          if(data[i+3]!==128||Math.abs(data[i]-128)>39)return "range";
          sum+=data[i]-128;
          if(data[i]===data[i+1] && data[i]===data[i+2])same++;
        }
        if(Math.abs(sum)>60000 || (gray?same!==512*200-2:same>512))return "distribution";
      }
      return true;
    }),true);
  });
  await t.test("Malformed displacement field is rejected without a crash",async()=>{
    await assert.rejects(page.evaluate(()=>TypeRDesktop.filter({mode:"deform",pixels:new ImageData(10,10),
      v:{map:{cols:500,rows:42,dx:new Float32Array(2),dy:new Float32Array(2)}}})),/Invalid displacement/);
  });
});
