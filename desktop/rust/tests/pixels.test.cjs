"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("Synchronous layer kernels against the shared renderer",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const source=fs.readFileSync(path.resolve(__dirname,"../../../web/photoshop.js"),"utf8");
  fs.writeFileSync(path.join(dir,"photoshop.js"),source.replace("    renderGradient,","    renderGradient, floodMarks, chamferDistance,"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.waitForFunction(()=>TypeRDesktop.chamfer(new Uint16Array(1),1,1,false));
  await app.evaluate(()=>{
    window.runPixels=([method,options])=>{
      const native=TypeRDesktop[method],ps=TypeRPhotoshop,c=TypeRComposite;
      let seed=8531;
      const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>24);
      const n=257*251;
      let hits=0;
      const compare=(x,y)=>{
        if(x.length!==y.length)throw Error("Size differs");
        const at=x.findIndex((v,i)=>y[i]!==v);
        if(at>=0)throw Error(JSON.stringify({method,options,at,actual:x[at],expected:y[at],
          samples:x.reduce((k,v,i)=>k+(v!==y[i]),0),size:x.length}));
      };
      const a=Uint8ClampedArray.from({length:4*n},random);
      const b=Uint8ClampedArray.from({length:4*n},random);
      for(let i=0;i<256;i++){a.fill(i,i*4,i*4+3);b.fill(255-i,i*4,i*4+3);}
      const run=()=>{
        if(method==="adjustPixels"){
          const p=a.slice();c.adjust(p,options);return [p];
        }
        if(method==="mixPixels"){
          const p=a.slice();
          const limits=options.limits?c.ranges({compositeGrayBlendSource:[0,50,175,252],
            compositeGraphBlendDestinationRange:[1,60,205,255],
            ranges:Array.from({length:3},()=>({sourceRange:[6,19,201,245],destRange:[3,19,232,245]}))}):null;
          c.mix(p,b,options.mode,limits,.77,-118,23,257);
          return [p];
        }
        if(method==="chamfer"){
          const {w,h,free}=options;
          seed=4281;
          const values=Uint16Array.from({length:w*h},()=>random()<30?0:30000);
          ps.chamferDistance(values,w,h,free);
          return [values];
        }
        if(method==="gradientPixels"){
          const {type,gray,method:space,reverse,dither}=options;
          const stops=[{at:0,r:3,g:87,b:184,a:.15},{at:.63,r:255,g:239,b:25,a:1},{at:1,r:13,g:24,b:44,a:.52}];
          const image=ps.renderGradient({stops,reverse,dither,type,method:space,opacity:.83,start:[91,104],end:[213,73]},
            {left:-4.5,top:-17,width:238,height:235},1.09,gray);
          return [image.canvas,image.cover].filter(Boolean).map(canvas=>canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data);
        }
        throw Error(method);
      };
      if(method==="wandPixels"){
        const {w,h,alpha,tolerance,contiguous}=options;
        const x=(w-1)>>1,y=h-1;
        const data=Uint8ClampedArray.from({length:w*h*4},(_,i)=>i%4===3&&random()<90?0:random());
        const start=(y*w+x)*4;
        if(alpha&&tolerance%2===0)data[start+3]=0;
        const similar=i=>{
          if(alpha&&!data[start+3]&&!data[4*i+3])return true;
          for(let k=0;k<(alpha?4:3);k++)if(Math.abs(data[start+k]-data[4*i+k])>tolerance)return false;
          return true;
        };
        const js=ps.floodMarks(w,h,x,y,similar,contiguous);
        const rust=native(data,w,h,x,y,tolerance,contiguous,alpha);
        compare(js.seen,rust.seen);
        for(const k of ["left","top","right","bottom"])if(js[k]!==rust[k])throw Error(k+" "+js[k]+" vs "+rust[k]);
        return true;
      }
      try{
        TypeRDesktop[method]=null;
        const original=run();
        TypeRDesktop[method]=(...args)=>{if(!native(...args))throw Error("Unexpected fallback");hits++;return true;};
        const actual=run();
        if(!hits||original.length!==actual.length)throw Error("Hook not used");
        for(let i=0;i<actual.length;i++)compare(actual[i],original[i]);
        return true;
      }finally{TypeRDesktop[method]=native;}
    };
  });
  const check=(method,opts)=>t.test(method+" "+JSON.stringify(opts),async()=>{
    assert.ok(await app.evaluate(args=>runPixels(args),[method,opts]));
  });
  for(const a of [
    {type:"exposure",exposure:-.2,offset:.06,gamma:1.9},{type:"threshold",level:131},
    {type:"curves",channels:[[{input:0,output:18},{input:124,output:190},{input:237,output:248}]]},
    {type:"levels",channels:[{shadowInput:8,highlightInput:250,midtoneInput:.9,shadowOutput:2,highlightOutput:240}]},
    {type:"posterize",levels:4},{type:"invert"},{type:"brightness/contrast",brightness:24,contrast:68},
    {type:"gradient map",colorStops:[{location:0,color:{r:1,g:12,b:3}},{location:1,color:{r:121,g:232,b:112}}]},
    ...[-180,-55,0,126,180].flatMap(hue=>[true,false].map(colorize=>{
      const spec={hue,saturation:hue<0?-50:hue===180?100:64,lightness:hue<0?-4:35};
      return {type:"hue/saturation",colorize,master:spec,colorization:spec};
    }))
  ])await check("adjustPixels",a);
  for(const mode of ["normal",...await app.evaluate(()=>Object.keys(TypeRComposite.modes))])
    for(const limits of [true,false])await check("mixPixels",{mode,limits});
  for(const type of ["linear","radial","angle","diamond","reflected"])
    for(const method of ["classic","linear","perceptual"])
      for(const gray of [true,false])await check("gradientPixels",{type,method,gray,reverse:method==="linear",dither:method!=="classic"});
  for(const [w,h] of [[1,1],[1,51],[66,1],[313,115]]){
    for(const free of [false,true])await check("chamfer",{w,h,free});
    for(const alpha of [false,true])for(const contiguous of [false,true])
      for(const tolerance of (w*h<100?[200]:[0,6,37,176,229,255]))await check("wandPixels",{w,h,alpha,contiguous,tolerance});
  }

  await t.test("Radial gradients choose the correct stop on both sides of each half step",async()=>{
    const result=await app.evaluate(()=>{
      const ramp=Float32Array.from({length:4100},(_,i)=>i%4===3?1:(i>>2)&255);
      let samples=0;
      const image=new ImageData(1024,1);
      const box={left:0,top:0};
      for(const reverse of [false,true])for(const y of [0,.5,13,71.5,119,256.75]){
        for(const target of [.5,9.5,127.5,373.5,1023.5]){
          for(const d of [0,-1e-12,1e-12]){
            const length=Math.hypot(731.5,y)*1024/(target+d);
            const spec={start:[0,.5-y],end:[length,.5-y],type:"radial",dither:false,reverse};
            if(!TypeRDesktop.gradientPixels(spec,box,1,ramp,image,null))throw Error("Missing kernel");
            for(let x=0;x<1024;x++){
              const t=Math.min(1,Math.hypot(x+.5,y)/Math.sqrt(length*length));
              const n=Math.round((reverse?1-t:t)*1024);
              if((n&255)!==image.data[x*4])throw Error(JSON.stringify({x,y,target,d,n,reverse,found:image.data[x*4]}));
              samples++;
            }
          }
        }
      }
      return samples;
    });
    assert.equal(result,184320);
  });
  assert.deepEqual(app.problems,[]);
});
