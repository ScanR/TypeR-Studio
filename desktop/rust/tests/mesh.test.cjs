"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("Warped text and mesh rasterization with premultiplied samples",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const source=fs.readFileSync(path.resolve(__dirname,"../../../web/photoshop.js"),"utf8");
  fs.writeFileSync(path.join(dir,"photoshop.js"),source.replace("    renderGradient,","    renderGradient, layMesh,"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.waitForFunction(()=>TypeRDesktop.chamfer(new Uint16Array(1),1,1,false));
  for(const kind of ["flat","skew","perspective","cropped","flip","collapsed","fold","waves","empty","thin"]){
    for(const [w,h,cols,rows,sw,sh] of [[47,89,6,7,17,60],[376,291,43,17,600,281],[917,502,11,12,861,738]]){
      const params={kind,w,h,cols,rows,sw,sh};
      await t.test(JSON.stringify(params),async()=>{
        const result=await app.evaluate(({kind,w,h,cols,rows,sw,sh})=>{
          let state=1724;
          const rand=()=>((state=Math.imul(state,1664525)+1013904223>>>0)>>>24);
          const pixels=Uint8ClampedArray.from({length:sw*sh*4},(_,i)=>{
            if(i%4!==3)return rand();
            const p=i>>>2;
            if(kind==="empty"||kind==="thin"&&p%827!==0)return 0;
            return (p&15)<2?255:rand();
          });
          const js=Uint8ClampedArray.from({length:w*h*4},()=>rand()),rust=js.slice();
          const map=i=>{
            const u=i%(cols+1)/cols,v=Math.floor(i/(cols+1))/rows;
            switch(kind){
              case"skew":return [w*(u+v*0.21),h*(v+u*0.19)];
              case"perspective":return [w*u/(1+.2*v-.09*u),h*v/(1+.2*v-.09*u)];
              case"cropped":return [w*(u*1.7-.64),h*(v*1.4-.17)];
              case"flip":return [w*(1-u),h*v];
              case"collapsed":return [w*v,h*v];
              case"fold":return [w*Math.abs(u-.5)*1.99,h*v];
              case"waves":return [w*(u+.04*Math.sin(v*7)),h*(v+.07*Math.cos(u*6))];
              default:return [u*w,v*h];
            }
          };
          const args=[w,h,pixels,sw,sh,i=>map(i)[0],i=>map(i)[1],cols,rows];
          const native=TypeRDesktop.layMesh;
          TypeRDesktop.layMesh=null;
          try{TypeRPhotoshop.layMesh(js,...args);}finally{TypeRDesktop.layMesh=native;}
          if(!native(rust,...args))throw Error("No acceleration");
          const at=js.findIndex((v,i)=>rust[i]!==v);
          return {at,js:js[at],rust:rust[at]};
        },params);
        assert.equal(result.at,-1,JSON.stringify(result));
      });
    }
  }
});
