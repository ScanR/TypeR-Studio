"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
test("Screentone sampling in document coordinates",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate(async()=>{
    const worker=new Worker("inpaint.js");
    await new Promise((ok,no)=>{worker.onmessage=({data})=>data.ready&&ok();worker.onerror=e=>no(Error(e.message));});
    let id=0;
    window.workerCall=(payload,op)=>new Promise((resolve,reject)=>{
      worker.onmessage=({data})=>{
        if(data.error)reject(Error(data.error));
        else if(data.progress===undefined)resolve(data.result);
      };
      worker.postMessage({id:++id,payload,op,options:{mirror:true}});
    });
    window.toneSource=({pitch,angle,kind,w=192,h=172})=>{
      const c=Math.cos(angle*Math.PI/180)/pitch,s=Math.sin(angle*Math.PI/180)/pitch;
      const frac=v=>v-Math.round(v);
      const left=57,top=23;
      const data=new Uint8ClampedArray(w*h*4);
      const mask=new Uint8Array(w*h),source=new Uint8Array(w*h).fill(1);
      let seed=25;
      const noise=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const X=x+left,Y=y+top,i=y*w+x;
        const dist=Math.hypot(frac(c*X+s*Y+0.12),frac(-s*X+c*Y-0.18));
        let ink=Math.max(0,Math.min(1,0.5+pitch*((kind==="gradient"?0.2+0.0007*x:0.28)-dist)));
        switch(kind){
          case "blank":ink=0.4;break;
          case "stripes":ink=(X+Y)%7<2?1:0;break;
          case "grid":ink=X%8<2||Y%8<2?1:0;break;
          case "noise":ink=noise();break;
          case "split":if(x>w/2)ink=0;break;
          case "line":if(Math.abs(y-h/2-(x-w/2)*0.43)<2.7)ink=1;break;
          case "cross":if(Math.abs(x-w/2)<1.9||Math.abs(y-h/2)<2.9)ink=1;break;
        }
        data.fill(255*(1-ink),4*i,4*i+3);data[4*i+3]=255;
        if(kind==="color")data[4*i+1]*=0.7;
        if(kind==="alpha"&&noise()<0.025)data[4*i+3]=0;
        if((x-w/2)**2+(y-h/2)**2<27**2){mask[i]=1;source[i]=0;}
      }
      return {data,width:w,height:h,left,top,source,mask};
    };
  });
  const samples=[[10,45],[7.35,18],[5,45],[3.33,45],[8,0],[6.8,32],[7,15,"blank"],[7,15,"noise"],
    [7,15,"grid"],[7,15,"stripes"],[9.2,38,"gradient"],[6,17,"line"],[7.25,44,"alpha"]];
  for(const [pitch,angle,kind] of samples)await t.test("Copy "+[pitch,angle,kind].join(" "),async()=>{
    const diff=await app.evaluate(async opts=>{
      const input=toneSource(opts);
      const t=performance.now(),native=await TypeRDesktop.copyScreentone(input);
      const u=performance.now(),ref=await workerCall(input,"copyTone");
      const time=[u-t,performance.now()-u];
      if(!native||!ref)return {time,empty:!ref&&!native,ref:ref?.pitch,native:native?.pitch};
      const longest=(a,b)=>Math.max(...a.map((v,i)=>Math.abs(v-b[i])));
      const delta=Math.max(longest(native.u,ref.u),longest(native.v,ref.v),Math.abs(native.pitch-ref.pitch));
      return {time,delta,profile:longest(native.profile,ref.profile),ref:ref.pitch,native:native.pitch};
    },{pitch,angle,kind});
    if(process.env.VERBOSE) console.log({pitch,angle,...diff});
    assert.ok(diff.empty||(diff.delta<1e-10&&diff.profile<1e-10),JSON.stringify(diff));
    if(!kind)assert.ok(Math.abs(diff.native-pitch)<0.01);
  });
  const fills=[...samples,[7,0,"cross"],[6,45,"line"],[7.25,44,"split"],[5.6,31,"color"],[9.5,20,"line"]];
  for(const [pitch,angle,kind] of fills)await t.test("Fill "+[pitch,angle,kind].join(" "),async()=>{
    const diff=await app.evaluate(async opts=>{
      const input=toneSource(opts);
      for(let i=0;i<input.mask.length;i++)if(input.mask[i])input.data.fill(246,i*4,i*4+3);
      const t=performance.now(),native=await TypeRDesktop.inpaint(input,{mirror:true});
      const u=performance.now(),ref=await workerCall(input);
      const time=[u-t,performance.now()-u];
      const at=ref.findIndex((v,i)=>native[i]!==v);
      return {time,at,count:ref.reduce((r,v,i)=>r+(v!==native[i]),0),
        max:ref.reduce((r,v,i)=>Math.max(r,Math.abs(v-native[i])),0),a:ref[at],b:native[at]};
    },{pitch,angle,kind},120000);
    if(process.env.VERBOSE) console.log({pitch,angle,...diff});
    assert.equal(diff.at,-1,JSON.stringify(diff));
  });
});
