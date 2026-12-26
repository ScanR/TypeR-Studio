"use strict";
// Compare the final document after changing the style and the layer
// antialiasing. Report errors over the visible ink, never the blank page.
const assert=require("node:assert/strict");
const {start,workspace}=require("../benchmarks/common.cjs");
const {launch}=require("./driver.cjs");
const {fonts,render,compare}=require("./glyph-fixture.cjs");
const inputs=[];
for(const font of fonts)for(const mode of ["Smooth","Sharp","Crisp","Strong"]){
  for(const size of [13,24,49,71]){
    inputs.push({font,size,text:"BAM! PÉTÉ\rLe R 88",mode});
    inputs.push({font,size,text:"KRRRRR...",stroke:size<20?1.5:3,mode});
  }
}
async function run(target){
  const work=workspace();let app;
  try{
    app=target==="rust"&&!process.env.TYPER_BENCH_RELEASE?await launch(work):await start(target,work.profile);
    const results=[];
    for(const input of inputs)results.push(await app.evaluate(render,input));
    assert.deepEqual(app.problems,[]);
    return results;
  }finally{if(app)await app.close();work.remove();}
}
(async()=>{
  const ref=await run("electron"),rust=await run("rust");
  const rows=inputs.map(({font,size,mode,stroke},k)=>({name:[font[1],size,mode,stroke||0].join(" "),mode,stroke:!!stroke,
    used:rust[k].used,attempted:rust[k].attempted,...compare(ref[k],rust[k])}));
  for(const mode of ["Smooth","Sharp","Crisp","Strong"])for(const stroke of [false,true]){
    const list=rows.filter(v=>v.mode===mode&&v.stroke===stroke);
    const avg=key=>list.reduce((n,r)=>n+Math.abs(r[key]),0)/list.length;
    const worst=key=>Math.max(...list.map(r=>Math.abs(r[key])));
    console.log(mode,stroke?"stroke":"plain",list.filter(r=>r.used>0).length+"/"+list.length,
      "mean",avg("mean").toFixed(3),"worst",worst("mean").toFixed(3),"max",worst("max"),
      "ink",avg("ink").toFixed(3),worst("ink").toFixed(3),"box",worst("box"),"position",worst("position").toFixed(3));
  }
  if(process.env.TYPER_TEXT_REPORT)require("node:fs").writeFileSync(process.env.TYPER_TEXT_REPORT,JSON.stringify(rows,null,2));
  for(const r of rows){
    assert.ok(r.pixels>20&&r.position<.001&&r.box<=1,JSON.stringify(r));
    assert.ok(r.mean<2.1&&Math.abs(r.ink)<1.2,JSON.stringify(r));
  }
  assert.ok(rows.filter(r=>r.used).length>=.95*rows.length);
})().catch(err=>{console.error(err);process.exitCode=1;});
