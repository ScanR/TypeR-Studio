"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("Detect Text splits lettering by the surrounding light regions",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const suite=fs.readFileSync(path.resolve(__dirname,"../../../scripts/test-text-areas.js"),"utf8");
  await app.evaluate(src=>{
    const tiles=new Function(src+";return tiles")();
    const ref=TypeRDesktop.textMask;
    window.tiledRegions=opts=>{
      const {cols,rows,kind,r,seed}=opts;
      const {w,h,full,rgba,cores}=tiles(cols,rows);
      let state=seed;
      const rand=()=>((state=Math.imul(state,1664525)+1013904223>>>0)>>>8)/16777216;
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const i=y*w+x;
        if(kind==="dark")rgba.fill(92,i*4,i*4+3);
        if(kind==="gaps"&&rand()<.065)rgba.fill(241,i*4,i*4+3);
        if(kind==="cross"&&(y%6===0||x%8===0))rgba.fill(255,i*4,i*4+3);
        if(kind==="holes"&&rand()<.32)full[i]=0;
        if(kind==="noise"){
          rgba.fill(rand()<.21?120:255,i*4,i*4+3);
          if(rand()<.1)cores[i]=1;
          if(rand()<.08)full[i]=1;
        }
        if(kind==="no-ink")cores[i]=0;
        if(kind==="mix"&&x%31<4)cores[i]=0;
        if(kind==="thin"&&full[i]&&rand()<.43)cores[i]=1;
      }
      const run=()=>TypeRTextMask.textAreas(full,rgba,w,h,r,cores);
      let expected;
      try{
        TypeRDesktop.textMask=null;expected=run();
      }finally{TypeRDesktop.textMask=ref;}
      const actual=ref.process(4,full,w,h,rgba,r,12,cores);
      if(!actual||actual.length!==expected.length)throw Error("Boxes "+expected.length+" vs "+actual?.length);
      for(let i=0;i<actual.length;i++){
        const a=actual[i],b=expected[i];
        for(const k of ["left","top","width","height","count"])if(a[k]!==b[k])throw Error("Area "+i+" field "+k+": "+a[k]+" vs "+b[k]);
        const at=a.data.findIndex((v,j)=>v!==b.data[j]);
        if(at>=0||a.data.length!==b.data.length)throw Error("Area "+i+" mask at "+at);
        if(a.data.reduce((x,v)=>x+v,0)!==a.count)throw Error("Wrong count");
      }
      return actual.length;
    };
  },suite.slice(suite.indexOf("function tiles"),suite.indexOf("for (const [columns")));
  for(const kind of ["white","dark","gaps","cross","holes","noise","no-ink","mix","thin"]){
    for(const [cols,rows,r]of [[3,5,0],[7,10,3],[19,19,4],[32,29,6],[1,31,9]]){
      const o={cols,rows,kind,r,seed:55+r};
      await t.test(JSON.stringify(o),async()=>{
        const count=await app.evaluate(opts=>tiledRegions(opts),o);
        if(kind==="white"&&r>=4)assert.equal(count,cols*rows);
      });
    }
  }
  assert.deepEqual(app.problems,[]);
});
