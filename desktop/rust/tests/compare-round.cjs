"use strict";
// Compare the public editor operations in two isolated applications. Both
// premultiplied colours and coverage count, including subpixel endpoints.
const assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
const {start}=require("./reference.cjs");
const render=require("./round-brush.cjs");
const specs=["dot","straight","flat","vertical","line","wave","loop","step","edge"].flatMap(kind=>[
  ...[[1,100],[3,100],[4.5,100],[13,100],[24,100],[81,100],[56,65],[40,0],[7,85],[1,1],[9,0],[21,47]].map(([size,hardness])=>({kind,size,hardness})),
  ...[{size:25,hardness:100,opacity:.57,erase:true},{size:25,hardness:100,opacity:.57,clip:"rect"},
     {size:25,hardness:65,opacity:.31,clip:"fence"},{size:25,hardness:65,opacity:.31,ground:"mixed",color:true},
     {size:45,hardness:100,ground:"mixed",color:true}].map(s=>({kind,...s}))
]);
const evaluate=(a,b)=>{
  const left=Buffer.from(a,"base64"),right=Buffer.from(b,"base64");
  assert.equal(left.length,right.length);
  let largest=0,delta=0,alpha=0,mass=0,covered=0,old=0,next=0;
  for(let i=0;i<left.length;i+=4){
    const l=left[i+3],r=right[i+3],d=Math.abs(l-r);
    old+=l;next+=r;
    if(!l&&!r)continue;
    covered++;
    largest=Math.max(largest,d);
    delta+=d;alpha+=d;
    for(let n=i;n<i+3;n++){
      const c=Math.abs(Math.round(left[n]*l/255)-Math.round(right[n]*r/255));
      largest=Math.max(largest,c);delta+=c;
    }
  }
  mass=Math.abs(next-old)/Math.max(old,1);
  return {largest,delta,alpha,mass,covered,pixels:left.length/4};
};
(async()=>{
  const results=[],ref=workspace(),other=workspace();
  let electron,rust;
  try{
    electron=await start("electron",ref.profile);
    rust=process.env.TYPER_BENCH_RELEASE?await start("rust",other.profile):await launch(other);
    assert.ok(await rust.evaluate(()=>TypeRDesktop.rasterReady));
    for(const spec of specs){
      const a=await electron.evaluate(render,spec);
      const b=await rust.evaluate(render,{...spec,history:true});
      const stats=evaluate(a.image,b.image);
      results.push(stats);
      const where=JSON.stringify({spec,...stats});
      assert.ok(b.replayed&&b.redone,"stroke changed on undo or replay "+where);
      assert.ok(stats.largest<=16&&stats.mass<.01,"ink "+where);
    }
    const sum=k=>results.reduce((a,b)=>a+b[k],0),peak=k=>Math.max(...results.map(row=>row[k]));
    const out={pairs:results.length,pixels:sum("pixels"),covered:sum("covered"),largest:peak("largest"),
      mean:sum("delta")/(4*sum("covered")),alpha:sum("alpha")/sum("covered"),mass:peak("mass")};
    console.log(JSON.stringify(out));
    assert.ok(out.mean<.5);
    const stroke=require("./mask-stroke.cjs");
    let maximum=0,total=0,pixels=0;
    for(const s of stroke.cases){
      const a=await electron.evaluate(stroke,s);
      const b=await rust.evaluate(stroke,{...s,history:true,step:11,restore:true});
      const x=Buffer.from(a.image,"base64"),y=Buffer.from(b.image,"base64");
      assert.ok(b.handled&&b.redo&&b.replay&&b.exit);
      assert.equal(x.length,y.length);
      for(let i=0;i<x.length;i++){
        const d=Math.abs(y[i]-x[i]);
        total+=d;maximum=Math.max(maximum,d);
      }
      pixels+=x.length;
    }
    console.log(JSON.stringify({masks:stroke.cases.length,pixels,maximum,mean:total/pixels}));
    assert.ok(maximum<=12&&total/pixels<.06);
    electron.complete?.();
    assert.deepEqual(electron.problems,[]);assert.deepEqual(rust.problems,[]);
  }finally{
    try{await electron?.close();}finally{await rust?.close();ref.remove();other.remove();}
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
