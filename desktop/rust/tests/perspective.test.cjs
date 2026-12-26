"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const picture=require("./perspective-fixture.cjs");
test("Perspective analysis, same measured points and same four corners",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.waitForFunction(()=>TypeRDesktop.perspective(new Uint8Array(64),8,8,0)===null);
  await app.evaluate(src=>{window.perspectivePage=eval("("+src+")");},String(picture));
  for(const [kind,w,h,lean=0,grid=0] of [
    ["blank",12,16],["blank",320,240],["one",25,26],["grid",247,182],["parallel",409,235],
    ["upright",201,231],["orthogonal",232,251],["ring",300,300],["sign",543,322,0.12],
    ["text",310,260,Math.PI/2],["text",387,234,-0.42],["comic",543,421,0.04,1],
    ["comic",219,227,0.05],["grid",1260,819,-0.17],["grid",2881,1557,0.57],
    ["tone",193,121],["noise",256,189],["text",720,550,0.3],["text",1941,162,-1.24],
  ]){
    const spec={kind,w,h,lean,grid};
    await t.test(JSON.stringify(spec),async()=>{
      const pairs=await app.evaluate(spec=>{
        const {w,h,lean}=spec;
        const gray=perspectivePage(spec);
        const api=TypeRPerspective,detect=TypeRDesktop.perspective;
        const rect={left:0,top:0,right:w,bottom:h};
        const pairs=[];
        for(const rot of [lean,lean+Math.PI/2]){
          TypeRDesktop.perspective=null;
          const start=performance.now();
          let ref;
          try{ref=api.detect(gray,w,h,{lean:rot});}finally{TypeRDesktop.perspective=detect;}
          const then=performance.now();
          const got=detect(gray,w,h,rot);
          if(got===undefined)throw Error("No acceleration");
          const end=performance.now();
          const project=p=>p&&({found:p.found,corners:api.zoneOn(p,rect,rot),axes:[p.across,p.down]});
          pairs.push({got:project(got),ref:project(ref),native:end-then,js:then-start});
        }
        gray.fill(103);
        if(api.detect(gray,w,h,{lean})!==null)throw Error("Stale perspective after repaint");
        return pairs;
      },spec,60000);
      for(const {got,ref} of pairs){
        assert.deepEqual(got?.found,ref?.found,JSON.stringify(pairs));
        if(!got)continue;
        assert.equal(!!got.corners,!!ref.corners);
        for(let i=0;i<2;++i){
          const a=got.axes[i],b=ref.axes[i];
          // A homogeneous point and its negative denote the same point.
          const err=Math.min(...[-1,1].map(sign=>Math.max(...a.map((v,k)=>Math.abs(v-sign*b[k])))));
          assert.ok(err<1e-6,JSON.stringify({err,got,ref}));
        }
        if(got.corners){
          const a=got.corners.flat(),b=ref.corners.flat();
          assert.ok(a.every((v,i)=>Math.abs(v-b[i])<0.001),JSON.stringify({a,b}));
        }
      }
      t.diagnostic(kind+" "+w+"×"+h+": "+pairs.map(p=>p.js+"/"+p.native).join(", ")+" ms");
    });
  }
});
