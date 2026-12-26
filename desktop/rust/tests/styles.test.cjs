"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const paint=require("./retouch-fixture.cjs"),spec=require("./styles-fixture.cjs");
test("Layer styles, with duplicated effects, group offsets and alpha",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const source=fs.readFileSync(path.resolve(__dirname,"../../../web/photoshop.js"),"utf8");
  fs.writeFileSync(path.join(dir,"photoshop.js"),source.replace("    renderGradient,","    renderGradient, buildEffects,"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.waitForFunction(()=>TypeRDesktop.bubbles.distance(Uint8Array.of(1),1,1));
  await app.evaluate(([spec,paint])=>{
    const params=eval("("+spec+")"),image=eval("("+paint+")");
    const PS=TypeRPhotoshop;
    window.compareLayerEffects=([kind,i,w,h,fill])=>{
      const layers=params(kind,i),letters=image(w,h);
      const base=document.createElement("canvas");base.width=w;base.height=h;
      const ctx=base.getContext("2d");ctx.globalAlpha=fill;ctx.drawImage(letters,0,0);
      const run=()=>{
        const r=PS.buildEffects(layers,letters,base,0,0,fill,i%2===1,
          i<3?null:{x:17,y:22,box:{left:-33,top:-51,right:w+68,bottom:h+54}},{x:41,y:27},null);
        if(!r)return;
        return [r,...r.under||[]].map(({canvas,dx,dy,blend})=>{
          const {width:w,height:h}=canvas;
          return {pixels:canvas.getContext("2d").getImageData(0,0,w,h).data,meta:[dx,dy,w,h,blend].join()};
        });
      };
      const native=TypeRDesktop.layerEffects;
      TypeRDesktop.layerEffects=undefined;
      const counts=[];
      let js,rs;
      try{
        js=run();
        TypeRDesktop.layerEffects=(...args)=>{
          const s=native(...args);
          if(!s)throw Error("No acceleration");
          // Compare mask and effect generation on identical native canvases.
          // The Rust compositor has a separate cross-engine test against Electron.
          s.stack=()=>false;
          counts.push("mask");
          for(const method of ["paint","filter","pattern","gradient","finish"]){
            const fn=s[method];s[method]=(...args)=>{
              const result=fn(...args);
              if(result===false)throw Error(method+" was not accelerated");
              counts.push(method);return result;
            };
          }
          return s;
        };
        rs=run();
      }finally{TypeRDesktop.layerEffects=native;}
      if(!js?.length||js.length!==rs.length||!counts.length)return {counts};
      if(counts.length===1 && !(kind==="bevel"&&layers.bevel.size===0))return {noPaint:kind};
      for(let j=0;j<js.length;j++){
        const a=js[j],b=rs[j];
        if(a.meta!==b.meta)return {js:a.meta,rust:b.meta};
        const k=a.pixels.findIndex((v,i)=>v!==b.pixels[i]);
        if(k!==-1){
          const different=a.pixels.reduce((sum,v,i)=>sum+(v!==b.pixels[i]),0);
          const max=a.pixels.reduce((max,v,i)=>Math.max(max,Math.abs(v-b.pixels[i])),0);
          return {j,k,different,max,js:a.pixels[k],rust:b.pixels[k],counts};
        }
      }
      return true;
    };
  },[String(spec),String(paint)]);
  for(const kind of ["dropShadow","outerGlow","innerGlow","innerShadow","bevel","satin",
      "gradientOverlay","patternOverlay","colorOverlay","all"]){
    for(let i=0;i<6;i++){
      const args=[kind,i,[201,348,257,339,25,537][i],[134,158,248,112,347,191][i],[0,.8,.42,1,.97,.18][i]];
      await t.test(args.join(" "),async()=>{
        const r=await app.evaluate(x=>compareLayerEffects(x),args);
        assert.equal(r,true,JSON.stringify(r));
      });
    }
  }
  assert.deepEqual(app.problems,[]);
});
